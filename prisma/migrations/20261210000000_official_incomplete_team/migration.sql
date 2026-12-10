ALTER TABLE "GameSession" ADD COLUMN "officialIncompleteTeam" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DrawTeam" ADD COLUMN "structuralVacancies" INTEGER NOT NULL DEFAULT 0 CHECK ("structuralVacancies" >= 0);
ALTER TABLE "SessionTeam" ADD COLUMN "structuralVacancies" INTEGER NOT NULL DEFAULT 0 CHECK ("structuralVacancies" >= 0);

CREATE TABLE "MatchBorrowing" (
  "id" UUID PRIMARY KEY,
  "gameSessionId" UUID NOT NULL REFERENCES "GameSession" ("id"),
  "matchId" UUID NOT NULL REFERENCES "Match" ("id"),
  "memberId" UUID NOT NULL REFERENCES "GroupMember" ("id"),
  "homeTeamId" UUID NOT NULL,
  "receivingTeamId" UUID NOT NULL,
  "operatorId" UUID REFERENCES "User" ("id"),
  "action" TEXT NOT NULL CHECK ("action" IN ('ASSIGNED', 'CARRIED', 'MANUAL', 'RELEASED')),
  "releaseReason" TEXT,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL,
  FOREIGN KEY ("homeTeamId", "gameSessionId") REFERENCES "SessionTeam" ("id", "gameSessionId"),
  FOREIGN KEY ("receivingTeamId", "gameSessionId") REFERENCES "SessionTeam" ("id", "gameSessionId"),
  CHECK ("homeTeamId" <> "receivingTeamId"),
  CHECK (("action" = 'RELEASED') = ("releaseReason" IS NOT NULL))
);
CREATE INDEX "MatchBorrowing_gameSessionId_memberId_idx" ON "MatchBorrowing" ("gameSessionId", "memberId");
CREATE INDEX "MatchBorrowing_matchId_idx" ON "MatchBorrowing" ("matchId");
