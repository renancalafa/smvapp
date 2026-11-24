import "server-only";
import { isMuralPostingOpen } from "@/domain/mural/deadline";
import {
  MURAL_ADMIN_REASON_MAX,
  normalizeMuralBody,
  validateAdminRemovalReason,
  validateMuralBody,
} from "@/domain/mural/rules";
import type { MuralReactionKind, Prisma } from "@/generated/prisma/client";
import { writeAuditLog } from "@/server/audit";
import type { Viewer } from "@/server/auth/dal";
import { db } from "@/server/db";
import { UserFacingError } from "@/server/errors";

type Tx = Prisma.TransactionClient;

async function loadMuralSession(tx: Tx, groupId: string, sessionId: string) {
  const session = await tx.gameSession.findFirst({
    where: { id: sessionId, groupId },
    select: {
      id: true,
      groupId: true,
      status: true,
      muralOpenedAt: true,
      muralClosesAt: true,
    },
  });
  if (!session) throw new UserFacingError("Sessão não encontrada.");
  if (session.status !== "FINISHED" || !session.muralOpenedAt || !session.muralClosesAt) {
    throw new UserFacingError("O mural desta sessão ainda não está disponível.");
  }
  return session;
}

async function listPresentMemberIds(tx: Tx, sessionId: string): Promise<Set<string>> {
  const rows = await tx.sessionRegistration.findMany({
    where: { gameSessionId: sessionId, status: "PARTICIPANT", attendance: "PRESENT" },
    select: { memberId: true },
  });
  return new Set(rows.map((row) => row.memberId));
}

function assertPostingOpen(muralClosesAt: Date, now: Date): void {
  if (!isMuralPostingOpen(muralClosesAt, now)) {
    throw new UserFacingError("O prazo para publicar no mural já encerrou.");
  }
}

function normalizeTargetIds(raw: string[], authorMemberId: string, present: Set<string>): string[] {
  const unique = [...new Set(raw)];
  if (unique.length === 0) throw new UserFacingError("Selecione pelo menos um jogador.");
  for (const memberId of unique) {
    if (memberId === authorMemberId) {
      throw new UserFacingError("Você não pode marcar a si mesmo.");
    }
    if (!present.has(memberId)) {
      throw new UserFacingError("Só é possível marcar quem esteve presente nesta sessão.");
    }
  }
  return unique;
}

export async function createMuralPost(
  viewer: Viewer,
  input: { sessionId: string; body: string; targetMemberIds: string[] },
): Promise<{ postId: string }> {
  const bodyError = validateMuralBody(input.body);
  if (bodyError) throw new UserFacingError(bodyError);
  const body = normalizeMuralBody(input.body);

  return db.$transaction(async (tx) => {
    const now = new Date();
    const session = await loadMuralSession(tx, viewer.group.id, input.sessionId);
    assertPostingOpen(session.muralClosesAt!, now);
    const present = await listPresentMemberIds(tx, session.id);
    if (!present.has(viewer.member.id)) {
      throw new UserFacingError("Só quem esteve presente na sessão pode publicar.");
    }
    const targets = normalizeTargetIds(input.targetMemberIds, viewer.member.id, present);

    const post = await tx.muralPost.create({
      data: {
        groupId: viewer.group.id,
        gameSessionId: session.id,
        authorMemberId: viewer.member.id,
        body,
        targets: { create: targets.map((memberId) => ({ memberId })) },
      },
      select: { id: true },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "MURAL_POST_CREATED",
      entityType: "MuralPost",
      entityId: post.id,
      gameSessionId: session.id,
      after: { bodyLength: body.length, targetCount: targets.length },
    });

    return { postId: post.id };
  });
}

export async function updateMuralPost(
  viewer: Viewer,
  input: {
    postId: string;
    body: string;
    targetMemberIds: string[];
    expectedUpdatedAt: string;
  },
): Promise<void> {
  const bodyError = validateMuralBody(input.body);
  if (bodyError) throw new UserFacingError(bodyError);
  const body = normalizeMuralBody(input.body);

  await db.$transaction(async (tx) => {
    const now = new Date();
    const post = await tx.muralPost.findFirst({
      where: { id: input.postId, groupId: viewer.group.id, deletedAt: null },
      select: {
        id: true,
        authorMemberId: true,
        gameSessionId: true,
        updatedAt: true,
        body: true,
      },
    });
    if (!post) throw new UserFacingError("Lamentação não encontrada.");
    if (post.authorMemberId !== viewer.member.id) {
      throw new UserFacingError("Só o autor pode editar esta lamentação.");
    }
    if (post.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      throw new UserFacingError("Esta lamentação foi alterada em outro lugar. Recarregue e tente de novo.");
    }

    const session = await loadMuralSession(tx, viewer.group.id, post.gameSessionId);
    assertPostingOpen(session.muralClosesAt!, now);
    const present = await listPresentMemberIds(tx, session.id);
    if (!present.has(viewer.member.id)) {
      throw new UserFacingError("Só quem esteve presente na sessão pode editar.");
    }
    const targets = normalizeTargetIds(input.targetMemberIds, viewer.member.id, present);

    await tx.muralPostTarget.deleteMany({ where: { postId: post.id } });
    await tx.muralPost.update({
      where: { id: post.id },
      data: {
        body,
        targets: { create: targets.map((memberId) => ({ memberId })) },
      },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "MURAL_POST_UPDATED",
      entityType: "MuralPost",
      entityId: post.id,
      gameSessionId: session.id,
      before: { bodyLength: post.body.length },
      after: { bodyLength: body.length, targetCount: targets.length },
    });
  });
}

