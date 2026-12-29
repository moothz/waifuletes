ALTER TABLE "harem_messages" ADD COLUMN "is_public" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "harem_messages_is_public_cycle_date_idx" ON "harem_messages"("is_public", "cycle_date");
