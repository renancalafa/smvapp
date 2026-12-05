import "server-only";
import { hasOfficialTeams, type NightSessionStatus } from "@/domain/nav/night-mode";
import type { Prisma } from "@/generated/prisma/client";
import { officialDrawSelect, toNightModeDraw } from "@/server/modules/draws/official-teams";
import { participantsFrozen } from "./engine";

/** Shared by the Admin views and the command, which reads under the session lock. */
export async function getSessionFinishBlock(
  tx: Prisma.TransactionClient,
  session: { id: string; status: NightSessionStatus },
): Promise<string | null> {
  if (session.status === "CANCELLED") return "Esta sessão foi cancelada.";
  if (session.status === "FINISHED") return "Esta sessão já está encerrada.";

  const draw = await tx.draw.findFirst({
    where: { gameSessionId: session.id, invalidatedAt: null, status: "DECIDED" },
    select: officialDrawSelect,
  });
  if (!draw || !hasOfficialTeams(toNightModeDraw(draw))) {
    return "Defina os times oficiais antes de encerrar a sessão.";
  }
  if (!(await participantsFrozen(tx, session.id))) {
    return "Inicie pelo menos uma partida antes de encerrar a sessão.";
  }
  return null;
}
