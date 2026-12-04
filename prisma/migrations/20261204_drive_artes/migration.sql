-- Artes do Google Drive (aprovação 2.0, fase 4)
ALTER TABLE "StorageObject" ADD COLUMN "driveFileId" TEXT;
ALTER TABLE "StorageObject" ADD COLUMN "driveVersion" TEXT;
CREATE INDEX "StorageObject_driveFileId_idx" ON "StorageObject"("driveFileId");
ALTER TABLE "ProjectService" ADD COLUMN "driveFolderId" TEXT;
ALTER TABLE "ProjectService" ADD COLUMN "driveFolderName" TEXT;
