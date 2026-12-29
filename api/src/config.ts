import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { z } from 'zod';

// Load .env from workspace root or current directory
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

function envNumFallback(primary: string | undefined, legacy: string | undefined, fallback: number): number {
  const raw = primary?.trim() || legacy?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default('0.0.0.0'),
  API_KEY: z.string().optional(),
  API_KEYS: z.string().optional(),
  ADMIN_PASSWORD: z.string().default('admin123456'),

  DATABASE_URL: z.string().default('postgresql://waifu_user:change_me@localhost:5432/waifuletes_db'),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  CURRENCY_NAME: z.string().default('Kakera'),
  CURRENCY_EMOJI: z.string().default('💎'),
  DAILY_KAKERA_AMOUNT: z.coerce.number().default(300),
  DAILY_KAKERA_VARIANCE: z.coerce.number().default(150),
  // Bônus do diário por dia de sequência (dia 1 ao 15, CSV): % sobre a base e % da última taxa de hospedagem
  DAILY_STREAK_BONUS_PERCENTS: z.string().default('0,10,20,30,40,50,100,110,120,130,140,150,160,170,200'),
  DAILY_HOSTING_BONUS_PERCENTS: z.string().default('0,65,125,190,250,315,380,425,475,525,575,620,670,720,765'),

  COOLDOWN_ROLL_SECONDS: z.coerce.number().default(600), // 10 min
  COOLDOWN_CLAIM_SECONDS: z.coerce.number().default(7200), // Fallback legado (2 horas)
  COOLDOWN_CLAIM_SECONDS_COMMON: z.coerce.number().default(1800), // 30 min
  COOLDOWN_CLAIM_SECONDS_UNCOMMON: z.coerce.number().default(2700), // 45 min
  COOLDOWN_CLAIM_SECONDS_RARE: z.coerce.number().default(3600), // 60 min (1 hora)
  COOLDOWN_CLAIM_SECONDS_EPIC: z.coerce.number().default(5400), // 90 min (1h30min)
  COOLDOWN_CLAIM_SECONDS_LEGENDARY: z.coerce.number().default(21600), // 360 min (6 horas)
  COOLDOWN_DAILY_SECONDS: z.coerce.number().default(72000), // Fallback legado
  DAILY_RESET_HOUR_UTC: z.coerce.number().default(7), // 07:00 UTC = 04:00 BRT (Horário de Brasília)
  DAILY_RESET_MINUTE_UTC: z.coerce.number().default(0),
  CLAIM_LOCK_SECONDS: z.coerce.number().default(300), // 5 min
  // Piso anti-spam do roll do Waifinder web: intervalo mínimo entre rolls do
  // mesmo usuário (mutex Redis single-flight continua valendo; o piso só
  // segura o lock depois que o handler termina). 150ms mantém rajadas fora
  // sem travar lotes x3/x6/x9 como os 400ms antigos faziam.
  WAIFINDER_ROLL_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(2000).default(150),
  // TTL do lock single-flight do roll do Waifinder (teto de crash do handler;
  // o piso acima é quem define o intervalo real entre rolls bem-sucedidos).
  WAIFINDER_ROLL_LOCK_PX: z.coerce.number().int().min(200).max(10000).default(1000),
  // Janela (em dias) para re-cobiçar um personagem cujo dono ignorou a cobiçada (sugestão pediu 3 a 4 dias)
  COVET_IGNORED_RETRY_DAYS: z.coerce.number().min(1).default(4),

  ROLL_MAX_BASE: z.coerce.number().default(9),
  ROLL_REGEN_SECONDS: z.coerce.number().default(300), // 5 min
  ROLL_REGEN_ACCEL_FACTOR: z.coerce.number().default(20), // Dividido por 1000 (20 = 0.020)
  ROLL_LEGENDARY_CHANCE_CAP: z.coerce.number().default(80), // 0 a 10000 (80 = 0.80%, 1 = 0.01%, 10000 = 10%)
  WEEKLY_LEGENDARY_HARD_CAP: z.coerce.number().default(8), // Teto semanal de Lendárias obtidas por jogador no roll (8 = 0% de chance após a 8ª)
  // Pity semanal de roll (lendários solteiros e cotas)
  ROLL_LEGENDARY_PITY_STEP_PERCENT: z.coerce.number().min(0).max(500).default(50), // +50% por semana sem sortear lendário solteiro
  ROLL_LEGENDARY_PITY_MAX_WEEKS: z.coerce.number().int().min(0).max(52).default(4), // Máximo de 4 semanas (+200% = 3x)
  ROLL_LEGENDARY_PITY_CAP_PERCENT: z.coerce.number().min(0).max(10).default(2.0), // Teto máximo da chance de lendário com pity (2.0%)
  ROLL_PITY_INACTIVITY_DAYS: z.coerce.number().int().min(1).max(30).default(5), // Inativo >= 5 dias no reset semanal não ganha bônus
  ROLL_COTA_PITY_STEP_FREE_PERCENT: z.coerce.number().min(0).max(500).default(50), // +50% por cota por semana (solteiro)
  ROLL_COTA_PITY_STEP_MARRIED_PERCENT: z.coerce.number().min(0).max(500).default(75), // +75% por cota por semana (casado com o jogador)
  ROLL_COTA_PITY_MAX_WEEKS: z.coerce.number().int().min(0).max(52).default(4), // Máximo de 4 semanas de pity por cota
  ROLL_SCRAP_BONUS_FACTOR: z.coerce.number().default(0.3), // Bônus por rolls disponíveis (~15% do valor original de 2.0)
  ROLL_SCRAP_BONUS_CAP: z.coerce.number().default(150), // Teto máximo do bônus de rolls disponíveis
  // Faixa do sorteio aleatório da base de Zinthos do roll (inteiro inclusivo; 100–250 = base ×10)
  ROLL_SCRAP_MIN: z.coerce.number().int().min(0).default(100),
  ROLL_SCRAP_MAX: z.coerce.number().int().min(0).default(250),
  // Bônus fixo de Zinthos do roll por raridade sorteada (COMMON/UNCOMMON = 0)
  ROLL_RARITY_BONUS_RARE: z.coerce.number().int().min(0).default(35),
  ROLL_RARITY_BONUS_EPIC: z.coerce.number().int().min(0).default(100),
  ROLL_RARITY_BONUS_LEGENDARY: z.coerce.number().int().min(0).default(250),
  // Multiplica o % do streak do diário (DAILY_STREAK_BONUS_PERCENTS) no roll: 2 = dobro (dia 15 → 5,0x). 0 desativa.
  ROLL_STREAK_BONUS_FACTOR: z.coerce.number().min(0).default(2),
  // Pool diária de Zinthos via roll por jogador (ciclo 04:00, scrap + cristal). <= 0 desativa o teto.
  ROLL_DAILY_POOL: z.coerce.number().int().min(0).default(500000),
  ROLL_RANK_MAX_DIFFICULTY: z.coerce.number().default(7.0),
  ROLL_RANK_REF_CUTOFF: z.coerce.number().default(20000),
  ROLL_MARRIED_REFUND_CHANCE: z.coerce.number().min(0).max(1).default(0.75), // Chance de devolução do roll ao sortear casado de outro jogador
  ROLL_SOULMATE_BONUS_ROLLS: z.coerce.number().int().min(0).default(5), // Rolls grátis ganhos ao sortear próprio soulmate (sem gerar chave)
  // Chamada de Outrora (pós-reset Season 0 → Season 1): vazio = desligado até fixar a data da virada.
  // Pico default +1500% (16x de peso) por 20 dias, decaimento linear em 10 dias até 0%.
  CHAMADA_OUTRORA_START_ISO: z.string().default(''),
  CHAMADA_OUTRORA_PEAK_PERCENT: z.coerce.number().int().min(0).default(1500),
  CHAMADA_OUTRORA_FULL_DAYS: z.coerce.number().int().min(0).default(20),
  CHAMADA_OUTRORA_DECAY_DAYS: z.coerce.number().int().min(0).default(10),

  SOULMATE_KEYS_REQUIRED: z.coerce.number().default(10),
  // Fração do valor base da raridade que cada chave extra (2ª em diante) vale no ranking (0.75 = 75% do valor base)
  KEY_RANKING_BASE_FACTOR: z.coerce.number().min(0).max(5).default(0.75),
  // Bônus de ranking aplicado sobre o total do personagem (base + chaves extras) quando ele vira Soulmate (fração: 0.10 = +10%)
  SOULMATE_RANKING_BONUS_RATE: z.coerce.number().min(0).max(1).default(0.10),
  WISHLIST_MAX_ITEMS: z.coerce.number().default(1000).transform((val) => Math.max(val, 1000)),

  INTERNAL_BASE_URL: z.string().default('http://localhost:3000'),
  PUBLIC_BASE_URL: z.string().default('http://localhost:3000'),
  RAVENA_API_URL: z.string().default(process.env.RAVENA_API_URL || 'http://172.22.0.1:5001'),
  // Segredo compartilhado com a Ravena para as rotas internas /api/market/* (header X-Market-Secret).
  // Deve ter o MESMO valor de MARKET_API_SECRET no .env da Ravena; sem ele a Ravena recusa (503).
  MARKET_API_SECRET: z.string().optional(),
  JARDIM_API_URL: z.string().default(process.env.JARDIM_API_URL || 'http://172.22.0.1:3040'),

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined),
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,256}$/, {
        message: 'TELEGRAM_WEBHOOK_SECRET deve conter de 1 a 256 caracteres [A-Za-z0-9_-]',
      })
      .optional()
  ),
  TELEGRAM_WEBHOOK_ALLOW_UNSIGNED: z.preprocess(
    (val) => val === 'true' || val === true,
    z.boolean()
  ).default(false),

  // LLM principal (endpoint OpenAI-compatível). HYPERION_LLM_* segue como
  // fallback de compatibilidade para quem já tinha o .env antigo.
  LLM_URL: z.string().default(process.env.LLM_URL || process.env.HYPERION_LLM_URL || 'http://192.168.195.212:16001/v1'),
  // Sem valor padrão: segredos nunca ficam no código. Configure LLM_KEY no .env.
  LLM_KEY: z.string().default(process.env.LLM_KEY || process.env.HYPERION_LLM_KEY || ''),
  LLM_MODEL: z.string().default(process.env.LLM_MODEL || process.env.HYPERION_LLM_MODEL || 'gemma4:12b-uncensored'),
  LLM_FALLBACK_URL: z.string().default(process.env.LLM_FALLBACK_URL || process.env.HYPERION_LLM_FALLBACK_URL || 'https://lucia.ctg.ufsm.br/v1'),
  LLM_FALLBACK_KEY: z.string().default(process.env.LLM_FALLBACK_KEY || process.env.HYPERION_LLM_FALLBACK_KEY || 'ic6YUME9beTBTVQZDRoHPbCXqWr2lT'),
  LLM_FALLBACK_MODEL: z.string().default(process.env.LLM_FALLBACK_MODEL || process.env.HYPERION_LLM_FALLBACK_MODEL || 'gemma4'),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(5000).max(180000).default(
    envNumFallback(process.env.LLM_TIMEOUT_MS, process.env.HYPERION_LLM_TIMEOUT_MS, 60000)
  ),
  LLM_MAX_TOKENS: z.coerce.number().int().min(512).max(16384).default(
    envNumFallback(process.env.LLM_MAX_TOKENS, process.env.HYPERION_LLM_MAX_TOKENS, 4096)
  ),
  // Dossiê 360 da ravena (V2): GET /api/dossies/user/:id (basic auth).
  DOSSIER_API_URL: z.string().default(process.env.DOSSIER_API_URL || ''),
  DOSSIER_API_USER: z.string().default(process.env.DOSSIER_API_USER || ''),
  DOSSIER_API_PASS: z.string().default(process.env.DOSSIER_API_PASS || ''),
  // TTS Kokoro (V3): POST {url}/v1/audio/speech.
  // Vazio = sem TTS (botão 🔊 responde 503 e a mensagem segue só em texto).
  // Quem hospedar sem o Kokoro do Hyperion aponta KOKORO_TTS_URL para o próprio.
  KOKORO_TTS_URL: z.string().default(process.env.KOKORO_TTS_URL || ''),
  KOKORO_TTS_KEY: z.string().default(process.env.KOKORO_TTS_KEY || ''),
  // Janela de cancelamento: avaliação automática de sugestões só roda após este
  // delay do envio (default 10 min), para o usuário poder cancelar antes da
  // IA auto-aprovar. 0 = imediato (comportamento antigo).
  SUGGESTION_AI_EVALUATION_DELAY_MS: z.coerce.number().int().min(0).default(600_000),

  // Moderação assíncrona do texto livre (interest) dos classificados: o anúncio
  // publica na hora e a LLM avalia em background; se inadequado, mascara só a
  // descrição ('[Ajuste sua descrição!]') e avisa — o anúncio segue ativo.
  // Desligar (false) mantém o comportamento atual (publica sem checagem).
  LISTING_MODERATION_ENABLED: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : val),
    z
      .union([z.boolean(), z.string()])
      .transform((val) => val === true || val === 'true' || val === '1')
  ).default(true),
  LISTING_MODERATION_TIMEOUT_MS: z.coerce.number().int().min(5000).max(60000).default(30000),

  OMDB_API_KEY: z.string().default(process.env.OMDB_API_KEY || ''),
  TWITCH_CLIENT_ID: z.string().default(process.env.TWITCH_CLIENT_ID || ''),
  TWITCH_CLIENT_SECRET: z.string().default(process.env.TWITCH_CLIENT_SECRET || ''),

  MEDIA_DIR: z.string().default(
    process.env.MEDIA_DIR ||
      (fs.existsSync('/app/media') ? '/app/media' : path.resolve(process.cwd(), '../media'))
  ),
  CORS_ORIGINS: z.string().default('*'),
  ENABLE_SWAGGER: z.preprocess(
    (val) => val === 'true' || val === true || (process.env.NODE_ENV !== 'production' && val !== 'false'),
    z.boolean()
  ).default(process.env.NODE_ENV !== 'production'),

  // Configurações de API Externa e Catálogo Remoto
  EXTERNAL_USAGE_API: z.string().optional(),
  EXTERNAL_USAGE_API_KEYS: z.string().optional(),
  UPSTREAM_API_URL: z.string().optional(),
  UPSTREAM_API_KEY: z.string().optional(),
  REMOTE_MEDIA_BASE_URL: z.string().optional(),

  // Sincronização periódica de ranks do Mudae (scheduler interno da API)
  MUDAE_SYNC_ENABLED: z.preprocess(
    (val) => val !== 'false' && val !== false,
    z.boolean()
  ).default(true),
  MUDAE_SYNC_INTERVAL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  MUDAE_SYNC_MAX_PAGES: z.coerce.number().int().min(0).max(10000).default(5000),
  MUDAE_SYNC_MAX_TARGETED: z.coerce.number().int().min(0).max(5000).default(500),
  MUDAE_SYNC_UPDATE_RARITY: z.preprocess(
    (val) => val !== 'false' && val !== false,
    z.boolean()
  ).default(true),

  // Taxa de Hospedagem e Inatividade
  HOSTING_CONFISCO_PERMILLE: z.coerce.number().default(3000),
  HOSTING_TAXAS_INATIVAS: z.string().default('20,120,400,700,2000'),
  HOSTING_TAXAS_ATIVAS: z.string().default('1,3,8,15,40'),
  HOSTING_GRACE_HOURS: z.coerce.number().default(72),
  // Acréscimo diário COMPOSTO (exponencial) sobre a taxa de inatividade: multiplicador = (1 + pct/100) ** diasExtras (25 = base 1,25/dia).
  HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT: z.coerce.number().min(0).default(25),
  HOSTING_INACTIVE_MAX_MULTIPLIER: z.coerce.number().min(1).default(30),
  // Soulmate paga a taxa do Lendário x este fator, qualquer que seja a raridade
  HOSTING_SOULMATE_MULTIPLIER: z.coerce.number().min(0).default(1.3),
  // Taxa de Sobrelotação: haréns acima deste limite pagam percentual extra POR personagem excedente sobre o total da taxa
  HOSTING_OVERLOAD_THRESHOLD: z.coerce.number().int().min(1).default(500),
  HOSTING_OVERLOAD_PERCENT_PER_WAIFU: z.coerce.number().min(0).default(0.8),

  // Cotas de Mercado e Soulmate
  COTA_BASE_DAILY_ZINTHOS: z.coerce.number().default(21000),
  // Meta opcional de dias para fechar 0 → Soulmate (10 chaves) de um personagem médio (mediana 50% do rank),
  // antes de inflação/escassez (CSV: COMMON,UNCOMMON,RARE,EPIC,LEGENDARY). Quando definida, substitui COTA_RARITY_DAYS/COTA_DAYS_*.
  COTA_SOULMATE_TARGET_DAYS: z.string().optional(),
  // Multiplicador global sazonal aplicado à base de preços de cotas e Soulmate (1.0 = padrão; não altera divórcio comum).
  COTA_PRICE_MULTIPLIER: z.coerce.number().positive().default(1.0),
  // Bônus por chave usado no piso de cotas e divórcio Soulmate (CSV opcional; quando omitido usa RARITY_KEY_DIVORCE_BONUS).
  COTA_KEY_DIVORCE_BONUS: z.string().optional(),
  COTA_RARITY_DAYS: z.string().default('50,65,80,100,210'),
  COTA_DAYS_COMMON: z.coerce.number().optional(),
  COTA_DAYS_UNCOMMON: z.coerce.number().optional(),
  COTA_DAYS_RARE: z.coerce.number().optional(),
  COTA_DAYS_EPIC: z.coerce.number().optional(),
  COTA_DAYS_LEGENDARY: z.coerce.number().optional(),
  // Valores base de divórcio comum e bônus por chave por raridade (CSV: COMMON,UNCOMMON,RARE,EPIC,LEGENDARY)
  RARITY_DIVORCE_VALUES: z.string().default('50,150,350,700,1500'),
  RARITY_KEY_DIVORCE_BONUS: z.string().default('500,2000,5000,25000,75000'),
  COTA_MARRIED_PROGRESSION_WEIGHTS: z.string().default('0.35,0.40,0.50,0.55,0.65,0.75,0.85,0.95,1.00'),
  COTA_INFLATION_ALPHA: z.coerce.number().min(0).default(0.25),
  COTA_SCARCITY_BETAS: z.string().default('1.0,1.0,1.5,1.5,2.5'),
  // Multiplicadores de peso no roll por quantidade de cotas (1,2,3 cotas) por raridade
  COTA_ROLL_MULT_COMMON: z.string().default('4,10,25'),
  COTA_ROLL_MULT_UNCOMMON: z.string().default('4,10,25'),
  COTA_ROLL_MULT_RARE: z.string().default('4,10,22'),
  COTA_ROLL_MULT_EPIC: z.string().default('8,20,42'),
  COTA_ROLL_MULT_LEGENDARY: z.string().default('10,30,60'),
  // Fator extra sobre o multiplicador de cota quando o personagem já está casado com o rolador
  // (harém dele) — facilita farmar chaves para soulmate. 1 = sem buff; 2 = dobro.
  COTA_ROLL_MARRIED_MULT: z.coerce.number().positive().default(2),
  COTA_HAREM_EXTRA_KEY_SURCHARGE_PERCENT: z.coerce.number().min(0).default(0.5),
  // Limite máximo de fotos por personagem mítico
  MYTHIC_MAX_PHOTOS: z.coerce.number().int().min(1).max(100).default(30),
  // Teto definitivo (sem expiração) de likes que UMA conta pode dar em UM personagem.
  // Complementa o limite por IP (MAX_LIKES_PER_IP) para manter os likes orgânicos:
  // cada conta contribui no máximo N likes por personagem, além do 1 like/dia até as 04:00.
  // Valor 1 = cada conta curte cada personagem uma única vez na vida.
  LIKE_USER_CHARACTER_LIFETIME_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
  RANK_MULTIPLIER_MAX: z.coerce.number().min(1).default(5.0),
  DIVORCE_PAYOUT_MULTIPLIER: z.coerce.number().min(0.1).default(1.0),
  // Compensação ao dono quando uma denúncia de remoção é aprovada (múltiplo do valor cheio do divórcio)
  // Comum, Incomum e Raro
  REPORT_REMOVAL_COMPENSATION_MULTIPLIER: z.coerce.number().min(0).default(20),
  REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER: z.coerce.number().min(0).default(30),
  // Épico e Lendário
  REPORT_REMOVAL_COMPENSATION_MULTIPLIER_HIGH: z.coerce.number().min(0).default(15),
  REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER_HIGH: z.coerce.number().min(0).default(20),
  // Taxa de reembolso de cotas compradas quando um personagem é removido por denúncia (1.05 = +5% de bônus)
  REPORT_REMOVAL_INVESTMENT_REFUND_RATE: z.coerce.number().min(0).default(1.05),

  // Flags dos Classificados (Mercado)
  MARKET_ALLOW_RUNAS_OFFER: z.preprocess(
    (val) => val === 'true' || val === true,
    z.boolean()
  ).default(false),
  MARKET_ALLOW_FARM_ITEMS_OFFER: z.preprocess(
    (val) => val === 'true' || val === true,
    z.boolean()
  ).default(false),
});

