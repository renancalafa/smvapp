import { carryoverReason, replacementWinner, type Replacement, type ReplacementEdit } from "@/domain/match/replacements";
import { writeAuditLog } from "@/server/audit";
import { selectBorrowers } from "@/domain/match/borrowing";
import { comparePartitionsV3, isBalanceV3Strategy, type DrawPlayerV3 } from "@/domain/draw/balance-v3";
import type { Viewer } from "@/server/auth/dal";
import { UserFacingError } from "@/server/errors";
import type { Prisma } from "@/generated/prisma/client";

// Only snapshots for a specific played match can seed the next lineup. Match version
// orders snapshots even when transactions start before they acquire the session lock.
export async function readMatchReplacements(tx: Prisma.TransactionClient, sessionId: string, matchId: string) {
  const rows = await tx.auditLog.findMany({
    where: { gameSessionId: sessionId, entityType: "Match", entityId: matchId, action: "MATCH_REPLACEMENTS_RESOLVED" },
    select: { after: true },
  });
  const payload = rows.map((row) => row.after)
    .filter((value) => value && typeof value === "object" && !Array.isArray(value))
    .sort((a, b) => Number((b as Prisma.JsonObject).version) - Number((a as Prisma.JsonObject).version))[0];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const entries = payload.active;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry): Replacement[] => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const { teamId, outMemberId, inMemberId } = entry;
    return typeof teamId === "string" && typeof outMemberId === "string" && typeof inMemberId === "string"
      ? [{ teamId, outMemberId, inMemberId }]
      : [];
  });
}

