-- Fluxos de status personalizados por serviço/etapa
CREATE TABLE "TaskFlow" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "statuses" JSONB NOT NULL,
  "onSendId" TEXT,
  "onApproveId" TEXT,
  "onAdjustId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TaskFlow_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TaskFlow_companyId_idx" ON "TaskFlow"("companyId");
ALTER TABLE "TaskFlow" ADD CONSTRAINT "TaskFlow_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Service" ADD COLUMN "taskFlowId" TEXT;
ALTER TABLE "Service" ADD CONSTRAINT "Service_taskFlowId_fkey" FOREIGN KEY ("taskFlowId") REFERENCES "TaskFlow"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ProjectService" ADD COLUMN "taskFlowId" TEXT;
ALTER TABLE "ProjectService" ADD CONSTRAINT "ProjectService_taskFlowId_fkey" FOREIGN KEY ("taskFlowId") REFERENCES "TaskFlow"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ProjectTask" ADD COLUMN "flowStatus" TEXT;
