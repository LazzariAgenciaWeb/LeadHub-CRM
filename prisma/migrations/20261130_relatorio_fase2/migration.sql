ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "reportSendGroup" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "reportSentMonth" TEXT;
ALTER TABLE "ProjectTask" ADD COLUMN IF NOT EXISTS "clientSummary" TEXT;
ALTER TABLE "ProjectTask" ADD COLUMN IF NOT EXISTS "estimatedMinutes" INTEGER;
CREATE TABLE IF NOT EXISTS "WorkTimeEstimate" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "minutes" INTEGER NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WorkTimeEstimate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkTimeEstimate_companyId_kind_key_key" ON "WorkTimeEstimate"("companyId", "kind", "key");
DO $$ BEGIN
  ALTER TABLE "WorkTimeEstimate" ADD CONSTRAINT "WorkTimeEstimate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
