-- Limites de inventário padrão para consumíveis acumuláveis (só aplica se ainda estiver NULL, preservando ajustes manuais do admin)
UPDATE "shop_items" SET "max_owned" = 50 WHERE "id" = 'dice_pack' AND "max_owned" IS NULL;
UPDATE "shop_items" SET "max_owned" = 10 WHERE "id" = 'sands_of_time' AND "max_owned" IS NULL;
