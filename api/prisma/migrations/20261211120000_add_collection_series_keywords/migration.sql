-- AlterTable: adiciona palavras-chave de série para preenchimento automático de coleções
-- Quando o personagem casado casa com alguma palavra-chave (série ou outras séries),
-- ele entra automaticamente nesta coleção.
ALTER TABLE "user_collections"
  ADD COLUMN IF NOT EXISTS "series_keywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];