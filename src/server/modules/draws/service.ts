import "server-only";
import { randomBytes } from "node:crypto";
import {
  DRAW_ALGORITHM_VERSION,
  DrawGenerationError,
  EARLY_DRAW_REQUIREMENT,
  EARLY_FIXED_TEAMS_MESSAGE,
  EARLY_FORMATION_REQUIREMENT,
  earlyDrawAllowed,
  generateDrawOptions,
  planDraw,
  type DrawPlayer,
} from "@/domain/draw/balance";
import {
  DRAW_ALGORITHM_VERSION_V3,
  DrawGenerationErrorV3,
  generateDrawOptionsV3,
  isBalanceV3Strategy,
  type BalanceMetricsV3,
  type BalanceV3Strategy,
  type DrawPlayerV3,
} from "@/domain/draw/balance-v3";
import {
  assessRatingCompleteness,
  formatMissingRatingsDiagnostic,
} from "@/domain/draw/rating-completeness";
import { createRng } from "@/domain/draw/random";
import { playerStrength, toDrawPlayerV3 } from "@/domain/draw/strength";
import { isAwaitingKickoff } from "@/domain/match/kickoff";
import {
  BIRTHDAY_TEAM_COLOR_HEX,
  BIRTHDAY_TEAM_DISPLAY_NAME,
  drawTeamIdentity,
} from "@/domain/team/colors";
import { loadApprovedBirthdayTeamForDraw } from "@/server/modules/birthday/service";
import type {
  DrawDecisionMethod,
  OverflowMode,
  PreferredRole,
  Prisma,
} from "@/generated/prisma/client";
import { writeAuditLog } from "@/server/audit";
import { currentOptionDistance } from "./pre-voting";
import { eligibleDrawVoter } from "@/domain/draw/voting-eligibility";
import type { Viewer } from "@/server/auth/dal";
import { UserFacingError } from "@/server/errors";
import {
  allocationPhase,
  assertListChangesAllowed,
  effectiveCapacity,
  LOCKED_SESSION_SELECT,
  participantsFrozen,
  rebalanceLockedSession,
  type LockedSession,
} from "@/server/modules/sessions/engine";
import { withLockedSession } from "@/server/modules/sessions/service";

// Sorteio e votação (PROJECT.md, seções 12 a 17). Todo comando roda com a linha da
// GameSession travada, a mesma trava das inscrições e do início de partida; o índice
// parcial Draw_active_per_session_key garante no banco um único sorteio ativo.
// O sistema gera as opções e abre a votação no mesmo passo (o Draw nasce em VOTING):
// o ADMIN não escolhe opções, e cada refação é uma invalidação com reason no AuditLog.

type Tx = Prisma.TransactionClient;

const OPTION_LABELS = ["A", "B", "C", "D", "E", "F"];

/** Criar, votar, decidir ou invalidar: sessão viva e nenhuma partida iniciada. */
async function assertDrawCommandsAllowed(tx: Tx, session: LockedSession, now: Date): Promise<void> {
  if (session.status === "CANCELLED") throw new UserFacingError("Esta sessão foi cancelada.");
  if (session.status === "FINISHED" || now >= session.endsAt) throw new UserFacingError("Esta sessão já terminou.");
  if (await participantsFrozen(tx, session.id)) {
    throw new UserFacingError("As partidas já começaram: o sorteio não pode mais mudar.");
  }
}

function findActiveDraw(tx: Tx, sessionId: string) {
  return tx.draw.findFirst({
    where: { gameSessionId: sessionId, invalidatedAt: null },
    select: { id: true, status: true, sequence: true, revision: true, winningOptionId: true, decisionMethod: true },
  });
}

/** Participantes atuais (para o plano do sorteio e para a cópia dos times). */
function loadParticipants(tx: Tx, sessionId: string) {
  return tx.sessionRegistration.findMany({
    where: { gameSessionId: sessionId, status: "PARTICIPANT" },
    select: {
      id: true,
      memberId: true,
      isRotating: true,
      member: {
        select: {
          baseRating: true,
          attackRating: true,
          defenseRating: true,
          physicalRating: true,
          preferredRole: true,
          nickname: true,
          user: { select: { name: true } },
        },
      },
    },
  });
}

type ParticipantRow = Awaited<ReturnType<typeof loadParticipants>>[number];

type PersistedPlayer = {
  id: string;
  strength: number;
  attackSnapshot: number | null;
  defenseSnapshot: number | null;
  physicalSnapshot: number | null;
  preferredRoleSnapshot: PreferredRole | null;
};

type GeneratedOptionPersist = {
  teams: PersistedPlayer[][];
  balanceScore: number;
  balanceMetrics: BalanceMetricsV3 | null;
};

