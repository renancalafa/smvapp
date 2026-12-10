import type { Prisma } from "@/generated/prisma/client";

export const eligibleDrawVoter = {
  status: "PARTICIPANT",
  modalitySnapshot: "MONTHLY",
  member: { status: "ACTIVE", user: { disabledAt: null } },
  OR: [{ attendance: null }, { attendance: { not: "ABSENT" } }],
} satisfies Prisma.SessionRegistrationWhereInput;
