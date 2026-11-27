import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import {
  assertValidCelebrantSelection,
  assertValidPartialPickSelection,
  assertValidPickSelection,
  isEligibleBirthdayCelebrant,
  isEligibleBirthdayTeammate,
  panelaMemberIds,
  requiredPickCount,
} from "@/domain/birthday/eligibility";
import {
  chooseCelebrantPanelaNav,
  type CelebrantPanelaNavChoice,
} from "@/domain/birthday/nav";
import {
  assessBirthdayStrength,
  birthdayTeamOverallTarget,
} from "@/domain/birthday/target";
import { writeAuditLog } from "@/server/audit";
import type { Viewer } from "@/server/auth/dal";
import { db } from "@/server/db";
import { lockSession } from "@/server/modules/sessions/engine";
import { UserFacingError } from "@/server/errors";
import { planDraw } from "@/domain/draw/balance";

type Tx = Prisma.TransactionClient;

const REASON_MAX = 300;

function trimReason(reason: string): string {
  return reason.trim().replace(/\s+/g, " ");
}

// Serialize picks, confirmations and window changes with each other and session closure.
function withBirthdaySession<T>(viewer: Viewer, sessionId: string, work: (tx: Tx) => Promise<T>) {
  return db.$transaction(async (tx) => {
    const session = await lockSession(tx, sessionId);
    if (session?.groupId !== viewer.group.id) throw new UserFacingError("Sessão não encontrada.");
    return work(tx);
  });
}

async function loadSessionRoster(tx: Tx, groupId: string, sessionId: string) {
  const session = await tx.gameSession.findFirst({
    where: { id: sessionId, groupId },
    select: {
      id: true,
      status: true,
      teamSize: true,
      maxPlayers: true,
      overflowMode: true,
      groupId: true,
    },
  });
  if (!session) throw new UserFacingError("Sessão não encontrada.");
  if (session.status === "CANCELLED" || session.status === "FINISHED") {
    throw new UserFacingError("Sessão encerrada ou cancelada.");
  }
  const regs = await tx.sessionRegistration.findMany({
    where: { gameSessionId: sessionId },
    select: {
      memberId: true,
      status: true,
      isRotating: true,
      attendance: true,
      modalitySnapshot: true,
      member: {
        select: {
          id: true,
          baseRating: true,
          nickname: true,
          user: { select: { name: true, username: true } },
        },
      },
    },
  });
  return { session, regs };
}

type SessionReg = Awaited<ReturnType<typeof loadSessionRoster>>["regs"][number];

function toRosterPlayer(r: SessionReg) {
  return {
    memberId: r.memberId,
    status: r.status,
    isRotating: r.isRotating,
    attendance: r.attendance,
    baseRating: r.member.baseRating,
    modality: r.modalitySnapshot,
  };
}

/** Celebrants: MONTHLY participants only. */
function eligibleCelebrantSet(regs: readonly SessionReg[]): Set<string> {
  const set = new Set<string>();
  for (const r of regs) {
    if (isEligibleBirthdayCelebrant(toRosterPlayer(r))) set.add(r.memberId);
  }
  return set;
}

/** Teammates: any eligible PARTICIPANT (MONTHLY or DAILY). */
function eligibleTeammateSet(regs: readonly SessionReg[]): Set<string> {
  const set = new Set<string>();
  for (const r of regs) {
    if (isEligibleBirthdayTeammate(toRosterPlayer(r))) set.add(r.memberId);
  }
  return set;
}

function displayOf(reg: { member: { nickname: string | null; user: { name: string } } }) {
  return reg.member.nickname?.trim() || reg.member.user.name;
}

async function bumpVersionClearApprovals(tx: Tx, draftId: string, version: number) {
  await tx.birthdayDraft.update({
    where: { id: draftId },
    data: {
      version: version + 1,
      status: "BUILDING",
      submittedAt: null,
      reviewedAt: null,
      reviewedByUserId: null,
      reviewReason: null,
      finalizedAt: null,
    },
  });
  return version + 1;
}