type DrawBalanceDiagnostics = {
  requestedAlgorithm: "balance-v2" | "balance-v3";
  usedAlgorithm: "balance-v2" | "balance-v3";
  /** Admin-requested advanced strategy (A/C). Null when flag off. */
  requestedStrategy: BalanceV3Strategy | null;
  /** Strategy actually executed. Null when v2 ran (flag off or incomplete ratings). */
  usedStrategy: BalanceV3Strategy | null;
  advancedFlagEnabled: boolean;
  ratingsComplete: boolean;
  fallbackReason: string | null;
  missingRatings: Array<{ memberId: string; missing: string[] }>;
};

export type CreateDrawInput = {
  actorUserId: string;
  replacesDrawId: string | null;
  /** Required when advanced balancing is enabled; ignored when flag is OFF. */
  balancingStrategy?: BalanceV3Strategy | null;
};

/** Votam só mensalistas participantes que não foram marcados ausentes (seção 16). */
async function eligibleVoterIds(tx: Tx, sessionId: string): Promise<Set<string>> {
  const rows = await tx.sessionRegistration.findMany({
    where: {
      gameSessionId: sessionId,
      ...eligibleDrawVoter,
    },
    select: { memberId: true },
  });
  return new Set(rows.map((row) => row.memberId));
}

