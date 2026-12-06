import type { MemberStatus } from "@/generated/prisma/client";

type PlayerName = {
  status: MemberStatus;
  nickname: string | null;
  user: { name: string };
};

const displayNameCollator = new Intl.Collator("pt-BR", { sensitivity: "base" });

export function comparePlayerRows(a: PlayerName, b: PlayerName): number {
  if (a.status !== b.status) return a.status === "ACTIVE" ? -1 : 1;
  return displayNameCollator.compare(a.user.name, b.user.name)
    || displayNameCollator.compare(a.nickname ?? "", b.nickname ?? "");
}
