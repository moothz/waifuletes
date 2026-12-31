-- Índice parcial de expressão para verificação O(1) de histórico de divórcio em GET /characters/:id
-- Elimina Seq Scan em >1M linhas de kakera_transactions ao abrir personagens solteiros.
CREATE INDEX IF NOT EXISTS "kakera_transactions_divorce_char_idx"
  ON "kakera_transactions" ((metadata->>'characterId'))
  WHERE reason = 'DIVORCE';

-- Índice parcial cobrindo a ordenação do mapa de precificação de mercado (ROW_NUMBER por raridade)
-- Elimina Seq Scan + External Merge Disk Sort (~10.4 MB) sobre ~209k personagens ativos não míticos.
CREATE INDEX IF NOT EXISTS "idx_characters_active_pricing_rank"
  ON "characters" ("baseRarity", ("rank" IS NULL), "rank", "popularityScore" DESC, "claimCount" DESC, "id")
  WHERE "isActive" = true AND is_mythic = false;
