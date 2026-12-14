-- Anúncios de classificados podem ofertar itens estéticos (bordas e planos de fundo) da Lojinha.
-- market_listings passa a aceitar character_id OU item_id (mutuamente exclusivos); consumíveis ficam de fora (regra de aplicação).

-- 1. Nova coluna item_id referenciando shop_items
ALTER TABLE "market_listings" ADD COLUMN IF NOT EXISTS "item_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'market_listings_item_id_fkey'
  ) THEN
    ALTER TABLE "market_listings"
      ADD CONSTRAINT "market_listings_item_id_fkey"
      FOREIGN KEY ("item_id") REFERENCES "shop_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. characterId deixa de ser obrigatório (coluna em camelCase, sem @map no schema)
ALTER TABLE "market_listings" ALTER COLUMN "characterId" DROP NOT NULL;

-- 3. Exatamente um dos dois alvos deve estar preenchido
ALTER TABLE "market_listings" DROP CONSTRAINT IF EXISTS "market_listings_exactly_one_target";
ALTER TABLE "market_listings"
  ADD CONSTRAINT "market_listings_exactly_one_target"
  CHECK (("characterId" IS NULL) <> (item_id IS NULL));

-- 4. Índice para anúncios por item
CREATE INDEX IF NOT EXISTS "market_listings_item_id_idx" ON "market_listings"("item_id");