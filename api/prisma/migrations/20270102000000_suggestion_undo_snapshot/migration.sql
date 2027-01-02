-- AlterTable: snapshot pré-aprovação para o botão "Desfazer" das sugestões aprovadas
ALTER TABLE "character_suggestions" ADD COLUMN "undoSnapshot" JSONB;
