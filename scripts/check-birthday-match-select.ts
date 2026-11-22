// SOMENTE DESENVOLVIMENTO: Panela (BIRTHDAY) elegível no placar / kickoff (rollback).
//
//   npm run check:birthday-match-select
import "dotenv/config";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { isPlayableTeamKind } from "../src/domain/match/queue";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import type { Viewer } from "../src/server/auth/dal";

type Tx = Prisma.TransactionClient;
type ResolveHook = (
  specifier: string,
  context: unknown,
  nextResolve: (specifier: string, context: unknown) => unknown,
) => unknown;

class SetupError extends Error {}
class Rollback extends Error {}

const emptyModule = pathToFileURL(path.resolve("node_modules/next/dist/compiled/server-only/empty.js")).href;
(nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "server-only" ? { url: emptyModule, shortCircuit: true } : nextResolve(specifier, context),
});

const txStore = new AsyncLocalStorage<Tx>();
(globalThis as { prisma?: unknown }).prisma = new Proxy(
  {},
  {
    get(_target, property) {
      const tx = txStore.getStore();
      if (!tx) throw new Error("db usado fora de uma transação de teste.");
      if (property === "$transaction") return <T>(run: (inner: Tx) => Promise<T>) => run(tx);
      return Reflect.get(tx, property);
    },
  },
);

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const matches = await import("../src/server/modules/matches/service");
  const { getLiveBoard } = await import("../src/server/modules/matches/queries");
  const { UserFacingError } = await import("../src/server/errors");

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    await prisma.$transaction(
      (tx) =>
        txStore.run(tx, async () => {
          const group = await tx.group.findFirst({
            orderBy: { createdAt: "asc" },
            select: { id: true, name: true, timezone: true },
          });
          if (!group) throw new SetupError("Nenhum Group.");
          const season = await tx.season.findFirst({ where: { groupId: group.id }, select: { id: true } });
          if (!season) throw new SetupError("Nenhuma Season.");
          const admin = await tx.groupMember.findFirst({
            where: { groupId: group.id, role: "ADMIN", status: "ACTIVE" },
            select: {
              id: true,
              role: true,
              modality: true,
              status: true,
              user: { select: { id: true, username: true, name: true } },
            },
          });
          if (!admin) throw new SetupError("Nenhum ADMIN.");
          const players = await tx.groupMember.findMany({
            where: { groupId: group.id, role: "PLAYER", status: "ACTIVE" },
            orderBy: { user: { username: "asc" } },
            take: 8,
            select: { id: true, modality: true },
          });
          if (players.length < 8) throw new SetupError("Precisa de 8 jogadores (npm run seed:test-players).");

          const adminViewer: Viewer = {
            sessionId: "check-birthday-match-select",
            user: {
              id: admin.user.id,
              username: admin.user.username,
              name: admin.user.name,
              mustChangePassword: false,
            },
            group,
            member: {
              id: admin.id,
              role: admin.role,
              modality: admin.modality,
              status: admin.status,
            },
          };

          const now = Date.now();
          const hour = 3_600_000;
          const session = await tx.gameSession.create({
            data: {
              groupId: group.id,
              seasonId: season.id,
              status: "OPEN",
              type: "BIRTHDAY_DRAFT",
              origin: "EXTRAORDINARY",
              scheduledFor: new Date(now + 24 * hour),
              startsAt: new Date(now - hour),
              endsAt: new Date(now + 26 * hour),
              maxExtraMinutes: 10,
              registrationOpensAt: new Date(now - 3 * hour),
              openedAt: new Date(now - 3 * hour),
              priorityDeadlineAt: new Date(now - 2 * hour),
              priorityClosedAt: new Date(now - 2 * hour),
              maxPlayers: 20,
              teamSize: 2,
              matchDurationSec: 420,
              drawOptionsCount: 1,
              drawMinOptionDifference: 1,
              dailyFeeCents: 1000,
              venueName: "Teste panela match select (rollback)",
            },
            select: { id: true },
          });

          const draw = await tx.draw.create({
            data: {
              gameSessionId: session.id,
              sequence: 1,
              status: "VOTING",
              seed: "check-birthday-match-select",
              algorithmVersion: "balance-v1",
              minOptionDifference: 1,
              createdByUserId: admin.user.id,
              options: {
                create: {
                  label: "A",
                  balanceScore: 0,
                  teams: {
                    create: [
                      {
                        position: 1,
                        name: "Panela",
                        color: "#C9A227",
                        kind: "BIRTHDAY" as const,
                        strengthTotal: 0,
                      },
                      ...[2, 3, 4].map((position) => ({
                        position,
                        name: `Time ${position}`,
                        kind: "REGULAR" as const,
                        strengthTotal: 0,
                      })),
                    ],
                  },
                },
              },
            },
            select: {
              id: true,
              options: {
                select: { id: true, teams: { select: { id: true, position: true, kind: true } } },
              },
            },
          });
          const option = draw.options[0]!;
          await tx.draw.update({
            where: { id: draw.id },
            data: {
              status: "DECIDED",
              decisionMethod: "SINGLE_OPTION",
              winningOptionId: option.id,
              decidedAt: new Date(),
              decidedByUserId: admin.user.id,
              votingClosedAt: new Date(),
            },
          });

          const sessionTeams: { id: string; position: number; kind: "REGULAR" | "BIRTHDAY" }[] = [];
          for (const drawTeam of option.teams) {
            if (drawTeam.kind !== "REGULAR" && drawTeam.kind !== "BIRTHDAY") {
              throw new SetupError(`Kind inesperado no sorteio de teste: ${drawTeam.kind}`);
            }
            const kind = drawTeam.kind;
            const created = await tx.sessionTeam.create({
              data: {
                gameSessionId: session.id,
                sourceDrawTeamId: drawTeam.id,
                origin: "DRAW",
                kind,
                name: kind === "BIRTHDAY" ? "Panela" : `Time ${drawTeam.position}`,
                color: kind === "BIRTHDAY" ? "#C9A227" : null,
                // Legado: BIRTHDAY sem posição persistida — loader usa DrawTeam.position.
                initialQueuePosition: kind === "REGULAR" ? drawTeam.position : null,
              },
              select: { id: true },
            });
            sessionTeams.push({ id: created.id, position: drawTeam.position, kind });
          }
          sessionTeams.sort((a, b) => a.position - b.position);
          const panela = sessionTeams.find((t) => t.kind === "BIRTHDAY")!;
          const azul = sessionTeams.find((t) => t.position === 2)!;

          for (let i = 0; i < 8; i++) {
            const member = players[i]!;
            const team = sessionTeams[Math.floor(i / 2)]!;
            await tx.sessionRegistration.create({
              data: {
                gameSessionId: session.id,
                memberId: member.id,
                status: "PARTICIPANT",
                queuedAt: new Date(),
                queueSortAt: new Date(),
                priorityTier: "GENERAL",
                modalitySnapshot: member.modality,
                source: "ADMIN",
                respondedAt: new Date(),
              },
            });
            await tx.sessionTeamPlayer.create({
              data: { sessionTeamId: team.id, gameSessionId: session.id, memberId: member.id },
            });
          }

          const board = await getLiveBoard(group.id, session.id, new Date());
          check("live board carrega", !!board);
          check("teamCount = 4 com Panela + 3 regulares", board?.teamCount === 4);
          const birthdayOnBoard = board?.teams.find((t) => t.kind === "BIRTHDAY");
          check("board expõe time BIRTHDAY", !!birthdayOnBoard);
          check("display name Panela", birthdayOnBoard?.name === "Panela");
          check(
            "UI playable inclui Panela",
            (board?.teams.filter((t) => isPlayableTeamKind(t.kind)).length ?? 0) === 4,
          );

          const kicked = await matches.kickoffMatchWithTeams(adminViewer, session.id, {
            operationId: randomUUID(),
            expectedSequence: 1,
            teamAId: panela.id,
            teamBId: azul.id,
          });
          check("kickoff Panela × Time 2 ok", kicked.teamA.id === panela.id && kicked.teamB.id === azul.id);
          check("MatchView teamA.kind = BIRTHDAY", kicked.teamA.kind === "BIRTHDAY");
          check("MatchView teamA.name = Panela", kicked.teamA.name === "Panela");

          try {
            await matches.kickoffMatchWithTeams(adminViewer, session.id, {
              operationId: randomUUID(),
              expectedSequence: 2,
              teamAId: panela.id,
              teamBId: panela.id,
            });
            check("rejeita mesmo time nos dois lados", false);
          } catch (error) {
            check(
              "rejeita mesmo time nos dois lados",
              error instanceof UserFacingError && /diferentes/i.test(error.message),
              error instanceof Error ? error.message : undefined,
            );
          }

          throw new Rollback();
        }),
      { maxWait: 10_000, timeout: 120_000 },
    );
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  } finally {
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok);
  for (const row of results) {
    console.log(`${row.ok ? "ok  " : "FAIL"} ${row.name}${row.detail ? ` — ${row.detail}` : ""}`);
  }
  if (failed.length) {
    console.error(`\n${failed.length}/${results.length} falharam.`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${results.length}/${results.length} verificações passaram. Nada foi gravado (rollback).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
