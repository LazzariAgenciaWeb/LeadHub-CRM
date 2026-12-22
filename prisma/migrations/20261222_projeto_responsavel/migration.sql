-- Responsável do projeto: uma pessoa que puxa e coordena
ALTER TABLE "SetorClickupList" ADD COLUMN "leadUserId" TEXT;
CREATE INDEX "SetorClickupList_leadUserId_idx" ON "SetorClickupList"("leadUserId");
ALTER TABLE "SetorClickupList" ADD CONSTRAINT "SetorClickupList_leadUserId_fkey" FOREIGN KEY ("leadUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
