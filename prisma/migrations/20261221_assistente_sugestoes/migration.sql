-- Documental: em produção o schema é aplicado pelo start.sh (prisma db push).
-- Sugestões do assistente pessoal esperando aprovação (proativo + rotinas aprendidas).
CREATE TABLE "AssistantSuggestion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "tool" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "result" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "AssistantSuggestion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AssistantSuggestion_userId_dedupeKey_key" ON "AssistantSuggestion"("userId", "dedupeKey");
CREATE INDEX "AssistantSuggestion_userId_status_idx" ON "AssistantSuggestion"("userId", "status");
