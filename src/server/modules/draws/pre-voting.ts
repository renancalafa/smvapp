import "server-only";
import { partitionDistance } from "@/domain/draw/partition";
import { evaluatePartitionV3, type DrawPlayerV3 } from "@/domain/draw/balance-v3";
import type { Prisma } from "@/generated/prisma/client";
import { writeAuditLog } from "@/server/audit";
import type { Viewer } from "@/server/auth/dal";
import { UserFacingError } from "@/server/errors";
import { withLockedSession } from "@/server/modules/sessions/service";

type Tx = Prisma.TransactionClient;
type Assignments = Record<string, string>;
const actions = { swap: "DRAW_PLAYERS_SWAPPED", undo: "DRAW_SWAP_UNDONE", restore: "DRAW_OPTION_RESTORED" } as const;

export async function currentOptionDistance(tx: Tx, drawId: string) {
  const options = await tx.drawOption.findMany({
    where: { drawId },
    select: { teams: { select: { kind: true, players: { select: { memberId: true } } } } },
  });
  const partitions = options.map(({ teams }) => teams.filter(({ kind }) => kind === "REGULAR")
    .map(({ players }) => players.map(({ memberId }) => memberId)));
  let minimum: number | null = null;
  for (let i = 0; i < partitions.length; i++) {
    for (let j = 0; j < i; j++) {
      const distance = partitionDistance(partitions[i], partitions[j], true);
      minimum = minimum === null ? distance : Math.min(minimum, distance);
    }
  }
  return minimum;
}

export type DraftEdit = {
  drawId: string;
  optionId: string;
  revision: number;
  operationId: string;
  kind: keyof typeof actions;
  first?: string;
  second?: string;
};

function object(value: Prisma.JsonValue | null): Prisma.JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function assignments(value: Prisma.JsonValue | null): Assignments {
  return Object.fromEntries(Object.entries(object(value)).flatMap(([key, val]) => typeof val === "string" ? [[key, val]] : []));
}

