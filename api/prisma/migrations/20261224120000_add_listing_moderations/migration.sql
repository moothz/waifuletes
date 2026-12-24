-- CreateEnum
CREATE TYPE "ListingModerationCategory" AS ENUM ('PROFANITY', 'SPOILER', 'SEXUAL', 'HATE', 'HARASSMENT', 'SPAM', 'OTHER');

-- CreateTable
CREATE TABLE "listing_moderations" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "interest" TEXT NOT NULL,
    "category" "ListingModerationCategory" NOT NULL,
    "reason" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION,
    "model" TEXT,
    "source" TEXT NOT NULL DEFAULT 'AI',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_moderations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "listing_moderations_createdAt_desc_idx" ON "listing_moderations"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "listing_moderations_userId_createdAt_idx" ON "listing_moderations"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "listing_moderations_listingId_idx" ON "listing_moderations"("listingId");

-- AddForeignKey
ALTER TABLE "listing_moderations" ADD CONSTRAINT "listing_moderations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_moderations" ADD CONSTRAINT "listing_moderations_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;
