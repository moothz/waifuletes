-- AlterTable: Sugestão de rank do Mudae nos dados gerais (EDIT)
ALTER TABLE "character_suggestions" ADD COLUMN IF NOT EXISTS "suggested_rank" INTEGER;