export async function editDraft(viewer: Viewer, sessionId: string, input: DraftEdit) {
  if (viewer.member.role !== "ADMIN") throw new UserFacingError("Acesso restrito a administradores.");
  return withLockedSession(viewer.group.id, sessionId, async (tx, session, now) => {
    const option = await tx.drawOption.findFirst({
      where: { id: input.optionId, drawId: input.drawId, draw: { gameSessionId: sessionId } },
      select: {
        originalComposition: true, balanceScore: true, balanceMetrics: true,
        draw: { select: { status: true, revision: true, optionDistance: true } },
        teams: { select: { id: true, kind: true, strengthTotal: true, players: true } },
      },
    });
    if (!option) throw new UserFacingError("Opção de sorteio inválida.");
    const history = await tx.auditLog.findMany({
      where: { gameSessionId: sessionId, entityType: "DrawOption", entityId: input.optionId, action: { in: Object.values(actions) } },
      select: { id: true, before: true, after: true, metadata: true, actorUserId: true, action: true },
    });
    const replay = history.find((row) => object(row.metadata).operationId === input.operationId);
    if (replay) {
      const recorded = object(replay.metadata);
      if (replay.actorUserId !== viewer.user.id || replay.action !== actions[input.kind] ||
          recorded.first !== (input.first ?? null) || recorded.second !== (input.second ?? null) ||
          recorded.expectedRevision !== input.revision) {
        throw new UserFacingError("Identificador de operação já utilizado.");
      }
      return;
    }
    if (session.status === "CANCELLED" || session.status === "FINISHED" || now >= session.endsAt ||
        option.draw.status !== "PRE_VOTING") throw new UserFacingError("O sorteio não está mais em pré-votação.");
    if (option.draw.revision !== input.revision) throw new UserFacingError("O sorteio mudou. Atualize a página antes de editar.");

    const players = option.teams.flatMap(({ players }) => players);
    const before = Object.fromEntries(players.map(({ memberId, drawTeamId }) => [memberId, drawTeamId]));
    let after = { ...before };
    let undoOf: string | null = null;
    if (input.kind === "swap") {
      const a = input.first ? before[input.first] : undefined;
      const b = input.second ? before[input.second] : undefined;
      if (!input.first || !input.second || !a || !b || a === b ||
          option.teams.some((team) => (team.id === a || team.id === b) && team.kind !== "REGULAR")) {
        throw new UserFacingError("Selecione jogadores de dois times editáveis desta opção.");
      }
      after[input.first] = b;
      after[input.second] = a;
    } else if (input.kind === "restore") {
      after = option.originalComposition ? assignments(option.originalComposition) : before;
    } else {
      const ordered = [...history].sort((a, b) => Number(object(b.after).revision) - Number(object(a.after).revision));
      const undone = new Set<Prisma.JsonValue>();
      for (const row of ordered) {
        if (row.action === actions.restore) break;
        if (row.action === actions.undo) undone.add(object(row.after).undoOf ?? null);
        if (row.action === actions.swap && !undone.has(row.id)) {
          after = assignments(object(row.before).assignments ?? null);
          undoOf = row.id;
          break;
        }
      }
      if (!undoOf) throw new UserFacingError("Não há troca para desfazer nesta opção.");
    }

    const totals = option.teams.map((team) => {
      const roster = players.filter(({ memberId }) => after[memberId] === team.id);
      if (roster.length !== team.players.length) throw new UserFacingError("A composição não preserva o tamanho dos times.");
      return { id: team.id, kind: team.kind, roster, strength: roster.reduce((sum, row) => sum + row.strengthSnapshot, 0) };
    });
    for (const row of players) {
      const team = after[row.memberId];
      if (team !== row.drawTeamId) await tx.drawTeamPlayer.update({ where: { id: row.id }, data: { drawTeamId: team } });
    }
    for (const { id, strength } of totals) await tx.drawTeam.update({ where: { id }, data: { strengthTotal: strength } });
    const playable = totals.filter(({ kind }) => kind !== "ROTATION_POOL");
    const fullSize = Math.max(...playable.map(({ roster }) => roster.length));
    const normalized = playable.map(({ strength, roster }) => strength * fullSize / roster.length);
    const score = Math.max(...normalized) - Math.min(...normalized);
    const metrics = option.balanceMetrics && playable.every(({ roster }) => roster.every((row) =>
      row.attackSnapshot !== null && row.defenseSnapshot !== null && row.physicalSnapshot !== null))
      ? evaluatePartitionV3(playable.map(({ roster }) => roster.map((row): DrawPlayerV3 => ({
          id: row.memberId, strength: row.strengthSnapshot, overall: row.strengthSnapshot,
          attack: row.attackSnapshot!, defense: row.defenseSnapshot!, physical: row.physicalSnapshot!,
          preferredRole: row.preferredRoleSnapshot,
        }))))
      : undefined;
    await tx.drawOption.update({
      where: { id: input.optionId },
      data: { originalComposition: option.originalComposition ? undefined : before,
        balanceScore: score, balanceMetrics: metrics ? { ...metrics } : undefined },
    });
    const distance = await currentOptionDistance(tx, input.drawId);
    const revision = input.revision + 1;
    await tx.draw.update({ where: { id: input.drawId }, data: { revision, optionDistance: distance } });
    await writeAuditLog(tx, {
      groupId: session.groupId, gameSessionId: sessionId, entityType: "DrawOption", entityId: input.optionId,
      actorUserId: viewer.user.id, action: actions[input.kind],
      metadata: { drawId: input.drawId, operationId: input.operationId, expectedRevision: input.revision,
        first: input.first ?? null, second: input.second ?? null },
      before: { assignments: before, score: option.balanceScore, metrics: option.balanceMetrics,
        distance: option.draw.optionDistance, totals: option.teams.map(({ id, strengthTotal }) => ({ id, strengthTotal })) },
      after: { assignments: after, score, metrics: metrics ? { ...metrics } : null, distance, revision, undoOf,
        totals: totals.map(({ id, strength }) => ({ id, strengthTotal: strength })) },
    });
  });
}