export const config = envSchema.parse(process.env);

/**
 * Headers para chamadas às rotas internas de mercado da Ravena (/api/market/*).
 */
export function ravenaMarketHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    ...(config.MARKET_API_SECRET ? { 'X-Market-Secret': config.MARKET_API_SECRET } : {}),
  };
}

const rawKeys = config.API_KEYS || config.API_KEY || '';
export const apiKeys = rawKeys
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

const rawExternalKeys = config.EXTERNAL_USAGE_API || config.EXTERNAL_USAGE_API_KEYS || '';
export const externalApiKeys = rawExternalKeys
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

if (process.env.NODE_ENV === 'production') {
  if (apiKeys.length === 0 || apiKeys.every((k) => k.length < 16)) {
    console.warn('⚠️ AVISO DE SEGURANÇA: Chaves de API ausentes ou muito curtas em ambiente de produção!');
  }
}

/**
 * Retorna a fração decimal correspondente ao cap máximo de chance de Lendários no roll (0.0 a 1.0).
 * Escala configurável de 0 a 10000:
 * - 0: Desativado (1.0 = 100%)
 * - 1 a 100: interpreta 1 = 0.01% (ex: 80 = 0.80% = 0.008)
 * - 101 a 10000: interpreta escala onde 10000 = 10% (ex: 800 = 0.80% = 0.008, 10000 = 10% = 0.10)
 */
