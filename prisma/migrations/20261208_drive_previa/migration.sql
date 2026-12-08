-- Drive: MinIO guarda só a prévia; original fica no Drive
ALTER TABLE "StorageObject" ADD COLUMN "driveLinked" BOOLEAN NOT NULL DEFAULT false;
