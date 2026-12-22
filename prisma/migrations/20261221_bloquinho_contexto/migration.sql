-- Documental: em produção o schema é aplicado por `prisma db push` (start.sh).
ALTER TABLE "AssistantNote"
  ADD COLUMN "ctxStatus" TEXT,
  ADD COLUMN "ctxSeal" TEXT,
  ADD COLUMN "ctxBlock" JSONB,
  ADD COLUMN "ctxText" TEXT,
  ADD COLUMN "ctxAt" TIMESTAMP(3),
  ADD COLUMN "matrixByUser" BOOLEAN NOT NULL DEFAULT false;
