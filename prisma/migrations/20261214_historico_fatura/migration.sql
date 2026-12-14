-- Histórico da fatura: emissão da conta e NFS-e vindas do Bling.
-- Em produção o start.sh aplica via `prisma db push`; este SQL é documental.
ALTER TABLE "ClientInvoice"
  ADD COLUMN "issuedAt" TIMESTAMP(3),
  ADD COLUMN "nfseId" TEXT,
  ADD COLUMN "nfseNumber" TEXT,
  ADD COLUMN "nfseIssuedAt" TIMESTAMP(3),
  ADD COLUMN "nfseFileKey" TEXT;
CREATE INDEX "ClientInvoice_nfseId_idx" ON "ClientInvoice"("nfseId");
