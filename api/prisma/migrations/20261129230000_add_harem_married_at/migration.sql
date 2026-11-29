-- Data/hora em que o dono atual ficou com o personagem (casamento, compra por cotas
-- ou compra nos classificados). Separada de "claimedAt", que segue contando para os
-- limites de casamento (lendários da semana etc.) e não muda em transferências.
ALTER TABLE "harem_entries" ADD COLUMN "married_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "harem_entries" SET "married_at" = "claimedAt";

-- Personagem anunciado que o comprador levou nos classificados
UPDATE "harem_entries" h
SET "married_at" = o."updatedAt"
FROM "market_offers" o
JOIN "market_listings" l ON l."id" = o."listingId"
WHERE o."status" = 'ACCEPTED'
  AND l."characterId" = h."characterId"
  AND h."userId" = o."buyerId"
  AND o."updatedAt" > h."married_at";

-- Waifus oferecidas na proposta que foram para o vendedor
UPDATE "harem_entries" h
SET "married_at" = x."updatedAt"
FROM (
  SELECT o."sellerId", o."updatedAt", w.cid
  FROM "market_offers" o
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(o."offeredItems"->'waifuIds') = 'array' THEN o."offeredItems"->'waifuIds' ELSE '[]'::jsonb END
  ) AS w(cid)
  WHERE o."status" = 'ACCEPTED'
) x
WHERE x.cid = h."characterId"
  AND h."userId" = x."sellerId"
  AND x."updatedAt" > h."married_at";