export function getLegendaryChanceCap(): number {
  const val = config.ROLL_LEGENDARY_CHANCE_CAP;
  if (!val || val <= 0) return 1.0;
  let percent: number;
  if (val <= 100) {
    percent = val * 0.01;
  } else if (val <= 10000) {
    percent = val / 1000;
  } else {
    percent = 10.0;
  }
  return Math.min(0.10, Math.max(0.0001, percent / 100));
}

import { Rarity } from '@prisma/client';

export interface HostingRates {
  [key: string]: number;
  COMMON: number;
  UNCOMMON: number;
  RARE: number;
  EPIC: number;
  LEGENDARY: number;
}

/**
 * Converte a string CSV de taxas (COMMON,UNCOMMON,RARE,EPIC,LEGENDARY) em um objeto tipado
 */
export function parseHostingRates(csv: string, defaultRates: HostingRates): HostingRates {
  if (!csv || typeof csv !== 'string') return defaultRates;
  const parts = csv.split(',').map((p) => parseInt(p.trim(), 10));
  if (parts.length < 5 || parts.some((n) => isNaN(n) || n < 0)) {
    return defaultRates;
  }
  return {
    COMMON: parts[0],
    UNCOMMON: parts[1],
    RARE: parts[2],
    EPIC: parts[3],
    LEGENDARY: parts[4],
  };
}

