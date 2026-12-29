-- CreateTable
CREATE TABLE "account_deletions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "harem_name" TEXT,
    "kakera" INTEGER NOT NULL DEFAULT 0,
    "freed_marriages" INTEGER NOT NULL DEFAULT 0,
    "character_ids" JSONB,
    "source" TEXT NOT NULL DEFAULT 'self',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_deletions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "account_deletions_created_at_idx" ON "account_deletions"("created_at" DESC);
