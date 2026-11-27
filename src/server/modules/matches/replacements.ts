import { carryoverReason, replacementWinner, type Replacement, type ReplacementEdit } from "@/domain/match/replacements";
import { writeAuditLog } from "@/server/audit";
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
) {
  const official = await tx.sessionTeamPlayer.findMany({
    where: { gameSessionId: sessionId },
    orderBy: { memberId: "asc" },
    select: { memberId: true, sessionTeamId: true },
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
    select: { memberId: true },
  });
  const eligible = new Set(registrations.map((row) => row.memberId));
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
  return { rosterA, rosterB, active, changes };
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
