-- Background exclusivo por coleção (opcional, referencia um ShopItem da categoria BACKGROUND)
ALTER TABLE "user_collections" ADD COLUMN IF NOT EXISTS "equipped_background_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_collections_equipped_background_id_fkey'
  ) THEN
    ALTER TABLE "user_collections"
      ADD CONSTRAINT "user_collections_equipped_background_id_fkey"
      FOREIGN KEY ("equipped_background_id") REFERENCES "shop_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
