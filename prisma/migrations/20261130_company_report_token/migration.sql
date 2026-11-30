-- Link público do relatório mensal do cliente.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "reportToken" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Company_reportToken_key" ON "Company"("reportToken");