/** Admin: cria ou reinicia draft CANCELLED; define 1–2 celebrantes. */
export async function createOrResetBirthdayDraft(
  viewer: Viewer,
  sessionId: string,
  celebrantMemberIds: string[],
) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");

  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const { session, regs } = await loadSessionRoster(tx, viewer.group.id, sessionId);
    const eligible = eligibleCelebrantSet(regs);
    try {
      assertValidCelebrantSelection({ celebrantIds: celebrantMemberIds, eligibleIds: eligible });
    } catch (e) {
      throw new UserFacingError(e instanceof Error ? e.message : "Seleção inválida.");
    }

    const existing = await tx.birthdayDraft.findUnique({ where: { gameSessionId: sessionId } });
    if (existing && existing.status !== "CANCELLED" && existing.status !== "BUILDING") {
      if (existing.status === "FINALIZED") {
        throw new UserFacingError(
          "Panela já aprovada. Cancele a aprovação (fluxo de emenda) antes de redefinir aniversariantes.",
        );
      }
      if (existing.status === "SUBMITTED") {
        throw new UserFacingError("Panela já enviada. Rejeite ou aguarde antes de redefinir.");
      }
    }
    if (existing && existing.status === "BUILDING" && existing.selectionWindowOpen) {
      throw new UserFacingError("Feche a janela de seleção antes de alterar aniversariantes.");
    }

    // Active draw blocks birthday setup changes that would stale a draw path
    const activeDraw = await tx.draw.findFirst({
      where: { gameSessionId: sessionId, invalidatedAt: null },
      select: { id: true },
    });
    if (activeDraw) {
      throw new UserFacingError("Há sorteio ativo. Invalide o sorteio antes de alterar a panela.");
    }

    let draftId: string;
    if (!existing) {
      const created = await tx.birthdayDraft.create({
        data: {
          gameSessionId: sessionId,
          status: "BUILDING",
          version: 1,
          selectionWindowOpen: false,
          celebrants: {
            create: celebrantMemberIds.map((memberId) => ({ memberId })),
          },
        },
        select: { id: true, version: true },
      });
      draftId = created.id;
    } else {
      await tx.birthdayDraftApproval.deleteMany({ where: { birthdayDraftId: existing.id } });
      await tx.birthdayDraftPick.deleteMany({ where: { birthdayDraftId: existing.id } });
      await tx.birthdayDraftCelebrant.deleteMany({ where: { birthdayDraftId: existing.id } });
      const updated = await tx.birthdayDraft.update({
        where: { id: existing.id },
        data: {
          status: "BUILDING",
          version: existing.version + 1,
          selectionWindowOpen: false,
          selectionOpenedAt: null,
          selectionOpenedByUserId: null,
          selectionClosedAt: null,
          selectionClosedByUserId: null,
          submittedAt: null,
          reviewedAt: null,
          reviewedByUserId: null,
          reviewReason: null,
          finalizedAt: null,
          celebrants: {
            create: celebrantMemberIds.map((memberId) => ({ memberId })),
          },
        },
        select: { id: true },
      });
      draftId = updated.id;
    }

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "BIRTHDAY_DRAFT_CREATED",
      entityType: "BirthdayDraft",
      entityId: draftId,
      gameSessionId: sessionId,
      after: { celebrantMemberIds, teamSize: session.teamSize },
    });

    return { draftId };
  });
}

export async function openBirthdaySelectionWindow(viewer: Viewer, sessionId: string) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const draft = await tx.birthdayDraft.findUnique({ where: { gameSessionId: sessionId } });
    if (!draft) throw new UserFacingError("Crie a panela antes de abrir a janela.");
    if (draft.status === "CANCELLED") throw new UserFacingError("Panela cancelada.");
    if (draft.status === "FINALIZED") throw new UserFacingError("Panela já aprovada.");
    if (draft.status === "SUBMITTED") {
      throw new UserFacingError("Panela enviada. Rejeite para reabrir correções.");
    }
    if (draft.selectionWindowOpen) return { alreadyOpen: true as const };

    const celebrantCount = await tx.birthdayDraftCelebrant.count({
      where: { birthdayDraftId: draft.id },
    });
    if (celebrantCount < 1) throw new UserFacingError("Defina os aniversariantes antes.");

    await tx.birthdayDraft.update({
      where: { id: draft.id },
      data: {
        selectionWindowOpen: true,
        selectionOpenedAt: new Date(),
        selectionOpenedByUserId: viewer.user.id,
        selectionClosedAt: null,
        selectionClosedByUserId: null,
        // Volta a BUILDING para edição, mas preserva reviewReason da rejeição.
        status: draft.status === "REJECTED" ? "BUILDING" : draft.status,
      },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "BIRTHDAY_SELECTION_OPENED",
      entityType: "BirthdayDraft",
      entityId: draft.id,
      gameSessionId: sessionId,
    });
    return { alreadyOpen: false as const };
  });
}