async function createDrawLocked(
  tx: Tx,
  session: LockedSession,
  now: Date,
  input: CreateDrawInput,
): Promise<{ drawId: string; status: "PRE_VOTING" }> {
  const config = await tx.gameSession.findUniqueOrThrow({
    where: { id: session.id },
    select: { drawOptionsCount: true, drawMinOptionDifference: true },
  });
  if (config.drawOptionsCount > OPTION_LABELS.length) {
    throw new UserFacingError(`No máximo ${OPTION_LABELS.length} opções de sorteio são suportadas.`);
  }

  const settings = await tx.groupSettings.findUnique({
    where: { groupId: session.groupId },
    select: { advancedDrawBalancingEnabled: true },
  });
  const advancedEnabled = settings?.advancedDrawBalancingEnabled === true;

  const participants = await loadParticipants(tx, session.id);
  // Antes do prazo, só com a sessão cheia; a contagem é feita com a sessão travada, então
  // nenhuma confirmação ou desistência concorrente a altera. A formação segue planDraw.
  const earlyDraw = allocationPhase(session, now) === "PRIORITY";
  if (earlyDraw && !earlyDrawAllowed({ participants: participants.length, capacity: effectiveCapacity(session) })) {
    throw new UserFacingError(EARLY_DRAW_REQUIREMENT);
  }
  const plan = planDraw({
    participants: participants.length,
    teamSize: session.teamSize,
    overflowMode: session.overflowMode,
    officialIncompleteTeam: session.officialIncompleteTeam,
  });
  if (!plan.ok) throw new UserFacingError(plan.error);
  const rotators = plan.rotatorsRequired > 0 ? participants.filter((registration) => registration.isRotating) : [];
  if (rotators.length !== plan.rotatorsRequired) {
    throw new UserFacingError(
      `Marque exatamente ${plan.rotatorsRequired} rotativo(s) antes do sorteio (marcados: ${rotators.length}).`,
    );
  }
  const rotatorIds = new Set(rotators.map((registration) => registration.memberId));
  const allocated = participants.filter((registration) => !rotatorIds.has(registration.memberId));

  const birthday = await loadApprovedBirthdayTeamForDraw(
    tx,
    session.groupId,
    session.id,
    session.teamSize,
  );
  const birthdayIds = new Set(birthday?.memberIds ?? []);
  if (birthday) {
    for (const id of birthday.memberIds) {
      if (!allocated.some((row) => row.memberId === id)) {
        throw new UserFacingError(
          "Jogador da panela aprovada não está mais entre os participantes alocados.",
        );
      }
    }
  }
  const remainingAllocated = birthday
    ? allocated.filter((row) => !birthdayIds.has(row.memberId))
    : allocated;
  const remainingTeamCount = birthday ? plan.teamCount - 1 : plan.teamCount;
  if (birthday && remainingTeamCount < 1) {
    throw new UserFacingError("Formação incompatível com panela fixa.");
  }
  if (birthday && remainingAllocated.length !== ((remainingTeamCount - 1) * session.teamSize + (plan.incompleteSize ?? session.teamSize))) {
    throw new UserFacingError(
      `Após a panela, restam ${remainingAllocated.length} jogadores; esperados ${remainingTeamCount * session.teamSize}.`,
    );
  }

  const toV2Player = (registration: ParticipantRow): DrawPlayer => ({
    id: registration.memberId,
    strength: playerStrength(registration.member),
  });
  const toPersistedV2 = (registration: ParticipantRow): PersistedPlayer => ({
    id: registration.memberId,
    strength: playerStrength(registration.member),
    attackSnapshot: null,
    defenseSnapshot: null,
    physicalSnapshot: null,
    preferredRoleSnapshot: null,
  });
  const toPersistedV3 = (player: DrawPlayerV3): PersistedPlayer => ({
    id: player.id,
    strength: player.strength,
    attackSnapshot: player.attack,
    defenseSnapshot: player.defense,
    physicalSnapshot: player.physical,
    preferredRoleSnapshot: player.preferredRole,
  });

  // Completeness for all allocated (panela + remaining); A/C needs full attrs.
  const completeness = assessRatingCompleteness(
    allocated.map((registration) => ({
      memberId: registration.memberId,
      displayName: registration.member.nickname?.trim() || registration.member.user.name,
      baseRating: registration.member.baseRating,
      attackRating: registration.member.attackRating,
      defenseRating: registration.member.defenseRating,
      physicalRating: registration.member.physicalRating,
    })),
  );

  let requestedStrategy: BalanceV3Strategy | null = null;
  if (advancedEnabled && completeness.complete) {
    const raw = input.balancingStrategy;
    if (!isBalanceV3Strategy(raw)) {
      throw new UserFacingError(
        "Escolha a estratégia de equilíbrio avançado: Equilíbrio físico (A) ou Distribuição de craques (C).",
      );
    }
    requestedStrategy = raw;
  } else if (advancedEnabled && isBalanceV3Strategy(input.balancingStrategy)) {
    // Incomplete ratings: record intent but do not execute A/C.
    requestedStrategy = input.balancingStrategy;
  }

  const seed = randomBytes(16).toString("hex");
  let algorithmVersion: string = DRAW_ALGORITHM_VERSION;
  let balancingStrategy: string | null = null;
  let optionDistance: number | null = null;
  let options: GeneratedOptionPersist[] = [];
  let diagnostics: DrawBalanceDiagnostics = {
    requestedAlgorithm: advancedEnabled ? "balance-v3" : "balance-v2",
    usedAlgorithm: "balance-v2",
    requestedStrategy,
    usedStrategy: null,
    advancedFlagEnabled: advancedEnabled,
    ratingsComplete: completeness.complete,
    fallbackReason: null,
    missingRatings: completeness.missing.map((row) => ({
      memberId: row.memberId,
      missing: row.missing,
    })),
  };

  try {
    const fixedV2 = birthday
      ? birthday.memberIds.map((id) => toV2Player(allocated.find((r) => r.memberId === id)!))
      : undefined;
    const fixedV3 = birthday
      ? birthday.memberIds.map((id) => {
          const registration = allocated.find((r) => r.memberId === id)!;
          return toDrawPlayerV3({
            id: registration.memberId,
            baseRating: registration.member.baseRating,
            attackRating: registration.member.attackRating!,
            defenseRating: registration.member.defenseRating!,
            physicalRating: registration.member.physicalRating!,
            preferredRole: registration.member.preferredRole,
          });
        })
      : undefined;

    if (advancedEnabled && completeness.complete && requestedStrategy) {
      const v3Players = remainingAllocated.map((registration) =>
        toDrawPlayerV3({
          id: registration.memberId,
          baseRating: registration.member.baseRating,
          attackRating: registration.member.attackRating!,
          defenseRating: registration.member.defenseRating!,
          physicalRating: registration.member.physicalRating!,
          preferredRole: registration.member.preferredRole,
        }),
      );
      const generated = generateDrawOptionsV3({
        players: v3Players,
        teamCount: remainingTeamCount,
        teamSize: session.teamSize,
        incompleteSize: plan.incompleteSize,
        optionsCount: config.drawOptionsCount,
        minDifference: config.drawMinOptionDifference,
        rng: createRng(seed),
        strategy: requestedStrategy,
        fixedTeam: fixedV3,
      });
      algorithmVersion = DRAW_ALGORITHM_VERSION_V3;
      balancingStrategy = generated.strategy;
      optionDistance = generated.optionDistance;
      options = generated.options.map((option) => ({
        teams: option.teams.map((team) => team.map(toPersistedV3)),
        balanceScore: option.balanceScore,
        balanceMetrics: option.metrics,
      }));
      diagnostics = {
        ...diagnostics,
        usedAlgorithm: "balance-v3",
        usedStrategy: generated.strategy,
        fallbackReason: null,
      };
    } else {
      if (advancedEnabled && !completeness.complete) {
        diagnostics.fallbackReason = formatMissingRatingsDiagnostic(completeness);
      }
      // Flag OFF or incomplete ratings: always v2. Never claim A/C was used.
      const generated = generateDrawOptions({
        players: remainingAllocated.map(toV2Player),
        teamCount: remainingTeamCount,
        teamSize: session.teamSize,
        incompleteSize: plan.incompleteSize,
        optionsCount: config.drawOptionsCount,
        minDifference: config.drawMinOptionDifference,
        rng: createRng(seed),
        fixedTeam: fixedV2,
      });
      algorithmVersion = DRAW_ALGORITHM_VERSION;
      balancingStrategy = null;
      optionDistance = generated.optionDistance;
      const byId = new Map(allocated.map((row) => [row.memberId, row]));
      options = generated.options.map((option) => ({
        teams: option.teams.map((team) =>
          team.map((player) => toPersistedV2(byId.get(player.id)!)),
        ),
        balanceScore: option.balanceScore,
        balanceMetrics: null,
      }));
      diagnostics = {
        ...diagnostics,
        usedAlgorithm: "balance-v2",
        usedStrategy: null,
      };
    }
  } catch (error) {
    if (error instanceof DrawGenerationError || error instanceof DrawGenerationErrorV3) {
      throw new UserFacingError(error.message);
    }
    throw error;
  }

  const rotationPool = rotators.map(toPersistedV2);
  const total = (players: PersistedPlayer[]) =>
    players.reduce((sum, player) => sum + player.strength, 0);
  const teamRows = (players: PersistedPlayer[]) =>
    players.map((player) => ({
      memberId: player.id,
      strengthSnapshot: player.strength,
      attackSnapshot: player.attackSnapshot,
      defenseSnapshot: player.defenseSnapshot,
      physicalSnapshot: player.physicalSnapshot,
      preferredRoleSnapshot: player.preferredRoleSnapshot,
    }));

  const last = await tx.draw.findFirst({
    where: { gameSessionId: session.id },
    orderBy: { sequence: "desc" },
    select: { sequence: true },
  });
  const draw = await tx.draw.create({
    data: {
      gameSessionId: session.id,
      sequence: (last?.sequence ?? 0) + 1,
      status: "PRE_VOTING",
      seed,
      algorithmVersion,
      balancingStrategy,
      minOptionDifference: config.drawMinOptionDifference,
      optionDistance,
      balanceDiagnostics: diagnostics,
      createdByUserId: input.actorUserId,
      replacesDrawId: input.replacesDrawId,
      birthdayDraftId: birthday?.draftId ?? null,
      birthdayDraftVersion: birthday?.version ?? null,
      options: {
        create: options.map((option, optionIndex) => ({
          label: OPTION_LABELS[optionIndex]!,
          balanceScore: option.balanceScore,
          balanceMetrics: option.balanceMetrics ?? undefined,
          teams: {
            create: [
              ...option.teams.map((team, teamIndex) => {
                const isBirthday = Boolean(birthday) && teamIndex === 0;
                const position = teamIndex + 1;
                const identity = isBirthday
                  ? { name: BIRTHDAY_TEAM_DISPLAY_NAME, color: BIRTHDAY_TEAM_COLOR_HEX }
                  : drawTeamIdentity(birthday ? position - 1 : position);
                return {
                  position,
                  name: identity.name,
                  color: identity.color,
                  kind: isBirthday ? ("BIRTHDAY" as const) : ("REGULAR" as const),
                  strengthTotal: total(team),
                  structuralVacancies: plan.incompleteSize ? session.teamSize - team.length : 0,
                  players: { create: teamRows(team) },
                };
              }),
              ...(rotationPool.length > 0
                ? [
                    {
                      position: option.teams.length + 1,
                      name: "Rotativos",
                      kind: "ROTATION_POOL" as const,
                      strengthTotal: total(rotationPool),
                      players: { create: teamRows(rotationPool) },
                    },
                  ]
                : []),
            ],
          },
        })),
      },
    },
    select: { id: true, sequence: true, options: {
      select: { id: true, teams: { select: { id: true, players: { select: { memberId: true } } } } },
    } },
  });
  for (const { id, teams } of draw.options) {
    const originalComposition = Object.fromEntries(teams.flatMap((team) =>
      team.players.map(({ memberId }) => [memberId, team.id])));
    await tx.drawOption.update({ where: { id }, data: { originalComposition } });
  }

  await writeAuditLog(tx, {
    groupId: session.groupId,
    actorUserId: input.actorUserId,
    action: "DRAW_GENERATED",
    entityType: "Draw",
    entityId: draw.id,
    gameSessionId: session.id,
    after: {
      sequence: draw.sequence,
      options: options.length,
      teamCount: plan.teamCount,
      rotators: rotationPool.length,
      optionDistance,
      minOptionDifference: config.drawMinOptionDifference,
      algorithmVersion,
      balancingStrategy,
      balanceDiagnostics: diagnostics,
      seed,
      replacesDrawId: input.replacesDrawId,
      earlyDraw,
    },
  });

  return { drawId: draw.id, status: "PRE_VOTING" };
}