export const activeHostingRates = parseHostingRates(config.HOSTING_TAXAS_ATIVAS, {
  COMMON: 1,
  UNCOMMON: 3,
  RARE: 8,
  EPIC: 15,
  LEGENDARY: 40,
});

export const inactiveHostingRates = parseHostingRates(config.HOSTING_TAXAS_INATIVAS, {
  COMMON: 20,
  UNCOMMON: 120,
  RARE: 400,
  EPIC: 700,
  LEGENDARY: 2000,
});

export interface RarityDays {
  [key: string]: number;
  COMMON: number;
  UNCOMMON: number;
  RARE: number;
  EPIC: number;
  LEGENDARY: number;
}

/** Dias da sequência do diário (o bônus para de crescer no último). */
export const DAILY_STREAK_DAYS = 15;

/**
 * Converte o CSV de percentuais do diário em { dia: % } (dias 1 a DAILY_STREAK_DAYS).
 * CSV inválido (tamanho errado ou valor negativo) cai no padrão.
 */
export function parseDailyPercents(csv: string, fallback: number[]): Record<number, number> {
  const parts = String(csv || '').split(',').map((p) => Number(p.trim()));
  const valid = parts.length === DAILY_STREAK_DAYS && parts.every((n) => Number.isFinite(n) && n >= 0);
  const values = valid ? parts : fallback;
  return Object.fromEntries(values.map((v, i) => [i + 1, v]));
}