export async function closeBirthdaySelectionWindow(viewer: Viewer, sessionId: string) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const draft = await tx.birthdayDraft.findUnique({ where: { gameSessionId: sessionId } });
    if (!draft) throw new UserFacingError("Panela não encontrada.");
    if (!draft.selectionWindowOpen) return { alreadyClosed: true as const };
    await tx.birthdayDraft.update({
      where: { id: draft.id },
      data: {
        selectionWindowOpen: false,
        selectionClosedAt: new Date(),
        selectionClosedByUserId: viewer.user.id,
      },
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "BIRTHDAY_SELECTION_CLOSED",
      entityType: "BirthdayDraft",
      entityId: draft.id,
      gameSessionId: sessionId,
    });
    return { alreadyClosed: false as const };
  });
}

/** Celebrant replaces full pick set for current version. */
export async function setBirthdayPicks(
  viewer: Viewer,
  sessionId: string,
  pickMemberIds: string[],
  expectedVersion: number,
) {
  return saveBirthdayPicks(viewer, sessionId, pickMemberIds, expectedVersion);
}

export async function chooseBirthdayPicksOnBehalf(
  viewer: Viewer,
  sessionId: string,
  input: { celebrantMemberId: string; pickMemberIds: string[]; expectedVersion: number; reason?: string },
) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  const reason = trimReason(input.reason ?? "");
  if (reason.length > REASON_MAX) {
    throw new UserFacingError(`Informe um motivo de até ${REASON_MAX} caracteres.`);
  }
  return saveBirthdayPicks(viewer, sessionId, input.pickMemberIds, input.expectedVersion, {
    celebrantMemberId: input.celebrantMemberId,
    reason: reason || undefined,
  });
}

async function saveBirthdayPicks(
  viewer: Viewer,
  sessionId: string,
  pickMemberIds: string[],
  expectedVersion: number,
  onBehalf?: { celebrantMemberId: string; reason?: string },
) {
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const { session, regs } = await loadSessionRoster(tx, viewer.group.id, sessionId);
    const draft = await tx.birthdayDraft.findUnique({
      where: { gameSessionId: sessionId },
      include: { celebrants: true, picks: true },
    });
    if (!draft) throw new UserFacingError("Panela não encontrada.");
    if (!draft.selectionWindowOpen) {
      throw new UserFacingError("A janela de seleção está fechada.");
    }
    if (draft.status !== "BUILDING" && draft.status !== "REJECTED") {
      throw new UserFacingError("A panela não está editável neste status.");
    }
    if (draft.version !== expectedVersion) {
      throw new UserFacingError("A panela mudou. Atualize a página e tente de novo.");
    }
    const beneficiaryId = onBehalf?.celebrantMemberId ?? viewer.member.id;
    const isCelebrant = draft.celebrants.some((c) => c.memberId === beneficiaryId);
    if (!onBehalf && !isCelebrant) throw new UserFacingError("Só aniversariantes podem montar a panela.");

    if (onBehalf && (!isCelebrant || !eligibleCelebrantSet(regs).has(beneficiaryId))) {
      throw new UserFacingError("Selecione um aniversariante elegível desta panela.");
    }
    const celebrantIds = draft.celebrants.map((c) => c.memberId);
    const eligible = eligibleTeammateSet(regs);
    try {
      // Autosave may persist incomplete picks; confirm still requires a full team.
      assertValidPartialPickSelection({
        celebrantIds,
        pickIds: pickMemberIds,
        eligibleIds: eligible,
        teamSize: session.teamSize,
      });
    } catch (e) {
      throw new UserFacingError(e instanceof Error ? e.message : "Seleção inválida.");
    }

    // Same composition → no version bump
    const prev = new Set(draft.picks.map((p) => p.memberId));
    const next = new Set(pickMemberIds);
    const same =
      prev.size === next.size && [...prev].every((id) => next.has(id));
    if (same) return { version: draft.version, unchanged: true as const };

    await tx.birthdayDraftApproval.deleteMany({ where: { birthdayDraftId: draft.id } });
    await tx.birthdayDraftPick.deleteMany({ where: { birthdayDraftId: draft.id } });
    await tx.birthdayDraftPick.createMany({
      data: pickMemberIds.map((memberId) => ({
        birthdayDraftId: draft.id,
        memberId,
        pickedByMemberId: beneficiaryId,
      })),
    });
    const newVersion = await bumpVersionClearApprovals(tx, draft.id, draft.version);
    // bump sets BUILDING; restore window open
    await tx.birthdayDraft.update({
      where: { id: draft.id },
      data: { selectionWindowOpen: true },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: onBehalf ? "BIRTHDAY_PICKS_CHOSEN_ON_BEHALF" : "BIRTHDAY_PICKS_UPDATED",
      entityType: "BirthdayDraft",
      entityId: draft.id,
      gameSessionId: sessionId,
      reason: onBehalf?.reason,
      after: { pickMemberIds, version: newVersion, ...(onBehalf && { celebrantMemberId: beneficiaryId }) },
    });
    return { version: newVersion, unchanged: false as const };
  });
}