/**
 * Torna o Draw oficial e cria os times da sessão a partir da opção vencedora. Só quem
 * ainda é PARTICIPANT entra em SessionTeamPlayer; o Draw em si nunca é reescrito.
 */
async function decideLocked(
  tx: Tx,
  session: LockedSession,
  now: Date,
  input: {
    drawId: string;
    optionId: string;
    method: DrawDecisionMethod;
    actorUserId: string;
    reason?: string;
    tally?: Record<string, number>;
  },
): Promise<void> {
  const updated = await tx.draw.updateMany({
    where: { id: input.drawId, invalidatedAt: null, status: { in: ["VOTING", "TIED"] } },
    data: {
      status: "DECIDED",
      winningOptionId: input.optionId,
      decisionMethod: input.method,
      decidedAt: now,
      decidedByUserId: input.actorUserId,
    },
  });
  if (updated.count !== 1) throw new UserFacingError("O sorteio mudou enquanto você decidia. Atualize a página.");
  await tx.draw.updateMany({ where: { id: input.drawId, votingClosedAt: null }, data: { votingClosedAt: now } });

  if ((await tx.sessionTeam.count({ where: { gameSessionId: session.id } })) > 0) {
    throw new UserFacingError("A sessão já tem times definidos. Refaça o sorteio para substituí-los.");
  }
  const participants = new Set((await loadParticipants(tx, session.id)).map((registration) => registration.memberId));
  const teams = await tx.drawTeam.findMany({
    where: { drawOptionId: input.optionId },
    orderBy: { position: "asc" },
    select: { id: true, position: true, name: true, color: true, kind: true, structuralVacancies: true, players: { select: { memberId: true } } },
  });
  let skipped = 0;
  for (const team of teams) {
    const members = team.players.map((player) => player.memberId).filter((memberId) => participants.has(memberId));
    skipped += team.players.length - members.length;
    await tx.sessionTeam.create({
      data: {
        gameSessionId: session.id,
        sourceDrawTeamId: team.id,
        origin: "DRAW",
        kind: team.kind,
        name: team.name,
        color: team.color,
        // REGULAR e BIRTHDAY entram na rotação Rei da Mesa; ROTATION_POOL fica de fora.
        structuralVacancies: team.structuralVacancies,
        initialQueuePosition: team.kind === "ROTATION_POOL" ? null : team.position,
        players: { create: members.map((memberId) => ({ memberId })) },
      },
    });
  }

  const option = await tx.drawOption.findUniqueOrThrow({ where: { id: input.optionId }, select: { label: true } });
  await writeAuditLog(tx, {
    groupId: session.groupId,
    actorUserId: input.actorUserId,
    action: "DRAW_DECIDED",
    entityType: "Draw",
    entityId: input.drawId,
    gameSessionId: session.id,
    after: { status: "DECIDED", winningOption: option.label, decisionMethod: input.method },
    reason: input.reason,
    metadata: { tally: input.tally ?? null, sessionTeams: teams.length, playersNoLongerParticipants: skipped },
  });
}