export const DEFAULT_DAILY_STREAK_BONUS_PERCENTS = [0, 10, 20, 30, 40, 50, 100, 110, 120, 130, 140, 150, 160, 170, 200];
export const DEFAULT_DAILY_HOSTING_BONUS_PERCENTS = [0, 65, 125, 190, 250, 315, 380, 425, 475, 525, 575, 620, 670, 720, 765];

export function parseRarityDays(csv: string, defaultDays: RarityDays): RarityDays {
  if (!csv || typeof csv !== 'string') return defaultDays;
  const parts = csv.split(',').map((p) => parseInt(p.trim(), 10));
  if (parts.length < 5 || parts.some((n) => isNaN(n) || n < 0)) {
    return defaultDays;
  }
  return {
    COMMON: parts[0],
    UNCOMMON: parts[1],
    RARE: parts[2],
    EPIC: parts[3],
    LEGENDARY: parts[4],
  };
}

const defaultCotaRarityDays: RarityDays = {
  COMMON: 50,
  UNCOMMON: 65,
  RARE: 80,
  EPIC: 100,
  LEGENDARY: 210,
};

const defaultMarriedProgressionWeights: number[] = [
  0.35, 0.40, 0.50, 0.55, 0.65, 0.75, 0.85, 0.95, 1.00,
];