export async function resolveLineup(
  tx: Prisma.TransactionClient,
  sessionId: string,
  teams: [string, string],
  now: Date,
  previous: (Parameters<typeof replacementWinner>[0] & { id: string }) | undefined,
  edits: ReplacementEdit[] = [],
  borrowerIds: string[] = [],
) {
  const official = await tx.sessionTeamPlayer.findMany({
    where: { gameSessionId: sessionId },
    orderBy: { memberId: "asc" },
    select: { memberId: true, sessionTeamId: true, sessionTeam: { select: { kind: true } } },
  });
  const registrations = await tx.sessionRegistration.findMany({
    where: {
      gameSessionId: sessionId,
      status: "PARTICIPANT",
      OR: [{ attendance: null }, { attendance: "PRESENT" }],
      unavailabilities: {
        none: { startedAt: { lte: now }, OR: [{ endedAt: null }, { endedAt: { gt: now } }] },
      },
    },
    select: { memberId: true, member: { select: { status: true, user: { select: { disabledAt: true } } } } },
  });
  const eligible = new Set(registrations.map((row) => row.memberId));
  const borrowEligible = new Set(registrations.filter(({ member }) => member.status === "ACTIVE" && !member.user.disabledAt)
    .map(({ memberId }) => memberId));
  const home = new Map(official.map((row) => [row.memberId, row.sessionTeamId]));
  const prior = previous ? await readMatchReplacements(tx, sessionId, previous.id) : [];
  const winner = previous ? replacementWinner(previous) : null;
  const active: Replacement[] = [];
  const changes: { replacement: ReplacementEdit; reason: string }[] = [];
  const editsBySlot = new Map(edits.map((edit) => [edit.outMemberId, edit]));
  if (editsBySlot.size !== edits.length) throw new UserFacingError("Há substituições duplicadas.");

  for (const replacement of prior) {
    const edit = editsBySlot.get(replacement.outMemberId);
    const reason = edit ? (edit.inMemberId ? "SUPERSEDED" : "CANCELLED")
      : home.get(replacement.outMemberId) !== replacement.teamId ? "OFFICIAL_SLOT_CHANGED"
      : carryoverReason(replacement, winner, teams, home.get(replacement.inMemberId) ?? null,
          eligible.has(replacement.inMemberId));
    changes.push({ replacement, reason: reason ?? "CARRIED" });
    if (!reason) active.push(replacement);
  }
  for (const edit of edits) {
    if (!teams.includes(edit.teamId) || home.get(edit.outMemberId) !== edit.teamId) {
      throw new UserFacingError("A vaga não pertence ao confronto atual.");
    }
    if (!edit.inMemberId) continue;
    const incomingHome = home.get(edit.inMemberId);
    if (edit.inMemberId === edit.outMemberId || !eligible.has(edit.inMemberId) ||
        (incomingHome && teams.includes(incomingHome))) {
      throw new UserFacingError("O substituto precisa estar disponível e fora dos times em campo.");
    }
    active.push({ ...edit, inMemberId: edit.inMemberId });
    changes.push({ replacement: edit, reason: "SELECTED" });
  }
  const bySlot = new Map(active.map((row) => [row.outMemberId, row.inMemberId]));
  const used = new Set<string>();
  const players = official.flatMap(({ memberId, sessionTeamId }) => {
    if (!teams.includes(sessionTeamId)) return [];
    const effectiveMember = bySlot.get(memberId) ?? memberId;
    if (!eligible.has(effectiveMember)) return [];
    if (used.has(effectiveMember)) throw new UserFacingError("Um jogador não pode ocupar duas vagas.");
    used.add(effectiveMember);
    return [{ memberId: effectiveMember, teamId: sessionTeamId, role: "FIELD" as const, enteredAt: now }];
  });
  const [rosterA, rosterB] = teams.map((teamId) => players.filter((row) => row.teamId === teamId));
  const incomplete = await tx.sessionTeam.findFirst({
    where: { gameSessionId: sessionId, id: { in: teams }, structuralVacancies: { gt: 0 } },
    select: {
      id: true, structuralVacancies: true, gameSession: { select: { teamSize: true } },
      sourceDrawTeam: { select: { drawOption: { select: { draw: { select: { balancingStrategy: true } } } } } },
    },
  });
  const borrowing: { memberId: string; homeTeamId: string; receivingTeamId: string; action: string }[] = [];
  let unfilled = 0;
  let balance: [number, number] | null = null;
  if (incomplete) {
    const snapshots = await tx.drawTeamPlayer.findMany({
      where: { drawTeam: { sessionTeams: { some: { gameSessionId: sessionId } } } },
      select: { memberId: true, strengthSnapshot: true, attackSnapshot: true, defenseSnapshot: true,
        physicalSnapshot: true, preferredRoleSnapshot: true },
    });
    const levels = new Map(snapshots.map(({ memberId, strengthSnapshot }) => [memberId, strengthSnapshot]));
    const history = await tx.matchBorrowing.findMany({
      where: { gameSessionId: sessionId, action: { in: ["ASSIGNED", "CARRIED", "MANUAL"] } },
      select: { matchId: true, memberId: true, occurredAt: true },
    });
    const candidates = official.flatMap(({ memberId, sessionTeamId, sessionTeam }) => {
      if (sessionTeam.kind === "ROTATION_POOL" || !borrowEligible.has(memberId) ||
          used.has(memberId) || teams.includes(sessionTeamId)) return [];
      const turns = history.filter((entry) => entry.memberId === memberId);
      return [{
        memberId, homeTeamId: sessionTeamId, level: levels.get(memberId) ?? null,
        turns: new Set(turns.map(({ matchId }) => matchId)).size,
        lastTurn: Math.max(0, ...turns.map(({ occurredAt }) => occurredAt.getTime())),
      }];
    });
    const priorLoans = previous && winner === incomplete.id
      ? await tx.matchPlayer.findMany({
          where: { matchId: previous.id, teamId: incomplete.id, leftAt: null },
          select: { memberId: true },
        })
      : [];
    const priorIds = new Set(priorLoans.map(({ memberId }) => memberId));
    const priorBorrowers = new Set(history.filter((row) => row.matchId === previous?.id).map(({ memberId }) => memberId));
    const carried = candidates.filter(({ memberId }) => priorIds.has(memberId) && priorBorrowers.has(memberId))
      .slice(0, incomplete.structuralVacancies);
    const carriedIds = new Set(carried.map(({ memberId }) => memberId));
    const receiving = teams[0] === incomplete.id ? rosterA : rosterB;
    const opposing = teams[0] === incomplete.id ? rosterB : rosterA;
    const explicit = new Set(borrowerIds);
    if (explicit.size !== borrowerIds.length || explicit.size > incomplete.structuralVacancies ||
        borrowerIds.some((id) => !candidates.some(({ memberId }) => id === memberId))) {
      throw new UserFacingError("Escolha jogadores disponíveis dos times que estão descansando.");
    }
    const manual = candidates.filter(({ memberId }) => explicit.has(memberId));
    const retained = carried.filter(({ memberId }) => !explicit.has(memberId))
      .slice(0, incomplete.structuralVacancies - manual.length);
    const occupied = [...manual, ...retained];
    const occupiedIds = new Set(occupied.map(({ memberId }) => memberId));
    const remaining = incomplete.structuralVacancies - occupied.length;
    const available = candidates.filter(({ memberId }) => !occupiedIds.has(memberId));
    const strategy = incomplete.sourceDrawTeam?.drawOption.draw.balancingStrategy;
    const advanced = new Map<string, DrawPlayerV3>();
    for (const row of snapshots) {
      if (row.attackSnapshot === null || row.defenseSnapshot === null || row.physicalSnapshot === null) continue;
      advanced.set(row.memberId, {
        id: row.memberId, strength: row.strengthSnapshot, overall: row.strengthSnapshot,
        attack: row.attackSnapshot, defense: row.defenseSnapshot, physical: row.physicalSnapshot,
        preferredRole: row.preferredRoleSnapshot,
      });
    }
    const fixedIds = [...receiving.map(({ memberId }) => memberId), ...occupied.map(({ memberId }) => memberId)];
    const oppositeIds = opposing.map(({ memberId }) => memberId);
    const advancedComplete = [...fixedIds, ...oppositeIds, ...available.map(({ memberId }) => memberId)]
      .every((id) => advanced.has(id));
    const opponent = oppositeIds.map((id) => advanced.get(id)!);
    const selected = selectBorrowers(
      available, Math.min(remaining, available.length),
      [...receiving.map(({ memberId }) => levels.get(memberId) ?? 3), ...occupied.map(({ level }) => level ?? 3)],
      opposing.reduce((total, { memberId }) => total + (levels.get(memberId) ?? 3), 0),
      isBalanceV3Strategy(strategy) && advancedComplete && opponent.length
        ? (left, right) => {
            const partition = (selection: typeof left) => [
              [...fixedIds, ...selection.map(({ memberId }) => memberId)].map((id) => advanced.get(id)!),
              opponent,
            ];
            return comparePartitionsV3(partition(left), partition(right), strategy);
          }
        : undefined,
    );
    for (const { memberId, homeTeamId } of [...occupied, ...selected]) {
      receiving.push({ memberId, teamId: incomplete.id, role: "FIELD", enteredAt: now });
      borrowing.push({
        memberId, homeTeamId, receivingTeamId: incomplete.id,
        action: explicit.has(memberId) ? "MANUAL" : carriedIds.has(memberId) ? "CARRIED" : "ASSIGNED",
      });
    }
    const { teamSize } = incomplete.gameSession;
    unfilled = Math.max(0, teamSize - receiving.length) + Math.max(0, teamSize - opposing.length);
    const total = (roster: typeof receiving) => roster.reduce((sum, { memberId }) => sum + (levels.get(memberId) ?? 3), 0);
    balance = [total(rosterA), total(rosterB)];
  } else if (borrowerIds.length) throw new UserFacingError("Este confronto não tem vagas para empréstimo.");
  return { rosterA, rosterB, active, changes, borrowing, unfilled, balance, teams, previousMatchId: previous?.id };
}

