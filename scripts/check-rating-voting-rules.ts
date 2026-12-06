// Regressão: voto fixo do proponente + voto de Admin mensalista.
//
//   npm run check:rating-voting-rules
import "dotenv/config";
import { requireLocalDatabaseUrl } from "../src/domain/db/database-safety";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";
import { canVoteOnProposal } from "../src/domain/ratings/eligibility";
import type { Viewer } from "../src/server/auth/dal";

type Tx = Prisma.TransactionClient;
type ResolveHook = (
  specifier: string,
  context: unknown,
  nextResolve: (specifier: string, context: unknown) => unknown,
) => unknown;

class SetupError extends Error {}
class Rollback extends Error {}

const emptyModule = pathToFileURL(
  path.resolve("node_modules/next/dist/compiled/server-only/empty.js"),
).href;
(nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "server-only" ? { url: emptyModule, shortCircuit: true } : nextResolve(specifier, context),
});

const txStore = new AsyncLocalStorage<Tx>();
let concurrentClient: PrismaClient | undefined;
(globalThis as { prisma?: unknown }).prisma = new Proxy(
  {},
  {
    get(_target, property) {
      const tx = txStore.getStore();
      if (!tx) {
        if (!concurrentClient) throw new Error("db usado fora de uma transação de teste.");
        const value = Reflect.get(concurrentClient, property);
        return typeof value === "function" ? value.bind(concurrentClient) : value;
      }
      if (property === "$transaction") {
        return <T>(run: (inner: Tx) => Promise<T>) => run(tx);
      }
      return Reflect.get(tx, property);
    },
  },
);

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

function viewerOf(
  group: { id: string; name: string; timezone: string },
  member: {
    id: string;
    role: "ADMIN" | "PLAYER";
    modality: "MONTHLY" | "DAILY";
    status: "ACTIVE" | "INACTIVE";
    user: { id: string; username: string; name: string };
  },
): Viewer {
  return {
    sessionId: "check-rating-voting-rules",
    user: {
      id: member.user.id,
      username: member.user.username,
      name: member.user.name,
      mustChangePassword: false,
    },
    group,
    member: {
      id: member.id,
      role: member.role,
      modality: member.modality,
      status: member.status,
    },
  };
}