export async function confirmBirthdayDraft(
  viewer: Viewer,
  sessionId: string,
  expectedVersion: number,
) {
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const { session, regs } = await loadSessionRoster(tx, viewer.group.id, sessionId);
    const draft = await tx.birthdayDraft.findUnique({
      where: { gameSessionId: sessionId },
      include: { celebrants: true, picks: true, approvals: true },
    });
    if (!draft) throw new UserFacingError("Panela não encontrada.");
    if (draft.version !== expectedVersion) {
      throw new UserFacingError("Versão desatualizada. Atualize e confirme de novo.");
    }
    if (draft.status === "FINALIZED" || draft.status === "CANCELLED") {
      throw new UserFacingError("Panela não aceita confirmação neste status.");
    }
    const celebrant = draft.celebrants.find((c) => c.memberId === viewer.member.id);
    if (!celebrant) throw new UserFacingError("Só aniversariantes confirmam a panela.");

    const celebrantIds = draft.celebrants.map((c) => c.memberId);
    const pickIds = draft.picks.map((p) => p.memberId);
    const eligible = eligibleTeammateSet(regs);
    try {
      assertValidPickSelection({
        celebrantIds,
        pickIds,
        eligibleIds: eligible,
        teamSize: session.teamSize,
      });
    } catch (e) {
      throw new UserFacingError(e instanceof Error ? e.message : "Panela incompleta ou inválida.");
    }

    const already = draft.approvals.some(
      (a) => a.memberId === viewer.member.id && a.version === draft.version,
    );
    if (!already) {
      await tx.birthdayDraftApproval.create({
        data: {
          birthdayDraftId: draft.id,
          memberId: viewer.member.id,
          version: draft.version,
        },
      });
    }

    const approvals = await tx.birthdayDraftApproval.findMany({
      where: { birthdayDraftId: draft.id, version: draft.version },
      select: { memberId: true },
    });
    const approved = new Set(approvals.map((a) => a.memberId));
    const allConfirmed = celebrantIds.every((id) => approved.has(id));

    if (allConfirmed) {
      await tx.birthdayDraft.update({
        where: { id: draft.id },
        data: {
          status: "SUBMITTED",
          submittedAt: new Date(),
          selectionWindowOpen: false,
          selectionClosedAt: new Date(),
          selectionClosedByUserId: viewer.user.id,
        },
      });
      await writeAuditLog(tx, {
        groupId: viewer.group.id,
        actorUserId: viewer.user.id,
        action: "BIRTHDAY_DRAFT_SUBMITTED",
        entityType: "BirthdayDraft",
        entityId: draft.id,
        gameSessionId: sessionId,
        after: { version: draft.version },
      });
    } else {
      await writeAuditLog(tx, {
        groupId: viewer.group.id,
        actorUserId: viewer.user.id,
        action: "BIRTHDAY_DRAFT_CONFIRMED",
        entityType: "BirthdayDraft",
        entityId: draft.id,
        gameSessionId: sessionId,
        after: { version: draft.version, memberId: viewer.member.id },
      });
    }

    return { submitted: allConfirmed, version: draft.version };
  });
}

