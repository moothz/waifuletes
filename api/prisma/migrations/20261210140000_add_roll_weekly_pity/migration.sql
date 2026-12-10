-- AlterTable
ALTER TABLE "users" ADD COLUMN "legendary_pity_weeks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "legendary_pity_updated_cycle" TIMESTAMP(3),
ADD COLUMN "rolled_free_legendary_in_cycle" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "character_investments" ADD COLUMN "pity_weeks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "pity_updated_cycle" TIMESTAMP(3),
ADD COLUMN "rolled_in_cycle" TIMESTAMP(3);