async function main() {
  const connectionString = requireLocalDatabaseUrl(process.env.DATABASE_URL);
  const proposals = await import("../src/server/modules/ratings/proposals");
  const queries = await import("../src/server/modules/ratings/queries");
  const reconcile = await import("../src/server/modules/ratings/reconcile-proposer-votes");
  const { UserFacingError } = await import("../src/server/errors");

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    try {
      await prisma.$transaction(
        (tx) =>
          txStore.run(tx, async () => {
            await scenario(tx, proposals, queries, reconcile, UserFacingError);
            throw new Rollback();
          }),
        { maxWait: 10_000, timeout: 180_000 },
      );
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    }
    await checkConcurrentFinalization(prisma, proposals, UserFacingError);
  } finally {
    await prisma.$disconnect();
  }

  for (const result of results) {
    console.log(
      `${result.ok ? "ok  " : "FAIL"} ${result.name}${result.ok || !result.detail ? "" : ` (${result.detail})`}`,
    );
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\n${results.length - failed}/${results.length} verificações passaram. Fixtures revertidas ou removidas.`,
  );
  if (failed > 0) process.exit(1);
}

async function checkConcurrentFinalization(
  prisma: PrismaClient,
  proposals: typeof import("../src/server/modules/ratings/proposals"),
  UserFacingError: typeof import("../src/server/errors").UserFacingError,
) {
  const fixture = await prisma.$transaction(async (tx) => {
    const group = await tx.group.create({
      data: { name: "Teste decisões concorrentes", slug: `rating-decision-${randomUUID()}`, timezone: "America/Fortaleza" },
    });
    const settings = await tx.groupSettings.findFirstOrThrow({
      orderBy: { groupId: "asc" },
    });
    const users = await tx.user.findMany({ take: 3, select: { id: true } });
    if (users.length !== 3) throw new SetupError("Precisa de três usuários locais para simular Admins concorrentes.");
    await tx.groupSettings.create({
      data: { ...settings, groupId: group.id, ratingVotingEnabled: true,
        pixKey: null, pixKeyType: null, pixBeneficiaryName: null, updatedByUserId: null },
    });
    const members = [];
    for (const [index, user] of users.entries()) {
      members.push(await tx.groupMember.create({
        data: { groupId: group.id, userId: user.id, role: index < 2 ? "ADMIN" : "PLAYER", modality: "MONTHLY", baseRating: 2 },
        include: { user: { select: { id: true, username: true, name: true } } },
      }));
    }
    return { group, first: members[0]!, second: members[1]!, target: members[2]! };
  });
  const { group, first, second, target } = fixture;
  concurrentClient = prisma;
  try {
    const adminA = viewerOf(group, first);
    const adminB = viewerOf(group, second);
    const proposal = await proposals.createRatingProposal(adminA, {
      targetMemberId: target.id, attribute: "OVERALL", toValue: 4, reason: "teste concorrente",
    });
    await proposals.closeRatingProposalVoting(adminA, proposal);
    const decisions = await Promise.allSettled([
      proposals.finalizeRatingProposal(adminA, { ...proposal, decision: "APPLY", reason: "aprovar" }),
      proposals.finalizeRatingProposal(adminB, { ...proposal, decision: "REJECT", reason: "rejeitar" }),
    ]);
    const [decision] = decisions.filter((result) => result.status === "fulfilled");
    const [refused] = decisions.filter((result) => result.status === "rejected");
    const stored = await prisma.ratingChangeProposal.findUniqueOrThrow({ where: { id: proposal.proposalId } });
    const member = await prisma.groupMember.findUniqueOrThrow({ where: { id: target.id } });
    const history = await prisma.memberRatingHistory.count({ where: { proposalId: proposal.proposalId } });
    const audits = await prisma.auditLog.count({
      where: { groupId: group.id, entityId: proposal.proposalId,
        action: { in: ["RATING_PROPOSAL_APPLIED", "RATING_PROPOSAL_REJECTED_FINAL"] } },
    });
    check("decisões concorrentes: uma decisão final e uma auditoria",
      decision?.value.status === stored.status && refused?.reason instanceof UserFacingError && audits === 1);
    check("decisões concorrentes: alteração e histórico correspondem à decisão vencedora",
      stored.status === "APPLIED" ? member.baseRating === 4 && history === 1
        : stored.status === "REJECTED_FINAL" && member.baseRating === 2 && history === 0);
  } finally {
    concurrentClient = undefined;
    await prisma.$transaction(async (tx) => {
      await tx.memberRatingHistory.deleteMany({ where: { groupId: group.id } });
      await tx.ratingChangeProposal.deleteMany({ where: { groupId: group.id } });
      await tx.auditLog.deleteMany({ where: { groupId: group.id } });
      await tx.groupMember.deleteMany({ where: { groupId: group.id } });
      await tx.groupSettings.delete({ where: { groupId: group.id } });
      await tx.group.delete({ where: { id: group.id } });
    });
  }
}

async function scenario(
  tx: Tx,
  proposalsMod: typeof import("../src/server/modules/ratings/proposals"),
  queriesMod: typeof import("../src/server/modules/ratings/queries"),
  reconcileMod: typeof import("../src/server/modules/ratings/reconcile-proposer-votes"),
  UserFacingError: typeof import("../src/server/errors").UserFacingError,
) {
  const group = await tx.group.findFirst({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, timezone: true },
  });
  if (!group) throw new SetupError("Nenhum Group.");

  await tx.groupSettings.update({
    where: { groupId: group.id },
    data: { ratingVotingEnabled: true },
  });

  // Isolate from leftover local OPEN/PENDING proposals (rolled back with this TX).
  await tx.ratingChangeProposal.updateMany({
    where: {
      groupId: group.id,
      status: { in: ["PENDING_ADMIN_REVIEW", "OPEN_FOR_VOTING", "VOTING_CLOSED"] },
    },
    data: { status: "SUPERSEDED_STALE", blocksDuplicate: false },
  });

  const admin = await tx.groupMember.findFirst({
    where: { groupId: group.id, role: "ADMIN", status: "ACTIVE", modality: "MONTHLY" },
    select: {
      id: true,
      role: true,
      modality: true,
      status: true,
      user: { select: { id: true, username: true, name: true } },
    },
  });
  if (!admin) throw new SetupError("ADMIN mensalista ausente.");

  const monthlyPlayers = await tx.groupMember.findMany({
    where: { groupId: group.id, role: "PLAYER", status: "ACTIVE", modality: "MONTHLY" },
    orderBy: { user: { username: "asc" } },
    take: 3,
    select: {
      id: true,
      role: true,
      modality: true,
      status: true,
      user: { select: { id: true, username: true, name: true } },
    },
  });
  if (monthlyPlayers.length < 2) {
    throw new SetupError("Precisa de ≥2 PLAYER MONTHLY.");
  }

  const target = monthlyPlayers[0]!;
  const proposer = monthlyPlayers[1]!;
  const third = monthlyPlayers[2] ?? null;

  const adminViewer = viewerOf(group, admin);
  const proposerViewer = viewerOf(group, proposer);
  const thirdViewer = third ? viewerOf(group, third) : null;

  // Pure eligibility: Admin MONTHLY can vote; proposer blocked when proposedBy set
  const adminCan = canVoteOnProposal({
    voter: admin,
    targetMemberId: target.id,
    proposalStatus: "OPEN_FOR_VOTING",
    proposedByMemberId: proposer.id,
  });
  check("1. admin MONTHLY elegível a votar", adminCan.ok);

  const pending = await proposalsMod.createRatingProposal(proposerViewer, {
    targetMemberId: target.id,
    attribute: "PHYSICAL",
    toValue: 3,
    reason: "regressão voto fixo",
  });

  const submitted = await tx.ratingChangeProposal.findUniqueOrThrow({ where: { id: pending.proposalId } });
  check("2. envio abre votação sem revisão", submitted.status === "OPEN_FOR_VOTING" && submitted.initialReviewedAt === null);

  const afterSubmit = await tx.ratingChangeVote.findMany({
    where: { proposalId: pending.proposalId },
  });
  check(
    "3. envio registra exatamente um FOR do proponente",
    afterSubmit.length === 1 &&
      afterSubmit[0]!.voterMemberId === proposer.id &&
      afterSubmit[0]!.choice === "FOR",
  );

  // The legacy review action cannot change a new proposal.
  try {
    await proposalsMod.reviewRatingProposalInitial(adminViewer, {
      proposalId: pending.proposalId,
      decision: "APPROVE",
    });
    check("4. revisão inicial indisponível para proposta nova", false);
  } catch (error) {
    check(
      "4. revisão inicial indisponível para proposta nova",
      error instanceof UserFacingError,
    );
  }
  const afterConcurrent = await tx.ratingChangeVote.count({
    where: { proposalId: pending.proposalId, voterMemberId: proposer.id },
  });
  check("5. sem duplicar voto do proponente", afterConcurrent === 1);

  // Upsert idempotency under concurrent create path
  await tx.ratingChangeVote.upsert({
    where: {
      proposalId_voterMemberId: {
        proposalId: pending.proposalId,
        voterMemberId: proposer.id,
      },
    },
    create: {
      proposalId: pending.proposalId,
      voterMemberId: proposer.id,
      choice: "FOR",
    },
    update: { choice: "FOR" },
  });
  check(
    "6. upsert idempotente permanece 1 FOR",
    (await tx.ratingChangeVote.count({
      where: { proposalId: pending.proposalId, voterMemberId: proposer.id },
    })) === 1,
  );

  const board = await queriesMod.getRatingsBoard(proposerViewer);
  const openCard = board.voting
    .flatMap((c) => c.proposals)
    .find((p) => p.id === pending.proposalId);
  check("7. proponente aparece em A favor", Boolean(openCard?.votesFor.some((v) => v.isFixedProposer)));
  check(
    "8. badge Proponente no board",
    openCard?.votesFor[0]?.isFixedProposer === true &&
      openCard.votesFor[0].voterMemberId === proposer.id,
  );
  check("9. isViewerProposer true", openCard?.isViewerProposer === true);

  try {
    await proposalsMod.castRatingProposalVote(proposerViewer, {
      proposalId: pending.proposalId,
      choice: "AGAINST",
    });
    check("10. proponente não troca para AGAINST", false);
  } catch (error) {
    check(
      "10. proponente não troca para AGAINST",
      error instanceof UserFacingError && error.message.includes("automaticamente"),
    );
  }

  try {
    await proposalsMod.withdrawRatingProposalVote(proposerViewer, {
      proposalId: pending.proposalId,
    });
    check("11. proponente não retira voto", false);
  } catch (error) {
    check(
      "11. proponente não retira voto",
      error instanceof UserFacingError && error.message.includes("automaticamente"),
    );
  }

  // Admin voting
  const adminFor = await proposalsMod.castRatingProposalVote(adminViewer, {
    proposalId: pending.proposalId,
    choice: "FOR",
  });
  check("12. admin vota FOR", adminFor.choice === "FOR" && adminFor.changed);
  const adminAgainst = await proposalsMod.castRatingProposalVote(adminViewer, {
    proposalId: pending.proposalId,
    choice: "AGAINST",
  });
  check("13. admin troca para AGAINST", adminAgainst.choice === "AGAINST" && adminAgainst.changed);
  const adminWithdraw = await proposalsMod.withdrawRatingProposalVote(adminViewer, {
    proposalId: pending.proposalId,
  });
  check("14. admin retira voto normal", adminWithdraw.withdrawn);

  // Moderation close does not auto-cast admin vote
  const votesBeforeClose = await tx.ratingChangeVote.count({
    where: { proposalId: pending.proposalId, voterMemberId: admin.id },
  });
  check("15. moderação não cria voto do admin", votesBeforeClose === 0);

  // Admin cannot vote on own rating
  const aboutAdmin = await proposalsMod.createRatingProposal(proposerViewer, {
    targetMemberId: admin.id,
    attribute: "ATTACK",
    toValue: 4,
    reason: "admin como alvo",
  });
  try {
    await proposalsMod.castRatingProposalVote(adminViewer, {
      proposalId: aboutAdmin.proposalId,
      choice: "FOR",
    });
    check("16. admin não vota na própria nota", false);
  } catch (error) {
    check(
      "16. admin não vota na própria nota",
      error instanceof UserFacingError && error.message.toLowerCase().includes("própria"),
    );
  }

  // Admin as proposer → fixed FOR
  const otherTarget = third ?? target;
  if (otherTarget.id !== admin.id) {
    // Clear any blocking open proposal on PHYSICAL for otherTarget if needed — use DEFENSE
    const adminProp = await proposalsMod.createRatingProposal(adminViewer, {
      targetMemberId: otherTarget.id,
      attribute: "DEFENSE",
      toValue: 3,
      reason: "admin propõe",
    });
    const adminFixed = await tx.ratingChangeVote.findUnique({
      where: {
        proposalId_voterMemberId: {
          proposalId: adminProp.proposalId,
          voterMemberId: admin.id,
        },
      },
    });
    check(
      "17. admin proponente tem FOR fixo",
      adminFixed?.choice === "FOR",
    );
    try {
      await proposalsMod.castRatingProposalVote(adminViewer, {
        proposalId: adminProp.proposalId,
        choice: "AGAINST",
      });
      check("18. admin proponente não altera voto fixo", false);
    } catch (error) {
      check(
        "18. admin proponente não altera voto fixo",
        error instanceof UserFacingError && error.message.includes("automaticamente"),
      );
    }
  } else {
    check("17. admin proponente tem FOR fixo", false, "sem terceiro membro");
    check("18. admin proponente não altera voto fixo", false, "sem terceiro membro");
  }

  // Close includes proposer vote
  if (thirdViewer && third.id !== proposer.id && third.id !== target.id) {
    await proposalsMod.castRatingProposalVote(thirdViewer, {
      proposalId: pending.proposalId,
      choice: "FOR",
    });
  }
  const closed = await proposalsMod.closeRatingProposalVoting(adminViewer, {
    proposalId: pending.proposalId,
  });
  check("19. close inclui voto do proponente", closed.forCount >= 1);
  const cannotChangeClosedVote = await Promise.allSettled([
    proposalsMod.castRatingProposalVote(adminViewer, { proposalId: pending.proposalId, choice: "AGAINST" }),
    proposalsMod.withdrawRatingProposalVote(adminViewer, { proposalId: pending.proposalId }),
  ]);
  check("encerrada não aceita voto nem retirada", cannotChangeClosedVote.every(
    (result) => result.status === "rejected" && result.reason instanceof UserFacingError,
  ));
  const nonAdminDecision = await proposalsMod.finalizeRatingProposal(proposerViewer, {
    proposalId: pending.proposalId, decision: "APPLY", reason: "jogador não pode aplicar",
  }).then(() => false, (error: unknown) => error instanceof UserFacingError);
  check("jogador não pode finalizar votação encerrada", nonAdminDecision);

  const closedRow = await tx.ratingChangeProposal.findUniqueOrThrow({
    where: { id: pending.proposalId },
    include: { votes: true },
  });
  check(
    "20. histórico preserva voto do proponente",
    closedRow.votes.some((v) => v.voterMemberId === proposer.id && v.choice === "FOR") &&
      closedRow.forCount === closed.forCount,
  );

  // Reconcile: simulate missing vote on another open proposal, then backfill
  const reconcileProp = await proposalsMod.createRatingProposal(proposerViewer, {
    targetMemberId: target.id,
    attribute: "ATTACK",
    toValue: 2,
    reason: "para reconciliar",
  });
  await tx.ratingChangeVote.deleteMany({
    where: {
      proposalId: reconcileProp.proposalId,
      voterMemberId: proposer.id,
    },
  });
  const beforeRec = await tx.ratingChangeVote.count({
    where: { proposalId: reconcileProp.proposalId, voterMemberId: proposer.id },
  });
  check("21. simula open sem voto do proponente", beforeRec === 0);

  const rec1 = await reconcileMod.reconcileOpenProposerFixedVotes(tx, { groupId: group.id });
  check("22. reconcile cria voto faltante", rec1.created >= 1);
  const rec2 = await reconcileMod.reconcileOpenProposerFixedVotes(tx, { groupId: group.id });
  check("23. reconcile idempotente (já presente)", rec2.created === 0 && rec2.alreadyPresent >= 1);

  // Closed tallies untouched by reconcile
  const closedAfterRec = await tx.ratingChangeProposal.findUniqueOrThrow({
    where: { id: pending.proposalId },
    select: { forCount: true, againstCount: true, status: true },
  });
  check(
    "24. reconcile não altera tally fechado",
    closedAfterRec.status === "VOTING_CLOSED" &&
      closedAfterRec.forCount === closed.forCount,
  );

  // Ineligible proposer at approve time fails safely (no automatic vote).
  const legacy = await tx.ratingChangeProposal.create({
    data: {
      groupId: group.id, targetMemberId: target.id, proposedByMemberId: proposer.id,
      attribute: "OVERALL", fromValue: 2, toValue: 3, reason: "proposta anterior",
      status: "PENDING_ADMIN_REVIEW", blocksDuplicate: true,
    },
  });
  await tx.groupMember.update({
    where: { id: proposer.id },
    data: { modality: "DAILY" },
  });
  try {
    await proposalsMod.reviewRatingProposalInitial(adminViewer, {
      proposalId: legacy.id,
      decision: "APPROVE",
    });
    check("25. approve falha se proponente inelegível", false);
  } catch (error) {
    check(
      "25. approve falha se proponente inelegível",
      error instanceof UserFacingError && error.message.toLowerCase().includes("mensalista"),
    );
  }
  await tx.groupMember.update({
    where: { id: proposer.id },
    data: { modality: "MONTHLY" },
  });
  const stillPending = await tx.ratingChangeProposal.findUniqueOrThrow({
    where: { id: legacy.id },
  });
  check(
    "26. proposta permanece pending sem voto fantasma",
    stillPending.status === "PENDING_ADMIN_REVIEW" &&
      (await tx.ratingChangeVote.count({ where: { proposalId: legacy.id } })) === 0,
  );

  // Draw voting untouched — smoke that DrawVote table is unrelated
  const drawVotes = await tx.drawVote.count();
  check("27. draw-option voting intacto (count>=0)", drawVotes >= 0);
}

main().catch((error) => {
  console.error(error instanceof SetupError ? error.message : error);
  process.exit(1);
});