export async function approveBirthdayDraft(viewer: Viewer, sessionId: string, note?: string) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const { session, regs } = await loadSessionRoster(tx, viewer.group.id, sessionId);
    const draft = await tx.birthdayDraft.findUnique({
      where: { gameSessionId: sessionId },
      include: { celebrants: true, picks: true, approvals: true },
    });
    if (!draft) throw new UserFacingError("Panela não encontrada.");
    if (draft.status !== "SUBMITTED") {
      throw new UserFacingError("Só panela enviada pelos aniversariantes pode ser aprovada.");
    }
    const celebrantIds = draft.celebrants.map((c) => c.memberId);
    const pickIds = draft.picks.map((p) => p.memberId);
    const eligible = eligibleTeammateSet(regs);
    try {
      assertValidPickSelection({
        celebrantIds,
        pickIds,
        eligibleIds: eligible,
        teamSize: session.teamSize,
      });
    } catch (e) {
      throw new UserFacingError(
        e instanceof Error
          ? `Elegibilidade mudou: ${e.message}`
          : "Elegibilidade mudou; peça correção.",
      );
    }
    const approvals = draft.approvals.filter((a) => a.version === draft.version);
    const approved = new Set(approvals.map((a) => a.memberId));
    if (!celebrantIds.every((id) => approved.has(id))) {
      throw new UserFacingError("Faltam confirmações dos aniversariantes nesta versão.");
    }

    const plan = planDraw({
      participants: regs.filter((r) => r.status === "PARTICIPANT").length,
      teamSize: session.teamSize,
      overflowMode: session.overflowMode,
    });
    const numberOfTeams = plan.ok ? plan.teamCount : Math.floor(session.maxPlayers / session.teamSize);
    const participants = regs.filter((r) => r.status === "PARTICIPANT" && !r.isRotating);
    const strength = assessBirthdayStrength({
      teamOveralls: panelaMemberIds({ celebrantIds, pickIds }).map(
        (id) => regs.find((r) => r.memberId === id)!.member.baseRating,
      ),
      participantOveralls: participants.map((r) => r.member.baseRating),
      numberOfTeams,
    });

    const now = new Date();
    await tx.birthdayDraft.update({
      where: { id: draft.id },
      data: {
        status: "FINALIZED",
        finalizedAt: now,
        reviewedAt: now,
        reviewedByUserId: viewer.user.id,
        reviewReason: note ? trimReason(note).slice(0, REASON_MAX) : null,
        selectionWindowOpen: false,
      },
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "BIRTHDAY_DRAFT_APPROVED",
      entityType: "BirthdayDraft",
      entityId: draft.id,
      gameSessionId: sessionId,
      after: {
        version: draft.version,
        overTarget: strength.overTarget,
        teamSum: strength.teamSum,
        target: strength.target,
      },
    });
    return { strength };
  });
}

export async function rejectBirthdayDraft(viewer: Viewer, sessionId: string, reason: string) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  const cleaned = trimReason(reason);
  if (!cleaned || cleaned.length > REASON_MAX) {
    throw new UserFacingError(`Informe o motivo da rejeição (até ${REASON_MAX} caracteres).`);
  }
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const draft = await tx.birthdayDraft.findUnique({ where: { gameSessionId: sessionId } });
    if (!draft) throw new UserFacingError("Panela não encontrada.");
    if (draft.status !== "SUBMITTED" && draft.status !== "FINALIZED") {
      throw new UserFacingError("Só panela enviada ou aprovada pode ser rejeitada/reaberta assim.");
    }
    if (draft.status === "FINALIZED") {
      const activeDraw = await tx.draw.findFirst({
        where: { gameSessionId: sessionId, invalidatedAt: null },
        select: { id: true },
      });
      if (activeDraw) {
        throw new UserFacingError("Invalide o sorteio ativo antes de emendar a panela aprovada.");
      }
    }
    await tx.birthdayDraftApproval.deleteMany({ where: { birthdayDraftId: draft.id } });
    const newVersion = draft.version + 1;
    await tx.birthdayDraft.update({
      where: { id: draft.id },
      data: {
        status: "REJECTED",
        version: newVersion,
        selectionWindowOpen: false,
        submittedAt: null,
        finalizedAt: null,
        reviewedAt: new Date(),
        reviewedByUserId: viewer.user.id,
        reviewReason: cleaned,
      },
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "BIRTHDAY_DRAFT_REJECTED",
      entityType: "BirthdayDraft",
      entityId: draft.id,
      gameSessionId: sessionId,
      after: { reason: cleaned, version: newVersion },
    });
    return { version: newVersion };
  });
}

