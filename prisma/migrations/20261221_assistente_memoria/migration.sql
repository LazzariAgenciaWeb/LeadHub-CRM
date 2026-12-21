-- Memória de longo prazo do assistente pessoal.
-- Em produção o start.sh aplica via `prisma db push`; este SQL é documental.
CREATE TABLE "AssistantMemory" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'GERAL',
  "source" TEXT NOT NULL DEFAULT 'APP',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AssistantMemory_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AssistantMemory_userId_updatedAt_idx" ON "AssistantMemory"("userId", "updatedAt");
