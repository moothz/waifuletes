-- Cria a fila de denuncia de mensagens do chat.
-- Removido de proposito o que o Prisma gerou como sobra de drift (DROP INDEX idx_characters_*_trgm
-- e ALTER COLUMN ... DROP DEFAULT em updated_at/keys): esses objetos sao criados por outras
-- migracoes e nao estao modelados no schema, entao derruba-los aqui seria um bug.

-- CreateEnum
CREATE TYPE "ChatReportStatus" AS ENUM ('OPEN', 'DELETED', 'BLOCKED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "ChatReportReason" AS ENUM ('SPAM', 'HARASSMENT', 'SCAM', 'INAPPROPRIATE', 'OTHER');

-- CreateTable
CREATE TABLE "chat_reports" (
    "id" TEXT NOT NULL,
    "message_id" TEXT,
    "original_message_id" TEXT NOT NULL,
    "reporter_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "message_body" TEXT NOT NULL,
    "message_kind" "ChatMessageKind" NOT NULL,
    "message_sent_at" TIMESTAMP(3) NOT NULL,
    "in_public_room" BOOLEAN NOT NULL,
    "reason" "ChatReportReason" NOT NULL,
    "status" "ChatReportStatus" NOT NULL DEFAULT 'OPEN',
    "note" TEXT,
    "resolved_by" TEXT,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_reports_message_id_idx" ON "chat_reports"("message_id");

-- CreateIndex
CREATE INDEX "chat_reports_status_created_at_idx" ON "chat_reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "chat_reports_author_id_idx" ON "chat_reports"("author_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_reports_original_message_id_reporter_id_key" ON "chat_reports"("original_message_id", "reporter_id");

-- AddForeignKey
ALTER TABLE "chat_reports" ADD CONSTRAINT "chat_reports_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_reports" ADD CONSTRAINT "chat_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_reports" ADD CONSTRAINT "chat_reports_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