export async function cancelBirthdayDraft(viewer: Viewer, sessionId: string, reason: string) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  const cleaned = trimReason(reason);
  if (!cleaned) throw new UserFacingError("Informe o motivo do cancelamento.");
  return withBirthdaySession(viewer, sessionId, async (tx) => {
    const draft = await tx.birthdayDraft.findUnique({ where: { gameSessionId: sessionId } });
    if (!draft) throw new UserFacingError("Panela não encontrada.");
    if (draft.status === "CANCELLED") return;
    const activeDraw = await tx.draw.findFirst({
      where: { gameSessionId: sessionId, invalidatedAt: null },
      select: { id: true },
    });
    if (activeDraw && draft.status === "FINALIZED") {
      throw new UserFacingError("Invalide o sorteio antes de cancelar a panela aprovada.");
    }
    await tx.birthdayDraft.update({
      where: { id: draft.id },
      data: {
        status: "CANCELLED",
        selectionWindowOpen: false,
        reviewedAt: new Date(),
        reviewedByUserId: viewer.user.id,
        reviewReason: cleaned,
        finalizedAt: null,
      },
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "BIRTHDAY_DRAFT_CANCELLED",
      entityType: "BirthdayDraft",
      entityId: draft.id,
      gameSessionId: sessionId,
      after: { reason: cleaned },
    });
  });
}

export type BirthdayDraftView = {
  id: string;
  status: string;
  version: number;
  selectionWindowOpen: boolean;
  reviewReason: string | null;
  celebrants: { memberId: string; name: string; overall: number; confirmed: boolean }[];
  picks: { memberId: string; name: string; overall: number }[];
  requiredPicks: number;
  /** Always available for live client summary (even before picks are complete). */
  target: number;
  strength: ReturnType<typeof assessBirthdayStrength> | null;
  eligible: { memberId: string; name: string; overall: number }[];
  canEditAsCelebrant: boolean;
  viewerIsCelebrant: boolean;
  viewerHasConfirmed: boolean;
};