// ---------------------------------------------------------------------------
// Formação: times fixos x rotativos (16 a 19 participantes)
// ---------------------------------------------------------------------------

async function assertNoActiveDraw(tx: Tx, sessionId: string): Promise<void> {
  if (await findActiveDraw(tx, sessionId)) {
    throw new UserFacingError("Já existe um sorteio ativo. Para mudar a formação, invalide-o antes.");
  }
}

export async function setOverflowMode(viewer: Viewer, sessionId: string, mode: OverflowMode): Promise<void> {
  await withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertListChangesAllowed(tx, session, now);
    await assertNoActiveDraw(tx, session.id);
    const participants = await tx.sessionRegistration.count({
      where: { gameSessionId: session.id, status: "PARTICIPANT" },
    });
    // Antes do prazo, só rotativos e com a sessão cheia (para o sorteio antecipado): times
    // fixos reduzem a capacidade e devolveriam à espera mensalistas que confirmaram a tempo.
    if (allocationPhase(session, now) === "PRIORITY") {
      if (mode === "FIXED_TEAMS") throw new UserFacingError(EARLY_FIXED_TEAMS_MESSAGE);
      if (!earlyDrawAllowed({ participants, capacity: effectiveCapacity(session) })) {
        throw new UserFacingError(EARLY_FORMATION_REQUIREMENT);
      }
    }
    if (session.overflowMode === mode) return;
    const three = session.teamSize * 3;
    const four = session.teamSize * 4;
    if (!session.overflowMode && (participants <= three || participants >= four)) {
      throw new UserFacingError(`A escolha só se aplica com ${three + 1} a ${four - 1} participantes.`);
    }
    const updated = await tx.gameSession.update({
      where: { id: session.id },
      data: { overflowMode: mode, overflowDecidedAt: now, overflowDecidedByUserId: viewer.user.id },
      select: LOCKED_SESSION_SELECT,
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "SESSION_OVERFLOW_MODE_SET",
      entityType: "GameSession",
      entityId: session.id,
      gameSessionId: session.id,
      before: { overflowMode: session.overflowMode },
      after: { overflowMode: mode },
      metadata: { participants },
    });
    // FIXED_TEAMS reduz a capacidade (excedentes voltam à fila); FLEXIBLE a restaura.
    await rebalanceLockedSession(tx, updated, now);
  });
}

