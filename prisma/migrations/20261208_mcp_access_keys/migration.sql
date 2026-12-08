-- MCP: várias chaves de acesso com nome (uma por app), cada uma revogável
CREATE TABLE "McpAccessKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    CONSTRAINT "McpAccessKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "McpAccessKey_tokenHash_key" ON "McpAccessKey"("tokenHash");
CREATE INDEX "McpAccessKey_userId_idx" ON "McpAccessKey"("userId");
ALTER TABLE "McpAccessKey" ADD CONSTRAINT "McpAccessKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