export async function getBirthdayDraftView(
  groupId: string,
  sessionId: string,
  viewerMemberId: string,
): Promise<BirthdayDraftView | null> {
  const draft = await db.birthdayDraft.findUnique({
    where: { gameSessionId: sessionId },
    include: {
      celebrants: {
        include: {
          member: { select: { baseRating: true, nickname: true, user: { select: { name: true } } } },
        },
      },
      picks: {
        include: {
          member: { select: { baseRating: true, nickname: true, user: { select: { name: true } } } },
        },
      },
      approvals: true,
      gameSession: { select: { groupId: true, teamSize: true, maxPlayers: true, overflowMode: true } },
    },
  });
  if (!draft || draft.gameSession.groupId !== groupId) return null;
  if (draft.status === "CANCELLED") return null;

  const regs = await db.sessionRegistration.findMany({
    where: { gameSessionId: sessionId },
    select: {
      memberId: true,
      status: true,
      isRotating: true,
      attendance: true,
      modalitySnapshot: true,
      member: {
        select: { baseRating: true, nickname: true, user: { select: { name: true } } },
      },
    },
  });

  // Pick list: any eligible PARTICIPANT (incl. DAILY), excluding celebrants.
  const eligibleRegs = regs.filter((r) =>
    isEligibleBirthdayTeammate({
      memberId: r.memberId,
      status: r.status,
      isRotating: r.isRotating,
      attendance: r.attendance,
      baseRating: r.member.baseRating,
      modality: r.modalitySnapshot,
    }),
  );
  const celebrantIds = draft.celebrants.map((c) => c.memberId);
  const pickIds = draft.picks.map((p) => p.memberId);
  const approvals = new Set(
    draft.approvals.filter((a) => a.version === draft.version).map((a) => a.memberId),
  );
  const participants = regs.filter((r) => r.status === "PARTICIPANT" && !r.isRotating);
  const plan = planDraw({
    participants: regs.filter((r) => r.status === "PARTICIPANT").length,
    teamSize: draft.gameSession.teamSize,
    overflowMode: draft.gameSession.overflowMode,
  });
  const numberOfTeams = plan.ok
    ? plan.teamCount
    : Math.max(1, Math.floor(draft.gameSession.maxPlayers / draft.gameSession.teamSize));

  const participantOveralls = participants.map((r) => r.member.baseRating);
  const target = birthdayTeamOverallTarget({ participantOveralls, numberOfTeams });

  const teamIds = panelaMemberIds({ celebrantIds, pickIds });
  const strength =
    teamIds.length === draft.gameSession.teamSize
      ? assessBirthdayStrength({
          teamOveralls: teamIds.map(
            (id) => regs.find((r) => r.memberId === id)?.member.baseRating ?? 0,
          ),
          participantOveralls,
          numberOfTeams,
        })
      : null;

  const viewerIsCelebrant = celebrantIds.includes(viewerMemberId);
  const viewerHasConfirmed = viewerIsCelebrant && approvals.has(viewerMemberId);
  const canEditAsCelebrant =
    viewerIsCelebrant &&
    draft.selectionWindowOpen &&
    (draft.status === "BUILDING" || draft.status === "REJECTED");

  const nameOf = (m: { nickname: string | null; user: { name: string } }) =>
    m.nickname?.trim() || m.user.name;

  return {
    id: draft.id,
    status: draft.status,
    version: draft.version,
    selectionWindowOpen: draft.selectionWindowOpen,
    reviewReason: draft.reviewReason,
    celebrants: draft.celebrants.map((c) => ({
      memberId: c.memberId,
      name: nameOf(c.member),
      overall: c.member.baseRating,
      confirmed: approvals.has(c.memberId),
    })),
    picks: draft.picks.map((p) => ({
      memberId: p.memberId,
      name: nameOf(p.member),
      overall: p.member.baseRating,
    })),
    requiredPicks: requiredPickCount({
      celebrantCount: celebrantIds.length,
      teamSize: draft.gameSession.teamSize,
    }),
    target,
    strength,
    eligible: eligibleRegs
      .filter((r) => !celebrantIds.includes(r.memberId))
      .map((r) => ({
        memberId: r.memberId,
        name: nameOf(r.member),
        overall: r.member.baseRating,
      }))
      .sort((a, b) => b.overall - a.overall || a.name.localeCompare(b.name, "pt-BR")),
    canEditAsCelebrant,
    viewerIsCelebrant,
    viewerHasConfirmed,
  };
}

/**
 * Celebrant-only nav entry. Null when the viewer is not a celebrant on any
 * non-cancelled draft in a nonterminal session. Server pages still enforce access independently.
 */
export async function getCelebrantPanelaNav(
  groupId: string,
  memberId: string,
): Promise<CelebrantPanelaNavChoice | null> {
  const rows = await db.birthdayDraftCelebrant.findMany({
    where: {
      memberId,
      birthdayDraft: {
        status: { not: "CANCELLED" },
        gameSession: { groupId },
      },
    },
    select: {
      birthdayDraft: {
        select: {
          gameSessionId: true,
          gameSession: { select: { status: true } },
          status: true,
          version: true,
          selectionWindowOpen: true,
          updatedAt: true,
          approvals: {
            select: { memberId: true, version: true },
          },
        },
      },
    },
  });

  const candidates = rows.map((row) => {
    const draft = row.birthdayDraft;
    const viewerConfirmed = draft.approvals.some(
      (a) => a.memberId === memberId && a.version === draft.version,
    );
    return {
      sessionId: draft.gameSessionId,
      sessionStatus: draft.gameSession.status,
      status: draft.status,
      selectionWindowOpen: draft.selectionWindowOpen,
      viewerConfirmed,
      updatedAtMs: draft.updatedAt.getTime(),
    };
  });

  return chooseCelebrantPanelaNav(candidates);
}