export async function deleteOwnMuralPost(viewer: Viewer, postId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const now = new Date();
    const post = await tx.muralPost.findFirst({
      where: { id: postId, groupId: viewer.group.id, deletedAt: null },
      select: { id: true, authorMemberId: true, gameSessionId: true },
    });
    if (!post) throw new UserFacingError("Lamentação não encontrada.");
    if (post.authorMemberId !== viewer.member.id) {
      throw new UserFacingError("Só o autor pode apagar esta lamentação.");
    }
    const session = await loadMuralSession(tx, viewer.group.id, post.gameSessionId);
    assertPostingOpen(session.muralClosesAt!, now);

    await tx.muralPost.update({
      where: { id: post.id },
      data: {
        deletedAt: now,
        deletedByUserId: viewer.user.id,
        deletionKind: "AUTHOR",
        deletionReason: null,
      },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "MURAL_POST_DELETED",
      entityType: "MuralPost",
      entityId: post.id,
      gameSessionId: session.id,
      after: { deletionKind: "AUTHOR" },
    });
  });
}

export async function adminRemoveMuralPost(
  viewer: Viewer,
  input: { postId: string; reason: string },
): Promise<void> {
  if (viewer.member.role !== "ADMIN") {
    throw new UserFacingError("Apenas administradores podem moderar o mural.");
  }
  const reasonError = validateAdminRemovalReason(input.reason);
  if (reasonError) throw new UserFacingError(reasonError);
  const reason = input.reason.trim().slice(0, MURAL_ADMIN_REASON_MAX);

  await db.$transaction(async (tx) => {
    const now = new Date();
    const post = await tx.muralPost.findFirst({
      where: { id: input.postId, groupId: viewer.group.id, deletedAt: null },
      select: { id: true, gameSessionId: true },
    });
    if (!post) throw new UserFacingError("Lamentação não encontrada.");

    // Admin pode remover mesmo se o mural nunca foi “aberto” formalmente — só exige same group.
    const session = await tx.gameSession.findFirst({
      where: { id: post.gameSessionId, groupId: viewer.group.id },
      select: { id: true },
    });
    if (!session) throw new UserFacingError("Sessão não encontrada.");

    await tx.muralPost.update({
      where: { id: post.id },
      data: {
        deletedAt: now,
        deletedByUserId: viewer.user.id,
        deletionKind: "ADMIN",
        deletionReason: reason,
      },
    });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "MURAL_POST_ADMIN_REMOVED",
      entityType: "MuralPost",
      entityId: post.id,
      gameSessionId: session.id,
      reason,
      after: { deletionKind: "ADMIN" },
    });
  });
}

export async function setMuralReaction(
  viewer: Viewer,
  input: { postId: string; kind: MuralReactionKind },
): Promise<void> {
  await db.$transaction(async (tx) => {
    const post = await tx.muralPost.findFirst({
      where: { id: input.postId, groupId: viewer.group.id, deletedAt: null },
      select: { id: true, gameSessionId: true },
    });
    if (!post) throw new UserFacingError("Lamentação não encontrada.");

    const existing = await tx.muralReaction.findUnique({
      where: { postId_memberId: { postId: post.id, memberId: viewer.member.id } },
      select: { id: true, kind: true },
    });

    if (existing?.kind === input.kind) return;

    if (existing) {
      await tx.muralReaction.update({
        where: { id: existing.id },
        data: { kind: input.kind },
      });
    } else {
      await tx.muralReaction.create({
        data: { postId: post.id, memberId: viewer.member.id, kind: input.kind },
      });
    }

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "MURAL_REACTION_SET",
      entityType: "MuralReaction",
      entityId: post.id,
      gameSessionId: post.gameSessionId,
      before: existing ? { kind: existing.kind } : undefined,
      after: { kind: input.kind },
    });
  });
}

export async function clearMuralReaction(viewer: Viewer, postId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const post = await tx.muralPost.findFirst({
      where: { id: postId, groupId: viewer.group.id, deletedAt: null },
      select: { id: true, gameSessionId: true },
    });
    if (!post) throw new UserFacingError("Lamentação não encontrada.");

    const existing = await tx.muralReaction.findUnique({
      where: { postId_memberId: { postId: post.id, memberId: viewer.member.id } },
      select: { id: true, kind: true },
    });
    if (!existing) return;

    await tx.muralReaction.delete({ where: { id: existing.id } });

    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "MURAL_REACTION_CLEARED",
      entityType: "MuralReaction",
      entityId: post.id,
      gameSessionId: post.gameSessionId,
      before: { kind: existing.kind },
    });
  });
}
