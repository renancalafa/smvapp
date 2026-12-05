// SOMENTE DESENVOLVIMENTO: fluxo DB da Panela de Aniversário v1 (rollback).
// Recusa bancos fora de localhost. Precisa de seed:test-players (20+ ativos) + ADMIN.
//
//   npm run check:birthday-panela-flow
// SMV_PANELA_DISPOSABLE_CONCURRENCY=1 also commits a race fixture on a disposable local database.
import "dotenv/config";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import { AsyncLocalStorage } from "node:async_hooks";
import nodeModule from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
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
const connectionStore = new AsyncLocalStorage<PrismaClient>();
(globalThis as { prisma?: unknown }).prisma = new Proxy(
  {},
  {
    get(_target, property) {
      const connection = connectionStore.getStore();
      if (connection) {
        const value = Reflect.get(connection, property);
        return typeof value === "function" ? value.bind(connection) : value;
      }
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

const memberSelect = {
  id: true,
  role: true,
  modality: true,
  status: true,
  baseRating: true,
  user: { select: { id: true, username: true, name: true } },
} satisfies Prisma.GroupMemberSelect;
type MemberRow = Prisma.GroupMemberGetPayload<{ select: typeof memberSelect }>;
type Group = { id: string; name: string; timezone: string };

function viewerOf(group: Group, member: MemberRow): Viewer {
  return {
    sessionId: "check-birthday-panela-flow",
    user: {
      id: member.user.id,
      username: member.user.username,
      name: member.user.name,
      mustChangePassword: false,
    },
    group,
    member: { id: member.id, role: member.role, modality: member.modality, status: member.status },
  };
}

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const testConcurrency = process.env.SMV_PANELA_DISPOSABLE_CONCURRENCY === "1";
  if (testConcurrency && (!new URL(connectionString).port || new URL(connectionString).port === "5432")) {
    throw new SetupError("The concurrency fixture requires a disposable database on a non-default local port.");
  }
  const birthday = await import("../src/server/modules/birthday/service");
  const draws = await import("../src/server/modules/draws/service");
  const { UserFacingError } = await import("../src/server/errors");

  async function expectRejected(name: string, run: () => Promise<unknown>, includes?: string) {
    try {
      await run();
      check(name, false, "comando aceito");
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      check(
        name,
        includes === undefined || error.message.includes(includes),
        error.message,
      );
    }
  }

  async function inRollback(prisma: PrismaClient, run: (tx: Tx) => Promise<void>) {
    try {
      await prisma.$transaction(
        (tx) =>
          txStore.run(tx, async () => {
            await run(tx);
            throw new Rollback();
          }),
        { maxWait: 10_000, timeout: 180_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const group = await prisma.group.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, timezone: true },
    });
    if (!group) throw new SetupError("Nenhum Group. Rode o bootstrap primeiro.");
    const admin = await prisma.groupMember.findFirst({
      where: { groupId: group.id, role: "ADMIN", status: "ACTIVE" },
      select: memberSelect,
    });
    if (!admin) throw new SetupError("Nenhum ADMIN ativo.");
    const players = await prisma.groupMember.findMany({
      where: { groupId: group.id, role: "PLAYER", status: "ACTIVE" },
      orderBy: { user: { username: "asc" } },
      select: memberSelect,
      take: 24,
    });
    if (players.length < 20) {
      throw new SetupError("São necessários 20 jogadores ativos (npm run seed:test-players).");
    }

    await inRollback(prisma, (tx) =>
      scenario(tx, group, admin, players, birthday, draws, expectRejected),
    );
    if (testConcurrency) await concurrencyScenario(prisma, connectionString, group, admin, players, birthday);
  } finally {
    await prisma.$disconnect();
  }

  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "ok" : "FAIL"}  ${r.name}${r.detail ? ` — ${r.detail}` : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

async function prepareScenario(tx: Tx, group: Group, admin: MemberRow, players: MemberRow[]) {
  const season = await tx.season.findFirst({ where: { groupId: group.id }, select: { id: true } });
  if (!season) throw new SetupError("Nenhuma Season.");

  const monthly = players.filter((p) => p.modality === "MONTHLY");
  const daily = players.filter((p) => p.modality === "DAILY");
  if (monthly.length < 6) {
    throw new SetupError("São necessários ≥6 mensalistas (aniversariantes só MONTHLY).");
  }
  // Session of 20: mix monthly + daily so teammates can include diaristas.
  const roster = [...monthly, ...daily].slice(0, 20);
  if (roster.length < 20) {
    throw new SetupError("São necessários 20 jogadores ativos.");
  }
  const [c1, c2, ...monthlyRest] = monthly;
  // Prefer including at least one DAILY among companions when available.
  const others = [
    ...monthlyRest.filter((p) => roster.some((r) => r.id === p.id)),
    ...daily.filter((p) => roster.some((r) => r.id === p.id)),
  ];
  const outsider = players.find((p) => !roster.some((r) => r.id === p.id)) ?? null;
  const adminViewer = viewerOf(group, admin);
  const c1Viewer = viewerOf(group, c1!);
  const c2Viewer = viewerOf(group, c2!);
  const otherViewer = viewerOf(group, others[0]!);

  const now = Date.now();
  const hour = 3_600_000;
  const session = await tx.gameSession.create({
    data: {
      groupId: group.id,
      seasonId: season.id,
      status: "OPEN",
      type: "NORMAL",
      origin: "EXTRAORDINARY",
      scheduledFor: new Date(now + 24 * hour),
      startsAt: new Date(now + 24 * hour),
      endsAt: new Date(now + 26 * hour),
      maxExtraMinutes: 10,
      registrationOpensAt: new Date(now - 2 * hour),
      openedAt: new Date(now - 2 * hour),
      priorityDeadlineAt: new Date(now - hour),
      maxPlayers: 20,
      teamSize: 5,
      matchDurationSec: 420,
      // Single option avoids flaky diversity search on real seed ratings; fixed-team
      // diversity (2 options, d≥3) is covered by check:birthday-panela.
      drawOptionsCount: 1,
      drawMinOptionDifference: 3,
      dailyFeeCents: 1000,
      venueName: "Panela v1 regressão (rollback)",
      overflowMode: "FIXED_TEAMS",
    },
    select: { id: true },
  });

  for (const member of roster) {
    await tx.sessionRegistration.create({
      data: {
        gameSessionId: session.id,
        memberId: member.id,
        status: "PARTICIPANT",
        priorityTier: member.modality === "MONTHLY" ? "MONTHLY_PRIORITY" : "GENERAL",
        modalitySnapshot: member.modality,
        source: "SELF",
        queuedAt: new Date(now - hour),
        queueSortAt: new Date(now - hour),
        respondedAt: new Date(now - hour),
        attendance: "PRESENT",
      },
    });
  }

  return { session, c1, c2, roster, daily, others, outsider, adminViewer, c1Viewer, c2Viewer, otherViewer };
}

async function scenario(
  tx: Tx,
  group: Group,
  admin: MemberRow,
  players: MemberRow[],
  birthday: typeof import("../src/server/modules/birthday/service"),
  draws: typeof import("../src/server/modules/draws/service"),
  expectRejected: (name: string, run: () => Promise<unknown>, includes?: string) => Promise<void>,
) {
  const { session, c1, c2, roster, daily, others, outsider, adminViewer, c1Viewer, c2Viewer, otherViewer } =
    await prepareScenario(tx, group, admin, players);

  // --- eligibility: DAILY cannot be celebrant; DAILY can be teammate ---
  if (daily[0] && roster.some((r) => r.id === daily[0]!.id)) {
    await expectRejected(
      "diarista não pode ser aniversariante",
      () => birthday.createOrResetBirthdayDraft(adminViewer, session.id, [daily[0]!.id]),
      "mensalista",
    );
  }

  // --- 1 celebrante + 4 picks ---
  await birthday.createOrResetBirthdayDraft(adminViewer, session.id, [c1!.id]);
  const draft1 = await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id } });
  check("cria draft BUILDING", draft1.status === "BUILDING" && draft1.version === 1);

  await expectRejected(
    "pick com janela fechada",
    () => birthday.setBirthdayPicks(c1Viewer, session.id, others.slice(0, 4).map((p) => p.id), 1),
    "janela",
  );
  await expectRejected(
    "não-celebrante não abre acesso útil",
    () => birthday.setBirthdayPicks(otherViewer, session.id, others.slice(0, 4).map((p) => p.id), 1),
    "janela",
  );

  await birthday.openBirthdaySelectionWindow(adminViewer, session.id);
  const openPanelaNav = await birthday.getCelebrantPanelaNav(group.id, c1Viewer.member.id);
  check("Panela navigation links to the open selection",
    openPanelaNav?.href === `/panela/${session.id}` && openPanelaNav.attention);
  await expectRejected(
    "não-celebrante não edita com janela aberta",
    () => birthday.setBirthdayPicks(otherViewer, session.id, others.slice(0, 4).map((p) => p.id), 1),
    "aniversariantes",
  );

  // Autosave: progressive partial picks (0 → 1 → full) with version bumps.
  const autosaveEmpty = await birthday.setBirthdayPicks(c1Viewer, session.id, [], 1);
  check("autosave aceita seleção vazia", autosaveEmpty.unchanged === true && autosaveEmpty.version === 1);
  const autosavePartial = await birthday.setBirthdayPicks(
    c1Viewer,
    session.id,
    [others[0]!.id],
    autosaveEmpty.version,
  );
  check(
    "autosave parcial bumpa versão",
    autosavePartial.unchanged === false && autosavePartial.version === autosaveEmpty.version + 1,
  );
  await expectRejected(
    "confirmação bloqueada com picks incompletos",
    () => birthday.confirmBirthdayDraft(c1Viewer, session.id, autosavePartial.version),
    "companheiro",
  );
  await expectRejected(
    "autosave com versão stale",
    () => birthday.setBirthdayPicks(c1Viewer, session.id, [others[1]!.id], autosaveEmpty.version),
    "mudou",
  );

  const choose = (pickMemberIds: string[], expectedVersion: number, celebrantMemberId = c1Viewer.member.id) =>
    birthday.chooseBirthdayPicksOnBehalf(adminViewer, session.id, {
      celebrantMemberId, pickMemberIds, expectedVersion, reason: "Pedido do aniversariante",
    });
  await expectRejected("player cannot choose on behalf", () =>
    birthday.chooseBirthdayPicksOnBehalf(otherViewer, session.id, {
      celebrantMemberId: c1Viewer.member.id, pickMemberIds: [], expectedVersion: autosavePartial.version,
    }), "administradores");
  await expectRejected("admin cannot act for an unlisted celebrant",
    () => choose([], autosavePartial.version, c2Viewer.member.id), "eleg");
  const invalidPicks = [c1Viewer.member.id];
  await expectRejected("admin shares the celebrant pick validation",
    () => choose(invalidPicks, autosavePartial.version), "companheiro");
  await expectRejected("celebrant rejects the same invalid selection",
    () => birthday.setBirthdayPicks(c1Viewer, session.id, invalidPicks, autosavePartial.version), "companheiro");
  await expectRejected("admin rejects duplicate teammates",
    () => choose([others[0]!.id, others[0]!.id], autosavePartial.version), "duplicados");
  await expectRejected("admin rejects too many teammates",
    () => choose(others.slice(0, 5).map((player) => player.id), autosavePartial.version), "companheiro");
  const correction = [others[1]!.id];
  const chosen = await choose(correction, autosavePartial.version);
  const drawCount = await tx.draw.count({ where: { gameSessionId: session.id } });
  const teamCount = await tx.sessionTeam.count({ where: { gameSessionId: session.id } });
  const corrected = await tx.birthdayDraft.findUniqueOrThrow({
    where: { gameSessionId: session.id }, include: { picks: true, approvals: true },
  });
  check("admin corrects an incomplete selection without approving",
    corrected.status === "BUILDING" && corrected.version === autosavePartial.version + 1 &&
    corrected.picks.length === 1 && corrected.picks[0].memberId === correction[0] &&
    corrected.picks[0].pickedByMemberId === c1Viewer.member.id && corrected.approvals.length === 0);
  check("selection creates neither draws nor official teams", drawCount === 0 && teamCount === 0);
  const audit = await tx.auditLog.findFirstOrThrow({
    where: { gameSessionId: session.id, action: "BIRTHDAY_PICKS_CHOSEN_ON_BEHALF" },
  });
  const payload = audit.after as { pickMemberIds: string[]; celebrantMemberId: string };
  check("proxy audit identifies admin, beneficiary, session, picks, timestamp and reason",
    audit.actorUserId === adminViewer.user.id && audit.entityId === corrected.id &&
    payload.celebrantMemberId === c1Viewer.member.id && payload.pickMemberIds[0] === correction[0] &&
    audit.reason === "Pedido do aniversariante" && audit.createdAt instanceof Date);
  await expectRejected("admin proxy rejects a stale version",
    () => choose(correction, autosavePartial.version), "mudou");
  await birthday.closeBirthdaySelectionWindow(adminViewer, session.id);
  await expectRejected("admin proxy rejects a closed window", () => choose([], chosen.version), "janela");
  await birthday.openBirthdaySelectionWindow(adminViewer, session.id);

  // Ensure at least one DAILY teammate when available (Guiga→Ciron case).
  const picks1Members = (() => {
    const base = others.slice(0, 4);
    if (daily[0] && roster.some((r) => r.id === daily[0]!.id) && !base.some((p) => p.id === daily[0]!.id)) {
      return [daily[0]!, ...others.filter((p) => p.id !== daily[0]!.id).slice(0, 3)];
    }
    return base;
  })();
  const picks1 = picks1Members.map((p) => p.id);
  check(
    "seleção inclui diarista quando disponível",
    !daily[0] || !roster.some((r) => r.id === daily[0]!.id) || picks1.includes(daily[0]!.id),
  );
  const set1 = await birthday.setBirthdayPicks(c1Viewer, session.id, picks1, chosen.version);
  check("1 celebrante salva 4 picks", set1.version === chosen.version + 1 && set1.unchanged === false);

  await expectRejected(
    "confirmação com versão stale",
    () => birthday.confirmBirthdayDraft(c1Viewer, session.id, set1.version - 1),
    "Versão",
  );

  const conf1 = await birthday.confirmBirthdayDraft(c1Viewer, session.id, set1.version);
  check("1 celebrante submete ao confirmar", conf1.submitted === true);
  const submitted1 = await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id } });
  check("status SUBMITTED após 1 confirmação", submitted1.status === "SUBMITTED");

  await birthday.approveBirthdayDraft(adminViewer, session.id, "ok alvo");
  const finalized1 = await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id } });
  check("admin aprova → FINALIZED", finalized1.status === "FINALIZED");

  await expectRejected("admin proxy rejects finalized Panela", () => choose([], finalized1.version));

  // Emenda para fluxo de 2 celebrantes: rejeitar e recriar
  await birthday.rejectBirthdayDraft(adminViewer, session.id, "trocar para dois aniversariantes");
  await birthday.cancelBirthdayDraft(adminViewer, session.id, "reinício do cenário 2 celebrantes");
  await expectRejected("admin proxy rejects a cancelled draft", () => choose([], finalized1.version));
  await birthday.createOrResetBirthdayDraft(adminViewer, session.id, [c1!.id, c2!.id]);
  await birthday.openBirthdaySelectionWindow(adminViewer, session.id);

  const picks2 = others.slice(0, 3).map((p) => p.id);
  const vAfterCreate = (
    await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id }, select: { version: true } })
  ).version;
  const set2 = await birthday.setBirthdayPicks(c1Viewer, session.id, picks2, vAfterCreate);
  check("2 celebrantes: 3 picks", set2.unchanged === false);

  const versionAfterPicks = set2.version;
  await birthday.confirmBirthdayDraft(c1Viewer, session.id, versionAfterPicks);
  const mid = await tx.birthdayDraft.findUniqueOrThrow({
    where: { gameSessionId: session.id },
    include: { approvals: true },
  });
  check(
    "um celebrante sozinho não finaliza",
    mid.status === "BUILDING" || mid.status === "REJECTED",
  );
  check(
    "só 1 confirmação na versão",
    mid.approvals.filter((a) => a.version === mid.version).length === 1,
  );

  // Mudança invalida confirmações
  const picks2b = others.slice(1, 4).map((p) => p.id);
  const set2b = await birthday.setBirthdayPicks(c2Viewer, session.id, picks2b, mid.version);
  const afterChange = await tx.birthdayDraft.findUniqueOrThrow({
    where: { gameSessionId: session.id },
    include: { approvals: true },
  });
  check(
    "mudança de picks limpa confirmações",
    afterChange.approvals.filter((a) => a.version === afterChange.version).length === 0 &&
      set2b.version === mid.version + 1,
  );

  await expectRejected(
    "confirmação stale após edição concorrente",
    () => birthday.confirmBirthdayDraft(c1Viewer, session.id, mid.version),
    "Versão",
  );

  await birthday.confirmBirthdayDraft(c1Viewer, session.id, set2b.version);
  await birthday.confirmBirthdayDraft(c2Viewer, session.id, set2b.version);
  const submitted2 = await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id } });
  check("ambos confirmam → SUBMITTED", submitted2.status === "SUBMITTED");

  await expectRejected(
    "sorteio bloqueado enquanto SUBMITTED",
    () => draws.generateDraw(adminViewer, session.id),
    "aprovação",
  );

  await birthday.rejectBirthdayDraft(adminViewer, session.id, "ajuste fino");
  const rejected = await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id } });
  check("reject → REJECTED + janela fechada", rejected.status === "REJECTED" && !rejected.selectionWindowOpen);

  await birthday.openBirthdaySelectionWindow(adminViewer, session.id);
  const vRej = rejected.version;
  // picks intactos; só reconfirmar
  await birthday.confirmBirthdayDraft(c1Viewer, session.id, vRej);
  await birthday.confirmBirthdayDraft(c2Viewer, session.id, vRej);
  await birthday.approveBirthdayDraft(adminViewer, session.id);

  const approved = await tx.birthdayDraft.findUniqueOrThrow({
    where: { gameSessionId: session.id },
    include: { celebrants: true, picks: true },
  });
  check("aprovada de novo", approved.status === "FINALIZED");
  const panelaIds = new Set([
    ...approved.celebrants.map((c) => c.memberId),
    ...approved.picks.map((p) => p.memberId),
  ]);
  check("panela com 5 jogadores", panelaIds.size === 5);

  // Attendance change: marcar um pick como ABSENT → draw deve falhar
  const victimPick = approved.picks[0]!.memberId;
  await tx.sessionRegistration.update({
    where: {
      gameSessionId_memberId: { gameSessionId: session.id, memberId: victimPick },
    },
    data: { attendance: "ABSENT" },
  });
  await expectRejected(
    "sorteio bloqueia panela com ausente",
    () => draws.generateDraw(adminViewer, session.id),
    "inválida",
  );
  await tx.sessionRegistration.update({
    where: {
      gameSessionId_memberId: { gameSessionId: session.id, memberId: victimPick },
    },
    data: { attendance: "PRESENT" },
  });

  const draw1 = await draws.generateDraw(adminViewer, session.id);
  check("sorteio com panela gerado", draw1.status === "VOTING" || draw1.status === "DECIDED");

  const drawRow = await tx.draw.findFirstOrThrow({
    where: { gameSessionId: session.id, invalidatedAt: null },
    include: {
      options: {
        include: {
          teams: { include: { players: true }, orderBy: { position: "asc" } },
        },
      },
    },
  });
  check("draw referencia birthdayDraft", drawRow.birthdayDraftId === approved.id);
  check("draw version bate", drawRow.birthdayDraftVersion === approved.version);

  for (const option of drawRow.options) {
    const birthdayTeam = option.teams.find((t) => t.kind === "BIRTHDAY");
    check(`opção ${option.label}: tem time BIRTHDAY`, Boolean(birthdayTeam));
    const ids = new Set(birthdayTeam?.players.map((p) => p.memberId) ?? []);
    check(
      `opção ${option.label}: mesma panela`,
      ids.size === panelaIds.size && [...panelaIds].every((id) => ids.has(id)),
    );
  }

  // Invalidar e regenerar preserva panela aprovada
  await draws.invalidateDraw(adminViewer, session.id, {
    drawId: drawRow.id,
    reason: "refazer com mesma panela",
    regenerate: false,
  });
  const stillApproved = await tx.birthdayDraft.findUniqueOrThrow({ where: { gameSessionId: session.id } });
  check("invalidar draw não cancela panela", stillApproved.status === "FINALIZED");

  const draw2 = await draws.generateDraw(adminViewer, session.id);
  check("regeneração ok", draw2.status === "VOTING" || draw2.status === "DECIDED");
  const drawRow2 = await tx.draw.findFirstOrThrow({
    where: { gameSessionId: session.id, invalidatedAt: null },
    include: {
      options: {
        include: { teams: { include: { players: true }, orderBy: { position: "asc" } } },
      },
    },
  });
  for (const option of drawRow2.options) {
    const birthdayTeam = option.teams.find((t) => t.kind === "BIRTHDAY");
    const ids = new Set(birthdayTeam?.players.map((p) => p.memberId) ?? []);
    check(
      `regen ${option.label}: panela preservada`,
      ids.size === panelaIds.size && [...panelaIds].every((id) => ids.has(id)),
    );
  }

  // Emenda com sorteio ativo bloqueada
  await expectRejected(
    "emenda bloqueada com sorteio ativo",
    () => birthday.rejectBirthdayDraft(adminViewer, session.id, "tentativa"),
    "Invalide",
  );

  const celebrantId = c1Viewer.member.id;
  check("Finalized Panela is absent from navigation before the session ends",
    (await birthday.getCelebrantPanelaNav(group.id, celebrantId))?.sessionId !== session.id);
  await tx.gameSession.update({ where: { id: session.id }, data: { status: "FINISHED", finishedAt: new Date() } });
  await expectRejected("admin proxy rejects finished sessions", () => choose([], approved.version), "encerrada");
  check("finished session removes Panela navigation",
    (await birthday.getCelebrantPanelaNav(group.id, celebrantId)) === null);
  const archived = await birthday.getBirthdayDraftView(group.id, session.id, celebrantId);
  check("finished Panela retains its approved lineup for direct historical reads",
    archived?.id === approved.id && archived.status === "FINALIZED" &&
    archived.celebrants.length + archived.picks.length === panelaIds.size &&
    [...archived.celebrants, ...archived.picks].every((member) => panelaIds.has(member.memberId)));
  await tx.gameSession.update({
    where: { id: session.id },
    data: { status: "CANCELLED", finishedAt: null, cancelledAt: new Date(), cancelReason: "Test fixture" },
  });
  await expectRejected("admin proxy rejects cancelled sessions", () => choose([], approved.version), "cancelada");

  check("cancelled session removes Panela navigation",
    (await birthday.getCelebrantPanelaNav(group.id, celebrantId)) === null);

  void outsider;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

