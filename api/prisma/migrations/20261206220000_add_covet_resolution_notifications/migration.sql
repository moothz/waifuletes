-- AlterType
-- Notificações enviadas a quem cobiçou quando o dono vê (SEEN) ou ignora (IGNORED) a cobiçada
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'COVET_SEEN';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'COVET_IGNORED';