export async function releaseBorrowing(
  tx: Prisma.TransactionClient, matchId: string, now: Date,
  reason: string | ((loan: { homeTeamId: string; receivingTeamId: string }) => string),
  keep: ReadonlySet<string> = new Set(),
) {
  const events = await tx.matchBorrowing.findMany({
    where: { matchId }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
  });
  const latest = new Map(events.map((entry) => [entry.memberId, entry]));
  const released = [...latest.values()].filter((entry) => entry.action !== "RELEASED" && !keep.has(entry.memberId));
  if (!released.length) return;
  await tx.matchBorrowing.createMany({
    data: released.map(({ memberId, homeTeamId, receivingTeamId, gameSessionId }) => ({
      matchId, memberId, homeTeamId, receivingTeamId, gameSessionId,
      action: "RELEASED",
      releaseReason: typeof reason === "string" ? reason : reason({ homeTeamId, receivingTeamId }),
      occurredAt: now,
    })),
  });
}

export async function persistBorrowing(
  tx: Prisma.TransactionClient, sessionId: string, matchId: string, now: Date, operatorId: string,
  lineup: Awaited<ReturnType<typeof resolveLineup>>,
) {
  if (lineup.previousMatchId) {
    await releaseBorrowing(tx, lineup.previousMatchId, now, ({ homeTeamId, receivingTeamId }) => {
      if (!lineup.teams.includes(receivingTeamId)) return "TEAM_LEFT_PITCH";
      if (lineup.teams.includes(homeTeamId)) return "HOME_TEAM_ENTERED";
      return "UNAVAILABLE_OR_REPLACED";
    },
      new Set(lineup.borrowing.map(({ memberId }) => memberId)));
  }
  if (lineup.borrowing.length) {
    await tx.matchBorrowing.createMany({
      data: lineup.borrowing.map((entry) => ({
        ...entry, gameSessionId: sessionId, matchId, occurredAt: now,
        operatorId: entry.action === "MANUAL" ? operatorId : null,
      })),
    });
  }
}

export async function auditReplacements(
  tx: Prisma.TransactionClient, viewer: Viewer, sessionId: string, matchId: string, operationId: string, version: number,
  lineup: Pick<Awaited<ReturnType<typeof resolveLineup>>, "active" | "changes">,
) {
  if (!lineup.changes.length) return;
  await writeAuditLog(tx, {
    groupId: viewer.group.id, actorUserId: viewer.user.id,
    action: "MATCH_REPLACEMENTS_RESOLVED", entityType: "Match", entityId: matchId,
    gameSessionId: sessionId, operationId,
    after: { version, active: lineup.active, changes: lineup.changes },
  });
}