async function concurrencyScenario(
  control: PrismaClient,
  connectionString: string,
  group: Group,
  admin: MemberRow,
  players: MemberRow[],
  birthday: typeof import("../src/server/modules/birthday/service"),
) {
  const { session, adminViewer, c1Viewer, others } = await control.$transaction(
    (tx) => prepareScenario(tx, group, admin, players),
  );
  const prefix = "panela-race-" + session.id.slice(-12);
  const clients = ["admin", "celebrant"].map((role) => {
    const url = new URL(connectionString);
    url.searchParams.set("application_name", prefix + "-" + role);
    return new PrismaClient({ adapter: new PrismaPg({ connectionString: url.href }) });
  });
  const [adminDb, celebrantDb] = clients;
  const runAdmin = <T>(work: () => Promise<T>) => connectionStore.run(adminDb, work);
  try {
    await runAdmin(() => birthday.createOrResetBirthdayDraft(adminViewer, session.id, [c1Viewer.member.id]));
    await runAdmin(() => birthday.openBirthdaySelectionWindow(adminViewer, session.id));
    const inputs = [others[0]!.id, others[1]!.id];
    type Save = Awaited<ReturnType<typeof birthday.setBirthdayPicks>>;
    let requests: Promise<PromiseSettledResult<Save>[]> | undefined;
    try {
      await control.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "GameSession" WHERE id = ${session.id}::uuid FOR UPDATE`;
        requests = Promise.allSettled([
          runAdmin(() => birthday.chooseBirthdayPicksOnBehalf(adminViewer, session.id, {
            celebrantMemberId: c1Viewer.member.id, pickMemberIds: [inputs[0]], expectedVersion: 1,
          })),
          connectionStore.run(celebrantDb, () => birthday.setBirthdayPicks(c1Viewer, session.id, [inputs[1]], 1)),
        ]);
        for (let attempt = 0; attempt < 40; attempt++) {
          const [locks] = await control.$queryRaw<{ count: number }[]>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE application_name LIKE ${prefix + "%"} AND cardinality(pg_blocking_pids(pid)) > 0
          `;
          if (locks.count === 2) return;
          await delay(25);
        }
        throw new Error("Both Panela database connections must wait on the session lock.");
      });
    } finally {
      await requests;
    }
    if (!requests) throw new Error("Concurrent saves did not start.");
    const outcomes = await requests;
    const winner = outcomes.findIndex((outcome) => outcome.status === "fulfilled");
    const rejected = outcomes[1 - winner];
    const draft = await control.birthdayDraft.findUniqueOrThrow({
      where: { gameSessionId: session.id }, include: { picks: true, approvals: true },
    });
    check("concurrent admin and celebrant saves commit exactly once",
      winner >= 0 && rejected?.status === "rejected" && rejected.reason instanceof Error &&
      rejected.reason.message.includes("mudou") && draft.version === 2 && draft.picks.length === 1 &&
      draft.picks[0].memberId === inputs[winner] && draft.approvals.length === 0);
  } finally {
    await Promise.all(clients.map((client) => client.$disconnect()));
  }
}
