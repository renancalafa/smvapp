import type { Prisma } from "../../src/generated/prisma/client";

/** Persist the minimum official gameplay for rollback tests of post-session behavior. */
export async function createFinishedGameplay(
  tx: Prisma.TransactionClient,
  sessionId: string,
  actorUserId: string,
) {
  const endedAt = new Date();
  const startedAt = new Date(endedAt.getTime() - 60_000);
  const draw = await tx.draw.create({
    data: {
      gameSessionId: sessionId,
      sequence: 1,
      seed: "finished-gameplay-fixture",
      algorithmVersion: "balance-v1",
      minOptionDifference: 1,
      createdByUserId: actorUserId,
      options: {
        create: {
          label: "A",
          balanceScore: 0,
          teams: {
            create: ["Branco", "Azul"].map((name, index) => ({
              name,
              position: index + 1,
              kind: "REGULAR" as const,
              strengthTotal: 0,
            })),
          },
        },
      },
    },
    select: { id: true, options: { select: { id: true, teams: true } } },
  });
  const option = draw.options[0]!;
  await tx.draw.update({
    where: { id: draw.id },
    data: {
      status: "DECIDED",
      decisionMethod: "SINGLE_OPTION",
      winningOptionId: option.id,
      decidedAt: startedAt,
      decidedByUserId: actorUserId,
      votingClosedAt: startedAt,
    },
  });
  const teams = [];
  for (const team of option.teams) {
    teams.push(await tx.sessionTeam.create({
      data: {
        gameSessionId: sessionId,
        sourceDrawTeamId: team.id,
        origin: "DRAW",
        kind: team.kind,
        name: team.name,
        initialQueuePosition: team.position,
      },
      select: { id: true },
    }));
  }
  await tx.match.create({
    data: {
      gameSessionId: sessionId,
      sequence: 1,
      teamAId: teams[0]!.id,
      teamBId: teams[1]!.id,
      status: "FINISHED",
      plannedDurationSec: 420,
      startedAt,
      endedAt,
    },
  });
}