export async function setRotating(
  viewer: Viewer,
  sessionId: string,
  registrationId: string,
  rotating: boolean,
): Promise<void> {
  await withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertListChangesAllowed(tx, session, now);
    await assertNoActiveDraw(tx, session.id);
    if (session.officialIncompleteTeam) {
      throw new UserFacingError("O sorteio escolhe os jogadores fixos e os empréstimos são definidos na escalação.");
    }
    if (session.overflowMode !== "FLEXIBLE_ROTATION") {
      throw new UserFacingError("Rotativos só existem na formação com rotativos.");
    }
    const registration = await tx.sessionRegistration.findFirst({
      where: { id: registrationId, gameSessionId: session.id },
      select: { id: true, status: true, isRotating: true },
    });
    if (!registration || registration.status !== "PARTICIPANT") {
      throw new UserFacingError("Só participantes podem ser rotativos.");
    }
    if (registration.isRotating === rotating) return;
    await tx.sessionRegistration.update({
      where: { id: registration.id },
      data: { isRotating: rotating, rotatingSetByUserId: viewer.user.id, rotatingSetAt: now },
    });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "REGISTRATION_ROTATING_SET",
      entityType: "SessionRegistration",
      entityId: registration.id,
      gameSessionId: session.id,
      before: { isRotating: registration.isRotating },
      after: { isRotating: rotating },
    });
  });
}

// ---------------------------------------------------------------------------
// Sorteio
// ---------------------------------------------------------------------------

export async function generateDraw(
  viewer: Viewer,
  sessionId: string,
  input: { balancingStrategy?: BalanceV3Strategy | null } = {},
): Promise<{ status: "PRE_VOTING" }> {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  return withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertDrawCommandsAllowed(tx, session, now);
    if (await findActiveDraw(tx, session.id)) {
      throw new UserFacingError("Já existe um sorteio ativo. Para refazê-lo, invalide-o com um motivo.");
    }
    // Um sorteio invalidado sem substituto imediato é referenciado pelo próximo.
    const pending = await tx.draw.findFirst({
      where: { gameSessionId: session.id, status: "INVALIDATED", replacedBy: null },
      orderBy: { sequence: "desc" },
      select: { id: true },
    });
    const result = await createDrawLocked(tx, session, now, {
      actorUserId: viewer.user.id,
      replacesDrawId: pending?.id ?? null,
      balancingStrategy: input.balancingStrategy ?? null,
    });
    return { status: result.status };
  });
}

export async function openDrawVoting(
  viewer: Viewer, sessionId: string, drawId: string, overrideRevision?: number,
): Promise<void> {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  await withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertDrawCommandsAllowed(tx, session, now);
    const draw = await tx.draw.findFirst({
      where: { id: drawId, gameSessionId: session.id, invalidatedAt: null, status: "PRE_VOTING" },
      select: { revision: true, minOptionDifference: true, options: {
        select: { id: true, teams: { select: { players: { select: { memberId: true } } } } },
      } },
    });
    if (!draw) throw new UserFacingError("Este sorteio não está em pré-votação.");
    const participants = new Set((await loadParticipants(tx, session.id)).map(({ memberId }) => memberId));
    if (draw.options.length === 0 || draw.options.some(({ teams }) => {
      const members = teams.flatMap(({ players }) => players.map(({ memberId }) => memberId));
      return members.length !== participants.size || members.some((memberId) => !participants.has(memberId));
    })) throw new UserFacingError("O elenco do sorteio não corresponde à lista atual. Invalide o sorteio antes de continuar.");
    const distance = await currentOptionDistance(tx, drawId);
    if (distance === 0) throw new UserFacingError("As opções têm a mesma composição. Altere um time antes de iniciar.");
    const override = distance !== null && distance < draw.minOptionDifference;
    if (override && overrideRevision !== draw.revision) {
      throw new UserFacingError("Confirme a diferença reduzida para a composição atual.");
    }
    await tx.draw.update({ where: { id: drawId }, data: { status: "VOTING", optionDistance: distance, revision: { increment: 1 } } });
    const singleOption = draw.options.length === 1;
    await writeAuditLog(tx, {
      groupId: session.groupId, actorUserId: viewer.user.id, entityId: drawId,
      action: singleOption ? "DRAW_SINGLE_OPTION_CONFIRMED" : "DRAW_VOTING_OPENED", entityType: "Draw", gameSessionId: sessionId,
      before: { status: "PRE_VOTING", revision: draw.revision },
      after: { status: singleOption ? "DECIDED" : "VOTING", distance, minimum: draw.minOptionDifference, override },
    });
    if (singleOption) {
      await decideLocked(tx, session, now, {
        drawId, optionId: draw.options[0].id, method: "SINGLE_OPTION", actorUserId: viewer.user.id,
      });
    } else {
      const voters = await tx.sessionRegistration.findMany({
        where: { ...eligibleDrawVoter, gameSessionId: sessionId },
        select: { member: { select: { userId: true } } },
      });
      await tx.notification.createMany({
        data: voters.map(({ member }) => ({
          groupId: session.groupId, recipientUserId: member.userId, type: "DRAW_VOTING_OPENED",
          title: "Votação aberta!",
          body: "As opções de times estão disponíveis. Vote na sua preferida!",
          data: { url: `/sessions/${sessionId}#votacao-sorteio`, gameSessionId: sessionId, drawId },
          dedupeKey: `DRAW_VOTING_OPENED:${drawId}:${member.userId}`,
        })),
        skipDuplicates: true,
      });
    }
  });
}

