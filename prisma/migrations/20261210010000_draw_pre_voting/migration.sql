ALTER TYPE "DrawStatus" ADD VALUE 'PRE_VOTING';
ALTER TABLE "Draw" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0 CHECK ("revision" >= 0);
ALTER TABLE "DrawOption" ADD COLUMN "originalComposition" JSONB;
