-- Prazo recalculado quando o cliente pede ajuste
ALTER TABLE "ProjectTask" ADD COLUMN "originalDueDate" TIMESTAMP(3);
ALTER TABLE "Service" ADD COLUMN "adjustDaysPerPiece" INTEGER;