export function parseMarriedProgressionWeights(
  csv: string,
  defaultWeights: number[] = defaultMarriedProgressionWeights
): number[] {
  if (!csv || typeof csv !== 'string') return defaultWeights;
  const parts = csv.split(',').map((p) => parseFloat(p.trim()));
  if (parts.length < 9 || parts.some((n) => isNaN(n) || n <= 0)) {
    return defaultWeights;
  }
  return parts.slice(0, 9);
}

const defaultRarityDivorceValues: Record<Rarity, number> = {
  COMMON: 50,
  UNCOMMON: 150,
  RARE: 350,
  EPIC: 700,
  LEGENDARY: 1500,
};

const defaultRarityKeyDivorceBonus: Record<Rarity, number> = {
  COMMON: 500,
  UNCOMMON: 2000,
  RARE: 5000,
  EPIC: 25000,
  LEGENDARY: 75000,
};

export function parseRarityNumbers(
  csv: string | undefined,
  fallback: Record<Rarity, number>,
  allowZero: boolean = false
): Record<Rarity, number> {
  if (!csv || typeof csv !== 'string') return fallback;
  const parts = csv.split(',').map((p) => parseFloat(p.trim()));
  if (parts.length < 5 || parts.slice(0, 5).some((n) => !Number.isFinite(n) || (allowZero ? n < 0 : n <= 0))) {
    return fallback;
  }
  return {
    COMMON: parts[0],
    UNCOMMON: parts[1],
    RARE: parts[2],
    EPIC: parts[3],
    LEGENDARY: parts[4],
  };
}