/** Voto único por mensalista participante; pode ser trocado enquanto a votação está aberta. */
export async function castVote(viewer: Viewer, sessionId: string, drawId: string, optionId: string): Promise<void> {
  await withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertDrawCommandsAllowed(tx, session, now);
    const draw = await findActiveDraw(tx, session.id);
    if (!draw || draw.id !== drawId) throw new UserFacingError("Este sorteio não está mais ativo. Atualize a página.");
    if (draw.status !== "VOTING") throw new UserFacingError("A votação deste sorteio já foi encerrada.");
    const option = await tx.drawOption.findFirst({ where: { id: optionId, drawId }, select: { id: true, label: true } });
    if (!option) throw new UserFacingError("Opção inválida.");
    if (viewer.member.status !== "ACTIVE" || !(await eligibleVoterIds(tx, session.id)).has(viewer.member.id)) {
      throw new UserFacingError("Só mensalistas confirmados nesta sessão podem votar.");
    }

    const existing = await tx.drawVote.findUnique({
      where: { drawId_voterMemberId: { drawId, voterMemberId: viewer.member.id } },
      select: { id: true, drawOptionId: true, drawOption: { select: { label: true } } },
    });
    if (existing?.drawOptionId === option.id) return;
    const vote = existing
      ? await tx.drawVote.update({ where: { id: existing.id }, data: { drawOptionId: option.id }, select: { id: true } })
      : await tx.drawVote.create({
          data: { drawId, drawOptionId: option.id, voterMemberId: viewer.member.id },
          select: { id: true },
        });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "DRAW_VOTE_CAST",
      entityType: "DrawVote",
      entityId: vote.id,
      gameSessionId: session.id,
      before: existing ? { option: existing.drawOption.label } : undefined,
      after: { option: option.label },
    });
  });
}

/**
 * Encerra a votação. Contam os votos de quem ainda é elegível. Maioria simples decide;
 * empate (inclusive sem votos) fica TIED, sem desempate automático.
 */
export async function closeVoting(viewer: Viewer, sessionId: string, drawId: string): Promise<"DECIDED" | "TIED"> {
  return withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertDrawCommandsAllowed(tx, session, now);
    const draw = await findActiveDraw(tx, session.id);
    if (!draw || draw.id !== drawId) throw new UserFacingError("Este sorteio não está mais ativo. Atualize a página.");
    if (draw.status !== "VOTING") throw new UserFacingError("A votação deste sorteio já foi encerrada.");

    const eligible = await eligibleVoterIds(tx, session.id);
    const options = await tx.drawOption.findMany({
      where: { drawId },
      orderBy: { label: "asc" },
      select: { id: true, label: true, votes: { select: { voterMemberId: true } } },
    });
    const tally = Object.fromEntries(
      options.map((option) => [option.label, option.votes.filter((vote) => eligible.has(vote.voterMemberId)).length]),
    );
    const max = Math.max(...Object.values(tally));
    const leaders = options.filter((option) => tally[option.label] === max);

    if (leaders.length === 1 && max > 0) {
      await decideLocked(tx, session, now, {
        drawId,
        optionId: leaders[0].id,
        method: "VOTE",
        actorUserId: viewer.user.id,
        tally,
      });
      return "DECIDED";
    }
    await tx.draw.update({ where: { id: drawId }, data: { status: "TIED", votingClosedAt: now } });
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "DRAW_VOTING_CLOSED",
      entityType: "Draw",
      entityId: drawId,
      gameSessionId: session.id,
      before: { status: "VOTING" },
      after: { status: "TIED" },
      metadata: { tally, eligibleVoters: eligible.size },
    });
    return "TIED";
  });
}

