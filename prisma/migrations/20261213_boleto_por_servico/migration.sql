-- Divisão do boleto por serviço. Em produção o start.sh aplica via `prisma db push`; este SQL é documental.
--   ClientService.billingGroup — serviços do mesmo cliente com o mesmo nome saem no mesmo boleto.
--   ClientInvoiceItem          — quanto de cada serviço há em cada cobrança (congelado na cobrança).
ALTER TABLE "ClientService" ADD COLUMN "billingGroup" TEXT;

CREATE TABLE "ClientInvoiceItem" (
  "id" TEXT NOT NULL,
  "invoiceId" TEXT NOT NULL,
  "clientServiceId" TEXT,
  "label" TEXT NOT NULL,
  "serviceName" TEXT,
  "amountCents" INTEGER NOT NULL,
  "order" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ClientInvoiceItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClientInvoiceItem_invoiceId_idx" ON "ClientInvoiceItem"("invoiceId");
CREATE INDEX "ClientInvoiceItem_clientServiceId_idx" ON "ClientInvoiceItem"("clientServiceId");
ALTER TABLE "ClientInvoiceItem" ADD CONSTRAINT "ClientInvoiceItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "ClientInvoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientInvoiceItem" ADD CONSTRAINT "ClientInvoiceItem_clientServiceId_fkey" FOREIGN KEY ("clientServiceId") REFERENCES "ClientService"("id") ON DELETE SET NULL ON UPDATE CASCADE;