export function parseOptionalRarityNumbers(csv: string | undefined): Record<Rarity, number> | null {
  if (!csv || typeof csv !== 'string' || !csv.trim()) return null;
  const parts = csv.split(',').map((p) => parseFloat(p.trim()));
  if (parts.length < 5 || parts.slice(0, 5).some((n) => !Number.isFinite(n) || n <= 0)) {
    return null;
  }
  return {
    COMMON: parts[0],
    UNCOMMON: parts[1],
    RARE: parts[2],
    EPIC: parts[3],
    LEGENDARY: parts[4],
  };
}

/**
 * Converte metas de dias para fechar 0 → Soulmate (10 chaves) de um personagem médio (mediana 50% do rank,
 * antes de inflação/escassez) em dias-base de 4 cotas por raridade.
 */
export function computeSoulmateTargetRarityDays(params: {
  targetDays: Record<Rarity, number>;
  baseDailyZinthos: number;
  marriedWeights: number[];
  rankMultiplierMax: number;
  rankMultiplierExponent?: number;
  soulmateKeysRequired: number;
  rarityDivorceValues: Record<Rarity, number>;
  rarityKeyDivorceBonus: Record<Rarity, number>;
}): Record<Rarity, number> {
  const exponent = params.rankMultiplierExponent ?? 3;
  const medianRankMult = 1.0 + (params.rankMultiplierMax - 1.0) * Math.pow(0.5, exponent);
  const evolutionCount = Math.max(0, Math.min(params.soulmateKeysRequired - 1, params.marriedWeights.length));
  let totalWeight = 1.0;
  for (let i = 0; i < evolutionCount; i++) {
    totalWeight += params.marriedWeights[i] ?? 1.0;
  }

  const rarities: Rarity[] = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];
  const out = {} as Record<Rarity, number>;
  for (const r of rarities) {
    const target4cMedian = (params.targetDays[r] * params.baseDailyZinthos) / totalWeight;
    const keyPart = (params.rarityDivorceValues[r] + params.soulmateKeysRequired * params.rarityKeyDivorceBonus[r]) * medianRankMult;
    const soulmateBase = Math.max(1000, Math.round(target4cMedian - keyPart));
    out[r] = Number((soulmateBase / params.baseDailyZinthos).toFixed(4));
  }
  return out;
}

export const marriedProgressionWeights: number[] = parseMarriedProgressionWeights(
  config.COTA_MARRIED_PROGRESSION_WEIGHTS,
  defaultMarriedProgressionWeights
);

const rawRarityDivorceValues = parseRarityNumbers(config.RARITY_DIVORCE_VALUES, defaultRarityDivorceValues);
const rawRarityKeyDivorceBonus = parseRarityNumbers(config.RARITY_KEY_DIVORCE_BONUS, defaultRarityKeyDivorceBonus);
const rawCotaKeyDivorceBonus = parseOptionalRarityNumbers(config.COTA_KEY_DIVORCE_BONUS) ?? rawRarityKeyDivorceBonus;
const soulmateTargetDays = parseOptionalRarityNumbers(config.COTA_SOULMATE_TARGET_DAYS);
const baseDays = parseRarityDays(config.COTA_RARITY_DAYS, defaultCotaRarityDays);

const rawCotaRarityDays: Record<Rarity, number> = soulmateTargetDays
  ? computeSoulmateTargetRarityDays({
      targetDays: soulmateTargetDays,
      baseDailyZinthos: config.COTA_BASE_DAILY_ZINTHOS,
      marriedWeights: marriedProgressionWeights,
      rankMultiplierMax: config.RANK_MULTIPLIER_MAX,
      soulmateKeysRequired: config.SOULMATE_KEYS_REQUIRED,
      rarityDivorceValues: rawRarityDivorceValues,
      rarityKeyDivorceBonus: rawCotaKeyDivorceBonus,
    })
  : {
      COMMON: config.COTA_DAYS_COMMON ?? baseDays.COMMON,
      UNCOMMON: config.COTA_DAYS_UNCOMMON ?? baseDays.UNCOMMON,
      RARE: config.COTA_DAYS_RARE ?? baseDays.RARE,
      EPIC: config.COTA_DAYS_EPIC ?? baseDays.EPIC,
      LEGENDARY: config.COTA_DAYS_LEGENDARY ?? baseDays.LEGENDARY,
    };