/** Empate resolvido fora do sistema; o ADMIN registra a opção escolhida e o motivo. */
export async function resolveTie(
  viewer: Viewer,
  sessionId: string,
  input: { drawId: string; optionId: string; reason: string },
): Promise<void> {
  await withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertDrawCommandsAllowed(tx, session, now);
    const draw = await findActiveDraw(tx, session.id);
    if (!draw || draw.id !== input.drawId) throw new UserFacingError("Este sorteio não está mais ativo. Atualize a página.");
    if (draw.status !== "TIED") throw new UserFacingError("Só um sorteio empatado é resolvido pelo administrador.");
    const option = await tx.drawOption.findFirst({ where: { id: input.optionId, drawId: draw.id }, select: { id: true } });
    if (!option) throw new UserFacingError("Opção inválida.");
    await decideLocked(tx, session, now, {
      drawId: draw.id,
      optionId: option.id,
      method: "ADMIN_RESOLUTION",
      actorUserId: viewer.user.id,
      reason: input.reason,
    });
  });
}

/**
 * Refação manual (seção 17): invalida o sorteio ativo, preservando opções, times e
 * votos, e apaga os times da sessão (ainda não usados por nenhuma partida). Vagas livres
 * voltam a ser preenchidas pela fila antes do novo sorteio. Com `regenerate`, cria o novo
 * sorteio na mesma transação; se a geração falhar, nada muda.
 */
export async function invalidateDraw(
  viewer: Viewer,
  sessionId: string,
  input: {
    drawId: string;
    reason: string;
    regenerate: boolean;
    expectedDraftRevision?: number;
    balancingStrategy?: BalanceV3Strategy | null;
  },
): Promise<{ newStatus: "PRE_VOTING" | null }> {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  return withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    await assertDrawCommandsAllowed(tx, session, now);
    const draw = await findActiveDraw(tx, session.id);
    if (!draw || draw.id !== input.drawId) throw new UserFacingError("Este sorteio não está mais ativo. Atualize a página.");
    if ((draw.status === "PRE_VOTING" || input.expectedDraftRevision !== undefined) &&
        (draw.status !== "PRE_VOTING" || draw.revision !== input.expectedDraftRevision)) {
      throw new UserFacingError("O sorteio mudou. Atualize a página antes de refazer.");
    }

    const sessionTeams = await tx.sessionTeam.findMany({
      where: { gameSessionId: session.id },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, kind: true, origin: true, players: { select: { memberId: true } } },
    });
    // Partidas só com times confirmados (cronômetro ainda não ligado) podem ser
    // descartadas para liberar os SessionTeam; partidas já apitadas bloqueiam via
    // participantsFrozen acima.
    const awaiting = await tx.match.findMany({
      where: { gameSessionId: session.id, status: "IN_PROGRESS" },
      select: { id: true, status: true, startedAt: true, pausedAt: true, pausedTotalMs: true },
    });
    for (const match of awaiting) {
      if (!isAwaitingKickoff(match)) continue;
      await tx.matchEvent.deleteMany({ where: { matchId: match.id } });
      await tx.matchPlayer.deleteMany({ where: { matchId: match.id } });
      await tx.match.delete({ where: { id: match.id } });
    }
    await tx.sessionTeamPlayer.deleteMany({ where: { gameSessionId: session.id } });
    await tx.sessionTeam.deleteMany({ where: { gameSessionId: session.id } });

    const invalidated = await tx.draw.updateMany({
      where: { id: draw.id, invalidatedAt: null },
      data: {
        status: "INVALIDATED",
        invalidatedAt: now,
        invalidatedByUserId: viewer.user.id,
        invalidationReason: input.reason,
      },
    });
    if (invalidated.count !== 1) throw new UserFacingError("O sorteio mudou enquanto você agia. Atualize a página.");
    await writeAuditLog(tx, {
      groupId: viewer.group.id,
      actorUserId: viewer.user.id,
      action: "DRAW_INVALIDATED",
      entityType: "Draw",
      entityId: draw.id,
      gameSessionId: session.id,
      before: {
        status: draw.status,
        sequence: draw.sequence,
        revision: draw.revision,
        winningOptionId: draw.winningOptionId,
        decisionMethod: draw.decisionMethod,
        sessionTeams: sessionTeams.map((team) => ({
          name: team.name,
          kind: team.kind,
          origin: team.origin,
          memberIds: team.players.map((player) => player.memberId),
        })),
      },
      after: { status: "INVALIDATED" },
      reason: input.reason,
      metadata: { regenerate: input.regenerate },
    });
    // Sem sorteio ativo, a fila volta a promover sozinha (seção 11); com `regenerate`, o
    // novo sorteio já inclui quem foi promovido e volta a travar a lista.
    if (draw.status !== "PRE_VOTING" || !input.regenerate) await rebalanceLockedSession(tx, session, now);

    if (!input.regenerate) return { newStatus: null };
    const created = await createDrawLocked(tx, session, now, {
      actorUserId: viewer.user.id,
      replacesDrawId: draw.id,
      balancingStrategy: input.balancingStrategy ?? null,
    });
    return { newStatus: created.status };
  });
}
