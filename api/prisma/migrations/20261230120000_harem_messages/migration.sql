CREATE TYPE "HaremMessageBucket" AS ENUM ('MYTHIC', 'SOULMATE', 'FAVORITE', 'RANDOM');
CREATE TYPE "HaremMessageStatus" AS ENUM ('PENDING', 'GENERATING', 'DONE', 'FAILED');
CREATE TYPE "HaremMessageReaction" AS ENUM ('LIKE', 'DISLIKE');

ALTER TABLE "characters" ADD COLUMN "personality" TEXT;
ALTER TABLE "character_suggestions" ADD COLUMN "suggestedPersonality" TEXT;

CREATE TABLE "harem_messages" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "character_id" TEXT NOT NULL,
    "cycle_date" DATE NOT NULL,
    "bucket" "HaremMessageBucket" NOT NULL,
    "text" TEXT,
    "status" "HaremMessageStatus" NOT NULL DEFAULT 'PENDING',
    "reaction" "HaremMessageReaction",
    "seen_at" TIMESTAMP(3),
    "generated_at" TIMESTAMP(3),
    "model" TEXT,
    "prompt_version" INTEGER NOT NULL DEFAULT 1,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMP(3),
    "audio_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "harem_messages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "harem_messages_user_id_character_id_cycle_date_key" ON "harem_messages"("user_id", "character_id", "cycle_date");
CREATE INDEX "harem_messages_user_id_cycle_date_idx" ON "harem_messages"("user_id", "cycle_date");
CREATE INDEX "harem_messages_status_next_retry_at_idx" ON "harem_messages"("status", "next_retry_at");
CREATE INDEX "harem_messages_user_id_character_id_idx" ON "harem_messages"("user_id", "character_id");

ALTER TABLE "harem_messages" ADD CONSTRAINT "harem_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "harem_messages" ADD CONSTRAINT "harem_messages_character_id_fkey" FOREIGN KEY ("character_id") REFERENCES "characters"("id") ON DELETE CASCADE ON UPDATE CASCADE;
