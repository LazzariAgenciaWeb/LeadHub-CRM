-- Bling: sync seguro. Em produção o start.sh aplica via `prisma db push`; este SQL é documental.
--   autoSync       — o cron só sincroniza quando ligado (conectar não liga).
--   financeCutoff  — só contas a receber com vencimento a partir desta data entram.
--   lastSyncReport — resumo do último sync (contagens + itens a revisar).
ALTER TABLE "BlingIntegration" ADD COLUMN "autoSync" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BlingIntegration" ADD COLUMN "financeCutoff" TIMESTAMP(3);
ALTER TABLE "BlingIntegration" ADD COLUMN "lastSyncReport" JSONB;
