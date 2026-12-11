import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 30000,
    hookTimeout: 30000,
    env: {
      // server.ts roda start() na importação quando NODE_ENV !== 'test'; o Vitest 5
      // não define NODE_ENV automaticamente, então fixamos aqui para as suítes.
      NODE_ENV: 'test',
      // Isola integrações externas para impedir que testes disparem avisos reais na Ravena/Telegram/Jardim.
      // Suítes que testam integração HTTP sobem mock local em 127.0.0.1:<porta> e sobrescrevem config.RAVENA_API_URL.
      RAVENA_API_URL: 'http://127.0.0.1:9',
      JARDIM_API_URL: 'http://127.0.0.1:9',
      TELEGRAM_BOT_TOKEN: 'test_bot_token_000000:fake_secret_for_vitest',
      TELEGRAM_CHAT_ID: '',
      COTA_BASE_DAILY_ZINTHOS: '21000',
      COTA_SOULMATE_TARGET_DAYS: '',
      COTA_PRICE_MULTIPLIER: '1',
      COTA_KEY_DIVORCE_BONUS: '',
      COTA_RARITY_DAYS: '50,65,80,100,210',
      COTA_DAYS_COMMON: '50',
      COTA_DAYS_UNCOMMON: '65',
      COTA_DAYS_RARE: '80',
      COTA_DAYS_EPIC: '100',
      COTA_DAYS_LEGENDARY: '210',
      RARITY_DIVORCE_VALUES: '50,150,350,700,1500',
      RARITY_KEY_DIVORCE_BONUS: '500,2000,5000,25000,75000',
    },
    // As suítes de integração compartilham o mesmo banco/API e várias chamam POST /admin/cleanup-test-data
    // no afterAll, que remove TODOS os usuários test_* — em paralelo, isso apagava dados de outras suítes
    // no meio da execução (falhas intermitentes com FK violada / 404). Arquivos rodam em sequência.
    fileParallelism: false,
    globalTeardown: ['./tests/helpers/globalTeardown.ts'],
  },
});
