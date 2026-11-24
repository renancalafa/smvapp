// Regressão pura dos rótulos de fase de sessão (somente exibição).
//
//   npm run check:session-phase-label
import "dotenv/config";
import nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

type ResolveHook = (
  specifier: string,
  context: unknown,
  nextResolve: (specifier: string, context: unknown) => unknown,
) => unknown;

const emptyModule = pathToFileURL(path.resolve("node_modules/next/dist/compiled/server-only/empty.js")).href;
(nodeModule as unknown as { registerHooks(hooks: { resolve: ResolveHook }): void }).registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "server-only" ? { url: emptyModule, shortCircuit: true } : nextResolve(specifier, context),
});

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
}

async function main() {
  const { phaseDescription, sessionListPhaseLabel } = await import("../src/app/(app)/sessions/format");
  const { sessionPhase } = await import("../src/server/modules/sessions/queries");

  const now = new Date("2026-11-24T20:00:00.000Z");
  const pastEnds = new Date("2026-11-24T18:00:00.000Z");
  const futureEnds = new Date("2026-11-24T22:00:00.000Z");
  const opensAt = new Date("2026-11-24T10:00:00.000Z");
  const priorityDeadline = new Date("2026-11-24T14:00:00.000Z");
  const beforeOpen = new Date("2026-11-24T22:00:00.000Z");

  function base(partial: {
    status: string;
    endsAt: Date;
    registrationOpensAt?: Date;
    priorityDeadlineAt?: Date;
    priorityClosedAt?: Date | null;
  }) {
    return {
      registrationOpensAt: opensAt,
      priorityDeadlineAt: priorityDeadline,
      priorityClosedAt: null as Date | null,
      ...partial,
    };
  }

  // sessionPhase tipa SessionRow completo; só usamos os campos de fase.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const phaseOf = (session: ReturnType<typeof base>) => sessionPhase(session as any, now);

  {
    const finished = base({ status: "FINISHED", endsAt: pastEnds });
    check("FINISHED → Encerrada", sessionListPhaseLabel(finished, now) === "Encerrada");
    check(
      "FINISHED: sessionPhase continua CLOSED (ciclo de vida intacto)",
      phaseOf(finished) === "CLOSED",
    );
    check(
      "FINISHED: descrição encerrada",
      phaseDescription("CLOSED", { ...finished, cancelReason: null }, "America/Sao_Paulo") ===
        "Sessão encerrada.",
    );
  }

  {
    const cancelled = base({ status: "CANCELLED", endsAt: futureEnds });
    check("CANCELLED → Cancelada", sessionListPhaseLabel(cancelled, now) === "Cancelada");
    check("CANCELLED: sessionPhase CANCELLED", phaseOf(cancelled) === "CANCELLED");
  }

  {
    const overdueOpen = base({ status: "OPEN", endsAt: pastEnds });
    check(
      "OPEN past endsAt → Aguardando encerramento",
      sessionListPhaseLabel(overdueOpen, now) === "Aguardando encerramento",
    );
    check(
      "OPEN past endsAt: sessionPhase ainda CLOSED (sem auto-finish)",
      phaseOf(overdueOpen) === "CLOSED",
    );
    check(
      "OPEN past endsAt: descrição aguardando",
      phaseDescription("CLOSED", { ...overdueOpen, cancelReason: null }, "America/Sao_Paulo") ===
        "Aguardando encerramento.",
    );
  }

  {
    const overdueInProgress = base({ status: "IN_PROGRESS", endsAt: pastEnds });
    check(
      "IN_PROGRESS past endsAt → Aguardando encerramento",
      sessionListPhaseLabel(overdueInProgress, now) === "Aguardando encerramento",
    );
  }

  {
    const overdueLocked = base({ status: "LOCKED", endsAt: pastEnds });
    check(
      "LOCKED past endsAt → Aguardando encerramento",
      sessionListPhaseLabel(overdueLocked, now) === "Aguardando encerramento",
    );
  }

  {
    const scheduled = base({
      status: "OPEN",
      endsAt: futureEnds,
      registrationOpensAt: beforeOpen,
    });
    check("antes de abrir → Agendada", sessionListPhaseLabel(scheduled, now) === "Agendada");
  }

  {
    const priority = base({
      status: "OPEN",
      endsAt: futureEnds,
      registrationOpensAt: new Date("2026-11-24T08:00:00.000Z"),
      priorityDeadlineAt: new Date("2026-11-24T21:00:00.000Z"),
      priorityClosedAt: null,
    });
    check(
      "janela prioridade → Prioridade mensalistas",
      sessionListPhaseLabel(priority, now) === "Prioridade mensalistas",
    );
  }

  {
    const general = base({
      status: "OPEN",
      endsAt: futureEnds,
      registrationOpensAt: opensAt,
      priorityDeadlineAt: priorityDeadline,
      priorityClosedAt: null,
    });
    check("após prioridade → Lista aberta", sessionListPhaseLabel(general, now) === "Lista aberta");
  }

  {
    const finishedFutureEnd = base({
      status: "FINISHED",
      endsAt: futureEnds,
    });
    check(
      "FINISHED com endsAt futuro ainda Encerrada",
      sessionListPhaseLabel(finishedFutureEnd, now) === "Encerrada",
    );
  }

  const failed = results.filter((result) => !result.ok);
  for (const result of results) {
    console.log(`${result.ok ? "ok" : "FAIL"}  ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
  }
  if (failed.length > 0) {
    console.error(`\n${failed.length} falha(s) em check-session-phase-label`);
    process.exit(1);
  }
  console.log(`\n${results.length} checks ok`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
