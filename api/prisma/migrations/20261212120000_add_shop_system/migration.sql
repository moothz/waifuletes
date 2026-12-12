-- AlterEnum
ALTER TYPE "KakeraReason" ADD VALUE IF NOT EXISTS 'SHOP_BUY';

-- CreateEnum
CREATE TYPE "ShopItemCategory" AS ENUM ('BACKGROUND', 'BORDER', 'CONSUMABLE');

-- CreateEnum
CREATE TYPE "ShopAuditAction" AS ENUM ('BUY', 'USE', 'GRANT');

-- AlterTable
ALTER TABLE "characters" ADD COLUMN "promoted_rarity_floor" "Rarity";

-- AlterTable
ALTER TABLE "users" ADD COLUMN "equipped_background_id" TEXT;

-- AlterTable
ALTER TABLE "harem_entries" ADD COLUMN "equipped_border_id" TEXT;

-- CreateTable
CREATE TABLE "shop_items" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" "ShopItemCategory" NOT NULL,
    "price" INTEGER NOT NULL CHECK ("price" >= 0),
    "weekly_limit" INTEGER,
    "max_owned" INTEGER,
    "cooldown_seconds" INTEGER,
    "image_url" TEXT,
    "config" JSONB NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_inventories" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0 CHECK ("quantity" >= 0),
    "last_purchased_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_inventories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_weekly_purchases" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "cycle_start" TIMESTAMP(3) NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_weekly_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_audit_events" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "action" "ShopAuditAction" NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "kakera_cost" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT,
    "target_character_id" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "harem_entries_userId_equipped_border_id_idx" ON "harem_entries"("userId", "equipped_border_id");

-- CreateIndex
CREATE INDEX "shop_items_category_is_active_sort_order_idx" ON "shop_items"("category", "is_active", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "user_inventories_user_id_item_id_key" ON "user_inventories"("user_id", "item_id");

-- CreateIndex
CREATE INDEX "user_inventories_user_id_idx" ON "user_inventories"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "shop_weekly_purchases_user_id_item_id_cycle_start_key" ON "shop_weekly_purchases"("user_id", "item_id", "cycle_start");

-- CreateIndex
CREATE INDEX "shop_weekly_purchases_user_id_cycle_start_idx" ON "shop_weekly_purchases"("user_id", "cycle_start");

-- CreateIndex
CREATE INDEX "shop_audit_events_user_id_created_at_idx" ON "shop_audit_events"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "shop_audit_events_action_created_at_idx" ON "shop_audit_events"("action", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_equipped_background_id_fkey" FOREIGN KEY ("equipped_background_id") REFERENCES "shop_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "harem_entries" ADD CONSTRAINT "harem_entries_equipped_border_id_fkey" FOREIGN KEY ("equipped_border_id") REFERENCES "shop_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_inventories" ADD CONSTRAINT "user_inventories_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_inventories" ADD CONSTRAINT "user_inventories_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "shop_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_weekly_purchases" ADD CONSTRAINT "shop_weekly_purchases_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_weekly_purchases" ADD CONSTRAINT "shop_weekly_purchases_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "shop_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_audit_events" ADD CONSTRAINT "shop_audit_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_audit_events" ADD CONSTRAINT "shop_audit_events_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "shop_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_audit_events" ADD CONSTRAINT "shop_audit_events_target_character_id_fkey" FOREIGN KEY ("target_character_id") REFERENCES "characters"("id") ON DELETE SET NULL ON UPDATE CASCADE;
