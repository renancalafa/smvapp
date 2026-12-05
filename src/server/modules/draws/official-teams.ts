import "server-only";
import type { NightModeDraw } from "@/domain/nav/night-mode";

export const officialDrawSelect = {
  gameSessionId: true,
  status: true,
  winningOptionId: true,
  invalidatedAt: true,
  winningOption: {
    select: {
      teams: {
        where: { kind: { not: "ROTATION_POOL" } },
        select: { sessionTeams: { select: { gameSessionId: true } } },
      },
    },
  },
} as const;

export function toNightModeDraw(draw: {
  gameSessionId: string;
  status: NightModeDraw["status"];
  winningOptionId: string | null;
  invalidatedAt: Date | null;
  winningOption: { teams: Array<{ sessionTeams: Array<{ gameSessionId: string }> }> } | null;
}): NightModeDraw {
  const teams = draw.winningOption?.teams ?? [];
  return {
    gameSessionId: draw.gameSessionId,
    status: draw.status,
    winningOptionId: draw.winningOptionId,
    invalidatedAtMs: draw.invalidatedAt?.getTime() ?? null,
    hasMaterializedTeams: teams.length >= 2 &&
      teams.every((team) => team.sessionTeams.some((row) => row.gameSessionId === draw.gameSessionId)),
  };
}
