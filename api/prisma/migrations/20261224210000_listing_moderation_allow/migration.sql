-- AlterTable
ALTER TABLE "listing_moderations" ADD COLUMN "allowedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "listing_moderation_exceptions" (
    "id" TEXT NOT NULL,
    "moderationId" TEXT,
    "listingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "interest" TEXT NOT NULL,
    "normalizedInterest" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "listing_moderation_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "listing_moderation_exceptions_normalizedInterest_key" ON "listing_moderation_exceptions"("normalizedInterest");

-- CreateIndex
CREATE INDEX "listing_moderation_exceptions_normalizedInterest_idx" ON "listing_moderation_exceptions"("normalizedInterest");
