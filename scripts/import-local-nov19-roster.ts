/**
 * LOCAL ONLY — soft-replace pelada teste01–teste20 with the verified Nov19 roster.
 * Never touches production. Never imports password hashes or sessions from prod.
 * Does NOT delete teste* rows (FK-heavy); sets them INACTIVE instead.
 *
 *   npx tsx scripts/import-local-nov19-roster.ts
 *   npx tsx scripts/import-local-nov19-roster.ts --password teste1234
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient, type PreferredRole } from "../src/generated/prisma/client";
import {
  formatDatabaseIdentity,
  readDatabaseIdentity,
  requireLocalDatabaseUrl,
} from "../src/domain/db/database-safety";
import { hashPassword } from "../src/server/auth/password";
import { PASSWORD_MIN_LENGTH } from "../src/server/auth/validation";

const GROUP_SLUG = "pelada";
const FIXTURE = path.resolve("tmp/draw-sim/nov19-panela-roster.json");
const BIRTHDAY = ["guigazevedo", "eliasjunior", "bocudo", "csz", "heisenblack"] as const;
const SOURCE = "scripts/import-local-nov19-roster.ts";

type FixturePlayer = {
  username: string;
  displayName: string;
  modality: "MONTHLY" | "DAILY";
  overall: number;
  attack: number;
  defense: number;
  physical: number;
  preferredRole: PreferredRole;
};

type Fixture = {
  verification?: {
    exactly20?: boolean;
    ratingsComplete?: boolean;
    birthdayComplete?: boolean;
  };
  participants: FixturePlayer[];
};

class UsageError extends Error {}

function parseOptions() {
  const { values } = parseArgs({
    options: {
      password: { type: "string", default: "teste1234" },
      fixture: { type: "string", default: FIXTURE },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(
      "Uso: npx tsx scripts/import-local-nov19-roster.ts [--password teste1234] [--fixture path]",
    );
    process.exit(0);
  }
  if (values.password.length < PASSWORD_MIN_LENGTH) {
    throw new UsageError(`--password: pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`);
  }
  return { password: values.password, fixturePath: path.resolve(values.fixture) };
}

async function main() {
  const options = parseOptions();
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const identity = readDatabaseIdentity(connectionString);
  if (!identity || identity.database !== "pelada_dev") {
    throw new UsageError("Recusa: database não é pelada_dev.");
  }
  console.log(`Local: ${formatDatabaseIdentity(identity)}`);

  const fixture = JSON.parse(readFileSync(options.fixturePath, "utf8")) as Fixture;
  if (
    !fixture.verification?.exactly20 ||
    !fixture.verification?.ratingsComplete ||
    !fixture.verification?.birthdayComplete
  ) {
    throw new UsageError("Fixture sem verification completa — recusa import.");
  }
  if (fixture.participants.length !== 20) {
    throw new UsageError(`Fixture tem ${fixture.participants.length} participantes; esperado 20.`);
  }
  for (const u of BIRTHDAY) {
    if (!fixture.participants.some((p) => p.username === u)) {
      throw new UsageError(`Fixture sem aniversariante ${u}.`);
    }
  }
  for (const p of fixture.participants) {
    if (
      p.overall == null ||
      p.attack == null ||
      p.defense == null ||
      p.physical == null ||
      !p.preferredRole
    ) {
      throw new UsageError(`Ratings incompletos: ${p.username}`);
    }
  }

  const pool = new Pool({ connectionString, max: 5 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const passwordHash = await hashPassword(options.password);

  try {
    const group = await prisma.group.findUnique({
      where: { slug: GROUP_SLUG },
      select: { id: true, name: true, slug: true },
    });
    if (!group) throw new UsageError(`Grupo ${GROUP_SLUG} ausente.`);

    const otherGroups = await prisma.group.findMany({
      where: { slug: { not: GROUP_SLUG } },
      select: { slug: true },
    });
    console.log(
      `Preservando outros grupos: ${otherGroups.map((g) => g.slug).join(", ") || "(nenhum)"}`,
    );

    // Soft-deactivate teste01–teste20 in pelada only (keep history / FKs).
    const testeMembers = await prisma.groupMember.findMany({
      where: {
        groupId: group.id,
        user: { username: { startsWith: "teste" } },
      },
      select: {
        id: true,
        status: true,
        user: { select: { username: true } },
      },
    });
    const testeOnly = testeMembers.filter((m) => /^teste\d+$/i.test(m.user.username));
    let deactivated = 0;
    for (const m of testeOnly) {
      if (m.status === "INACTIVE") continue;
      await prisma.groupMember.update({
        where: { id: m.id },
        data: { status: "INACTIVE" },
      });
      await prisma.auditLog.create({
        data: {
          groupId: group.id,
          actorType: "SYSTEM",
          action: "MEMBER_STATUS_CHANGED",
          entityType: "GroupMember",
          entityId: m.id,
          before: { status: m.status },
          after: { status: "INACTIVE", username: m.user.username },
          metadata: { source: SOURCE, reason: "soft-replace by nov19 roster" },
        },
      });
      deactivated += 1;
    }
    console.log(`teste* desativados: ${deactivated}/${testeOnly.length}`);

    let createdUsers = 0;
    let updatedMembers = 0;
    let createdMembers = 0;
    const imported: string[] = [];

    for (const player of fixture.participants) {
      const existingUser = await prisma.user.findUnique({
        where: { username: player.username },
        select: { id: true, username: true },
      });

      let userId: string;
      if (existingUser) {
        userId = existingUser.id;
        // Local password only — never touch prod hashes (we overwrite local hash for test login).
        await prisma.user.update({
          where: { id: userId },
          data: {
            name: player.displayName.slice(0, 80),
            passwordHash,
            mustChangePassword: false,
            disabledAt: null,
          },
        });
      } else {
        const created = await prisma.user.create({
          data: {
            username: player.username,
            name: player.displayName.slice(0, 80),
            passwordHash,
            mustChangePassword: false,
          },
          select: { id: true },
        });
        userId = created.id;
        createdUsers += 1;
      }

      const existingMember = await prisma.groupMember.findFirst({
        where: { groupId: group.id, userId },
        select: { id: true, role: true, status: true },
      });

      const ratingData = {
        modality: player.modality,
        status: "ACTIVE" as const,
        baseRating: player.overall,
        attackRating: player.attack,
        defenseRating: player.defense,
        physicalRating: player.physical,
        preferredRole: player.preferredRole,
        nickname: player.displayName.slice(0, 40),
      };

      if (existingMember) {
        // Preserve ADMIN (calafa) — only refresh ratings/modality/status.
        await prisma.groupMember.update({
          where: { id: existingMember.id },
          data: {
            ...ratingData,
            role: existingMember.role === "ADMIN" ? "ADMIN" : "PLAYER",
          },
        });
        updatedMembers += 1;
      } else {
        await prisma.groupMember.create({
          data: {
            groupId: group.id,
            userId,
            role: "PLAYER",
            ...ratingData,
          },
        });
        createdMembers += 1;
      }
      imported.push(player.username);
    }

    await prisma.groupSettings.update({
      where: { groupId: group.id },
      data: {
        advancedDrawBalancingEnabled: true,
        maxPlayers: 20,
        teamSize: 5,
        drawOptionsCount: 2,
        drawMinOptionDifference: 3,
      },
    });

    // Prepare next future session for panela manual test (open list, capacity 20, clean slate).
    const now = new Date();
    const session = await prisma.gameSession.findFirst({
      where: {
        groupId: group.id,
        status: { notIn: ["CANCELLED", "FINISHED"] },
        endsAt: { gt: now },
      },
      orderBy: { startsAt: "asc" },
      select: {
        id: true,
        status: true,
        registrationOpensAt: true,
        birthdayDraft: { select: { id: true, status: true } },
        _count: { select: { draws: true, matches: true } },
      },
    });
    if (!session) throw new UsageError("Nenhuma sessão futura em pelada.");
    if (session._count.matches > 0) {
      throw new UsageError("Sessão futura já tem partidas — recusa alterar.");
    }
    if (session.birthdayDraft && session.birthdayDraft.status !== "CANCELLED") {
      throw new UsageError(
        `Sessão já tem birthday draft ${session.birthdayDraft.status} — recusa (não gerar/aprovar panela aqui).`,
      );
    }
    const activeDraw = await prisma.draw.findFirst({
      where: { gameSessionId: session.id, invalidatedAt: null },
      select: { id: true },
    });
    if (activeDraw) throw new UsageError("Sessão já tem sorteio ativo — recusa.");

    // GENERAL phase so --confirm-roster can seat all 20 (incl. DAILY birthday members).
    await prisma.gameSession.update({
      where: { id: session.id },
      data: {
        status: "OPEN",
        registrationOpensAt: new Date(now.getTime() - 120_000),
        openedAt: now,
        priorityDeadlineAt: new Date(now.getTime() - 60_000),
        priorityClosedAt: now,
        maxPlayers: 20,
        teamSize: 5,
        overflowMode: null,
        drawOptionsCount: 2,
        drawMinOptionDifference: 3,
      },
    });

    // Drop leftover registrations on this session (fresh confirm).
    const cleared = await prisma.sessionRegistration.deleteMany({
      where: { gameSessionId: session.id },
    });

    const verify = await prisma.groupMember.findMany({
      where: {
        groupId: group.id,
        status: "ACTIVE",
        user: { username: { in: imported } },
      },
      select: {
        baseRating: true,
        attackRating: true,
        defenseRating: true,
        physicalRating: true,
        preferredRole: true,
        modality: true,
        role: true,
        user: { select: { username: true } },
      },
    });
    const incomplete = verify.filter(
      (m) =>
        m.attackRating == null ||
        m.defenseRating == null ||
        m.physicalRating == null ||
        m.preferredRole == null,
    );
    const birthdayOk = BIRTHDAY.every((u) =>
      verify.some((m) => m.user.username === u && m.role !== undefined),
    );

    const credPath = path.resolve(
      `tmp/local-nov19-roster-credentials-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`,
    );
    mkdirSync(path.dirname(credPath), { recursive: true });
    writeFileSync(
      credPath,
      [
        "SMV LOCAL credentials — pelada_dev / group pelada (Nov19 roster import)",
        `Generated: ${new Date().toISOString()}`,
        "Do not commit. Local passwords only.",
        "",
        `Admin: calafa / ${options.password}`,
        `Guiga: guigazevedo / ${options.password}`,
        `All imported roster usernames share password: ${options.password}`,
        "",
        `Session prepared: ${session.id}`,
        `Fixture: ${options.fixturePath}`,
        "",
        "Usernames:",
        ...imported.map((u) => `  ${u}`),
        "",
      ].join("\n"),
      "utf8",
    );

    console.log(`Users created: ${createdUsers}`);
    console.log(`Members created/updated: ${createdMembers}/${updatedMembers}`);
    console.log(`Imported ACTIVE with complete ratings: ${verify.length - incomplete.length}/20`);
    console.log(`Incomplete ratings: ${incomplete.length}`);
    console.log(`Birthday five present: ${birthdayOk}`);
    console.log(`Session ${session.id}: OPEN, regs cleared=${cleared.count}, overflow=null`);
    console.log(`advancedDrawBalancingEnabled=true on pelada`);
    console.log(`Credentials file: ${credPath}`);
    if (verify.length !== 20 || incomplete.length > 0 || !birthdayOk) {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof UsageError) {
    console.error(`Erro: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});
