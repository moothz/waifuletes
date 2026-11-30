-- AlterTable: adiciona lista de outras séries em que o personagem aparece (spinoffs, jogos, versões alternativas)
ALTER TABLE "characters"
  ADD COLUMN IF NOT EXISTS "other_series" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Índice parcial para acelerar buscas por "Outras Séries" apenas nos personagens que possuem o campo preenchido
CREATE INDEX IF NOT EXISTS "characters_has_other_series_idx"
  ON "characters" ("id")
  WHERE cardinality("other_series") > 0;
