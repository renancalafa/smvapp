-- Mural das Lamentações: timestamps na sessão + posts/targets/reactions + notificação.

CREATE TYPE "MuralReactionKind" AS ENUM ('LIKE', 'DISLIKE');
CREATE TYPE "MuralDeletionKind" AS ENUM ('AUTHOR', 'ADMIN');
ALTER TYPE "NotificationType" ADD VALUE 'MURAL_OPENED';

ALTER TABLE "GameSession"
  ADD COLUMN "muralOpenedAt" TIMESTAMP(3),
  ADD COLUMN "muralClosesAt" TIMESTAMP(3);

CREATE TABLE "MuralPost" (
  "id" UUID NOT NULL,
  "groupId" UUID NOT NULL,
  "gameSessionId" UUID NOT NULL,
  "authorMemberId" UUID NOT NULL,
  "body" VARCHAR(500) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "deletedByUserId" UUID,
  "deletionKind" "MuralDeletionKind",
  "deletionReason" TEXT,

  CONSTRAINT "MuralPost_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MuralPostTarget" (
  "postId" UUID NOT NULL,
  "memberId" UUID NOT NULL,

  CONSTRAINT "MuralPostTarget_pkey" PRIMARY KEY ("postId","memberId")
);

CREATE TABLE "MuralReaction" (
  "id" UUID NOT NULL,
  "postId" UUID NOT NULL,
  "memberId" UUID NOT NULL,
  "kind" "MuralReactionKind" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "MuralReaction_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MuralPost_gameSessionId_createdAt_idx" ON "MuralPost"("gameSessionId", "createdAt");
CREATE INDEX "MuralPost_gameSessionId_deletedAt_createdAt_idx" ON "MuralPost"("gameSessionId", "deletedAt", "createdAt");
CREATE INDEX "MuralPost_groupId_createdAt_idx" ON "MuralPost"("groupId", "createdAt");
CREATE INDEX "MuralPost_authorMemberId_idx" ON "MuralPost"("authorMemberId");
CREATE INDEX "MuralPostTarget_memberId_idx" ON "MuralPostTarget"("memberId");
CREATE UNIQUE INDEX "MuralReaction_postId_memberId_key" ON "MuralReaction"("postId", "memberId");
CREATE INDEX "MuralReaction_postId_kind_idx" ON "MuralReaction"("postId", "kind");
CREATE INDEX "MuralReaction_memberId_idx" ON "MuralReaction"("memberId");

ALTER TABLE "MuralPost" ADD CONSTRAINT "MuralPost_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MuralPost" ADD CONSTRAINT "MuralPost_gameSessionId_fkey" FOREIGN KEY ("gameSessionId") REFERENCES "GameSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MuralPost" ADD CONSTRAINT "MuralPost_authorMemberId_fkey" FOREIGN KEY ("authorMemberId") REFERENCES "GroupMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MuralPost" ADD CONSTRAINT "MuralPost_deletedByUserId_fkey" FOREIGN KEY ("deletedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MuralPostTarget" ADD CONSTRAINT "MuralPostTarget_postId_fkey" FOREIGN KEY ("postId") REFERENCES "MuralPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MuralPostTarget" ADD CONSTRAINT "MuralPostTarget_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "GroupMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MuralReaction" ADD CONSTRAINT "MuralReaction_postId_fkey" FOREIGN KEY ("postId") REFERENCES "MuralPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MuralReaction" ADD CONSTRAINT "MuralReaction_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "GroupMember"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