const priceMult = config.COTA_PRICE_MULTIPLIER;

export const cotaRarityDays: Record<Rarity, number> = {
  COMMON: priceMult === 1 ? rawCotaRarityDays.COMMON : Number((rawCotaRarityDays.COMMON * priceMult).toFixed(4)),
  UNCOMMON: priceMult === 1 ? rawCotaRarityDays.UNCOMMON : Number((rawCotaRarityDays.UNCOMMON * priceMult).toFixed(4)),
  RARE: priceMult === 1 ? rawCotaRarityDays.RARE : Number((rawCotaRarityDays.RARE * priceMult).toFixed(4)),
  EPIC: priceMult === 1 ? rawCotaRarityDays.EPIC : Number((rawCotaRarityDays.EPIC * priceMult).toFixed(4)),
  LEGENDARY: priceMult === 1 ? rawCotaRarityDays.LEGENDARY : Number((rawCotaRarityDays.LEGENDARY * priceMult).toFixed(4)),
};

// Divórcio comum (1–9 chaves) permanece desacoplado de COTA_PRICE_MULTIPLIER para não distorcer recompensas de divórcio.
export const rarityDivorceValues: Record<Rarity, number> = rawRarityDivorceValues;

export const rarityKeyDivorceBonus: Record<Rarity, number> = rawRarityKeyDivorceBonus;

// Bônus por chave usado no piso de cotas e divórcio Soulmate (escala junto com COTA_PRICE_MULTIPLIER).
export const cotaKeyDivorceBonus: Record<Rarity, number> = {
  COMMON: Math.max(1, Math.round(rawCotaKeyDivorceBonus.COMMON * priceMult)),
  UNCOMMON: Math.max(1, Math.round(rawCotaKeyDivorceBonus.UNCOMMON * priceMult)),
  RARE: Math.max(1, Math.round(rawCotaKeyDivorceBonus.RARE * priceMult)),
  EPIC: Math.max(1, Math.round(rawCotaKeyDivorceBonus.EPIC * priceMult)),
  LEGENDARY: Math.max(1, Math.round(rawCotaKeyDivorceBonus.LEGENDARY * priceMult)),
};

export function parseScarcityBetas(csv: string): Record<Rarity, number> {
  const defaults: Record<Rarity, number> = {
    COMMON: 1.0,
    UNCOMMON: 1.0,
    RARE: 1.5,
    EPIC: 1.5,
    LEGENDARY: 2.5,
  };
  if (!csv || typeof csv !== 'string') return defaults;
  const parts = csv.split(',').map((p) => parseFloat(p.trim()));
  if (parts.length < 5 || parts.some((n) => isNaN(n) || n < 0)) {
    return defaults;
  }
  return {
    COMMON: parts[0],
    UNCOMMON: parts[1],
    RARE: parts[2],
    EPIC: parts[3],
    LEGENDARY: parts[4],
  };
}

export const cotaScarcityBetas: Record<Rarity, number> = parseScarcityBetas(config.COTA_SCARCITY_BETAS);

export function parseCotaRollMultipliers(
  csv: string,
  fallback: [number, number, number]
): [number, number, number] {
  if (!csv || typeof csv !== 'string') return fallback;
  const parts = csv.split(',').map((p) => parseFloat(p.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n) || n <= 0)) {
    return fallback;
  }
  return [parts[0], parts[1], parts[2]];
}

export const cotaRollMultipliers: Record<Rarity, [number, number, number]> = {
  COMMON: parseCotaRollMultipliers(config.COTA_ROLL_MULT_COMMON, [4, 10, 25]),
  UNCOMMON: parseCotaRollMultipliers(config.COTA_ROLL_MULT_UNCOMMON, [4, 10, 25]),
  RARE: parseCotaRollMultipliers(config.COTA_ROLL_MULT_RARE, [4, 10, 22]),
  EPIC: parseCotaRollMultipliers(config.COTA_ROLL_MULT_EPIC, [8, 20, 42]),
  LEGENDARY: parseCotaRollMultipliers(config.COTA_ROLL_MULT_LEGENDARY, [10, 30, 60]),
};

export type Config = typeof config;
