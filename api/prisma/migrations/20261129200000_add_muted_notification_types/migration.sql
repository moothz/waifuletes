-- AlterTable
ALTER TABLE "users" ADD COLUMN     "muted_notification_types" "NotificationType"[] DEFAULT ARRAY[]::"NotificationType"[];