/** Admin session page: draft view (if any) + celebrant candidate roster. */
export async function getPanelaAdminBundle(groupId: string, sessionId: string, viewerMemberId: string) {
  const session = await db.gameSession.findFirst({
    where: { id: sessionId, groupId },
    select: { id: true, status: true },
  });
  if (!session) return null;

  const regs = await db.sessionRegistration.findMany({
    where: { gameSessionId: sessionId },
    select: {
      memberId: true,
      status: true,
      isRotating: true,
      attendance: true,
      modalitySnapshot: true,
      member: {
        select: { baseRating: true, nickname: true, user: { select: { name: true } } },
      },
    },
  });
  // Admin celebrant picker: MONTHLY only (diaristas cannot be aniversariantes).
  const rosterOptions = regs
    .filter((r) =>
      isEligibleBirthdayCelebrant({
        memberId: r.memberId,
        status: r.status,
        isRotating: r.isRotating,
        attendance: r.attendance,
        baseRating: r.member.baseRating,
        modality: r.modalitySnapshot,
      }),
    )
    .map((r) => ({
      memberId: r.memberId,
      name: r.member.nickname?.trim() || r.member.user.name,
      overall: r.member.baseRating,
    }))
    .sort((a, b) => b.overall - a.overall || a.name.localeCompare(b.name));

  const draft = await getBirthdayDraftView(groupId, sessionId, viewerMemberId);
  return { draft, rosterOptions, sessionStatus: session.status };
}

/** Approved panela member ids for draw, or null. Re-validates eligibility. */
export async function loadApprovedBirthdayTeamForDraw(
  tx: Tx,
  groupId: string,
  sessionId: string,
  teamSize: number,
): Promise<{ memberIds: string[]; draftId: string; version: number } | null> {
  const draft = await tx.birthdayDraft.findUnique({
    where: { gameSessionId: sessionId },
    include: { celebrants: true, picks: true, gameSession: { select: { groupId: true } } },
  });
  if (!draft || draft.gameSession.groupId !== groupId) return null;
  if (draft.status === "CANCELLED") return null;
  if (draft.status !== "FINALIZED") {
    // Non-cancelled draft that is not approved blocks normal draw (legacy + v1).
    throw new UserFacingError(
      draft.status === "SUBMITTED"
        ? "A panela está aguardando aprovação do admin antes do sorteio."
        : "Finalize ou cancele a Panela de Aniversário antes do sorteio automático.",
    );
  }

  const regs = await tx.sessionRegistration.findMany({
    where: { gameSessionId: sessionId },
    select: {
      memberId: true,
      status: true,
      isRotating: true,
      attendance: true,
      modalitySnapshot: true,
    },
  });
  const eligibleCelebrants = new Set(
    regs
      .filter((r) =>
        isEligibleBirthdayCelebrant({
          memberId: r.memberId,
          status: r.status,
          isRotating: r.isRotating,
          attendance: r.attendance,
          baseRating: 3,
          modality: r.modalitySnapshot,
        }),
      )
      .map((r) => r.memberId),
  );
  const eligibleTeammates = new Set(
    regs
      .filter((r) =>
        isEligibleBirthdayTeammate({
          memberId: r.memberId,
          status: r.status,
          isRotating: r.isRotating,
          attendance: r.attendance,
          baseRating: 3,
          modality: r.modalitySnapshot,
        }),
      )
      .map((r) => r.memberId),
  );
  const celebrantIds = draft.celebrants.map((c) => c.memberId);
  const pickIds = draft.picks.map((p) => p.memberId);
  try {
    assertValidCelebrantSelection({
      celebrantIds,
      eligibleIds: eligibleCelebrants,
    });
    assertValidPickSelection({
      celebrantIds,
      pickIds,
      eligibleIds: eligibleTeammates,
      teamSize,
    });
  } catch (e) {
    throw new UserFacingError(
      e instanceof Error
        ? `Panela aprovada ficou inválida (${e.message}). Rejeite e corrija antes do sorteio.`
        : "Panela aprovada inválida.",
    );
  }
  return {
    memberIds: panelaMemberIds({ celebrantIds, pickIds }),
    draftId: draft.id,
    version: draft.version,
  };
}

export { displayOf, requiredPickCount };
