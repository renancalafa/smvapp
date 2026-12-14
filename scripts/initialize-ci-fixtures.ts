import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";

const RATINGS = [3, 4, 2, 5, 3, 1, 4, 3, 2, 5, 3, 4, 1, 3, 2, 4, 5, 3, 2, 3];
const MONTHLY_PLAYERS = 12;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NO_LOGIN_HASH = "ci-fixture-login-disabled";

class FixtureError extends Error {}

function fixtureDatabaseUrl(): string {
  if (process.env.CI !== "true" || process.env.SMV_DB_TARGET !== "local" ||
      process.env.PUSH_DISPATCH_ENABLED !== "false" || process.env.DIRECT_URL) {
    throw new FixtureError("CI fixtures require the local CI environment, disabled push, and no DIRECT_URL.");
  }

  // Reject alternate routing parameters before opening a connection.
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const url = new URL(connectionString);
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" ||
      !["55447", "55443"].includes(url.port) || url.pathname !== "/pelada_dev" ||
      url.username !== "ci" || url.search || url.hash) {
    throw new FixtureError("CI fixtures require the disposable PostgreSQL service on 127.0.0.1 port 55447 or 55443.");
  }

  return connectionString;
}

async function main() {
  const connectionString = fixtureDatabaseUrl();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const now = Date.now();
  try {
    await prisma.$transaction(async (tx) => {
      // Migrated settings may exist. Groups, accounts and login activity must be empty.
      const [groups, users, loginThrottles] = await Promise.all([
        tx.group.count(),
        tx.user.count(),
        tx.loginThrottle.count(),
      ]);
      if (groups || users || loginThrottles) {
        throw new FixtureError("CI fixtures require an empty application database after the preceding checks.");
      }

      const group = await tx.group.create({
        data: {
          name: "SMV CI",
          slug: "smv-ci",
          timezone: "America/Fortaleza",
          settings: {
            create: {
              sessionWeekday: "THURSDAY",
              sessionStartMinute: 21 * 60,
              sessionEndMinute: 22 * 60 + 30,
              maxExtraMinutes: 30,
              registrationOpensDaysBefore: 3,
              registrationOpensMinute: 8 * 60,
              priorityDeadlineDaysBefore: 0,
              priorityDeadlineMinute: 14 * 60,
              priorityReminderDaysBefore: 0,
              priorityReminderMinute: 13 * 60,
              priorityReminderEnabled: true,
              sessionAutoCreateLeadDays: 7,
              maxPlayers: RATINGS.length,
              teamSize: 5,
              matchDurationSec: 7 * 60,
              drawOptionsCount: 2,
              drawMinOptionDifference: 3,
              dailyFeeCents: 1500,
              monthlyFieldCostCents: 90000,
              fieldPaymentDueDay: 10,
              monthlyFeeDueDay: 7,
              currency: "BRL",
            },
          },
          seasons: {
            create: {
              name: "CI season",
              startsOn: new Date(now - 366 * DAY_MS),
              endsOn: new Date(now + 366 * DAY_MS),
            },
          },
          members: {
            create: [
              {
                role: "ADMIN",
                status: "ACTIVE",
                modality: "MONTHLY",
                baseRating: 3,
                user: {
                  create: {
                    username: "ci-admin",
                    name: "CI Admin",
                    passwordHash: NO_LOGIN_HASH,
                    mustChangePassword: false,
                  },
                },
              },
              ...RATINGS.map((baseRating, index) => {
                const number = String(index + 1).padStart(2, "0");
                return {
                  role: "PLAYER" as const,
                  status: "ACTIVE" as const,
                  modality: index < MONTHLY_PLAYERS ? "MONTHLY" as const : "DAILY" as const,
                  baseRating,
                  user: {
                    create: {
                      username: `ci-player-${number}`,
                      name: `CI Player ${number}`,
                      passwordHash: NO_LOGIN_HASH,
                      mustChangePassword: false,
                    },
                  },
                };
              }),
            ],
          },
        },
        select: { id: true, seasons: { select: { id: true } } },
      });

      // These suites contend an existing committed row from independent connections.
      await tx.gameSession.create({
        data: {
          groupId: group.id,
          seasonId: group.seasons[0].id,
          status: "OPEN",
          type: "NORMAL",
          origin: "EXTRAORDINARY",
          scheduledFor: new Date(now + DAY_MS),
          startsAt: new Date(now + DAY_MS),
          endsAt: new Date(now + DAY_MS + 2 * HOUR_MS),
          registrationOpensAt: new Date(now - 2 * HOUR_MS),
          openedAt: new Date(now - 2 * HOUR_MS),
          priorityDeadlineAt: new Date(now + HOUR_MS),
          maxExtraMinutes: 30,
          maxPlayers: RATINGS.length,
          teamSize: 5,
          matchDurationSec: 7 * 60,
          drawOptionsCount: 2,
          drawMinOptionDifference: 3,
          dailyFeeCents: 1500,
          venueName: "CI lock fixture",
        },
      });
    }, { isolationLevel: "Serializable" });
    console.log("Created one CI group, season, lock-test session, active Admin, and 20 active players (12 mensalistas, 8 diaristas).");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof FixtureError ? error.message : "CI fixture initialization failed.");
  process.exitCode = 1;
});
