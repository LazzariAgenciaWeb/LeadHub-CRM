-- Painel financeiro: cópia só de leitura das contas em aberto do Bling.
-- Em produção o start.sh aplica via `prisma db push`; este SQL é documental.
ALTER TABLE "BlingIntegration" ADD COLUMN "panelStatus" JSONB;

CREATE TABLE "BlingTitulo" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "blingId" TEXT NOT NULL,
    "situacao" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "openCents" INTEGER NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "contactId" TEXT,
    "contactName" TEXT,
    "description" TEXT,
    "detailAt" TIMESTAMP(3),
    CONSTRAINT "BlingTitulo_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BlingTitulo_companyId_kind_blingId_key" ON "BlingTitulo"("companyId", "kind", "blingId");
CREATE INDEX "BlingTitulo_companyId_kind_dueDate_idx" ON "BlingTitulo"("companyId", "kind", "dueDate");
ALTER TABLE "BlingTitulo" ADD CONSTRAINT "BlingTitulo_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
