import { performance } from 'node:perf_hooks';
import { config, activeHostingRates, inactiveHostingRates, cotaRollMultipliers } from '../config.js';
import {
  RARITY_BASE_WEIGHTS,
  KAKERA_CRYSTAL_BASE,
  KAKERA_CRYSTAL_KEY_BONUS,
  RANK_MULTIPLIER_MAX,
  RANK_MULTIPLIER_EXPONENT,
  RARITY_DIVORCE_VALUES,
  RARITY_KEY_DIVORCE_BONUS,
  SOULMATE_KEY_DIVORCE_BONUS,
  SOULMATE_DIVORCE_VALUES,
  SOULMATE_KEY_KAKERA_BONUS,
  KEY_KAKERA_BONUS,
  DIVORCE_PENALTY_RATE,
  DAILY_DIVORCE_TIER_RATES,
  DAILY_DIVORCE_MIN_RATE,
  MARRIED_KEY_PROGRESSION_WEIGHTS,
} from './rarityCalculator.js';
import { RARITY_CLAIM_COOLDOWNS, RARITY_DAILY_MARRY_LIMITS, RARITY_DAILY_TRADE_LIMITS } from '../services/CooldownService.js';
import {
  BASE_DAILY_ZINTHOS,
  RARITY_DAYS,
  BASE_MONEY_SUPPLY,
  INFLATION_ALPHA,
  SCARCITY_BETA,
  COMPETITOR_INVESTMENT_REFUND_RATE,
} from '../services/MarketInvestmentService.js';
import { MARKET_SELLER_NET_RATE } from '../services/MarketService.js';
import {
  DAILY_STREAK_MAX_DAYS,
  DAILY_STREAK_BONUS_PERCENT,
  DAILY_MIN_BASE_AMOUNT,
  WISHLIST_DAILY_BONUS_DIVISOR,
  WISHLIST_DAILY_MULTIPLIER_CAP,
  DAILY_HOSTING_BONUS_PERCENT,
  DAILY_STREAK_MISS_PENALTY,
} from '../services/KakeraService.js';
import {
  SHOP_BACKGROUND_PRICES,
  SHOP_BORDER_STYLE_PRICES,
  SHOP_BORDER_COLOR_PRICES,
  SHOP_BORDER_GLOW_PRICES,
  SHOP_CONSUMABLE_DEFAULTS,
} from './shopCatalogSeed.js';

/**
 * Parâmetros de balanceamento da economia de Zinthos para o painel da Ravena (GET /internal/economy/params).
 * O painel lê a rota de hora em hora e anota sozinho uma "mudança de balanceamento" quando algum valor muda.
 *
 * Chave: `<grupo>.<NOME>` e, para objetos e arrays, `<grupo>.<NOME>.<CHAVE>` / `<grupo>.<NOME>.<índice>`.
 * Valores de env (config.ts) entram com o valor efetivo (já com default e parse). `null` no código
 * (ex.: raridade sem limite diário) vira a string `"none"`. Nada de segredo, URL ou dado de jogador.
 *
 * Constante nova nos arquivos de origem precisa entrar aqui ou na lista de ignoradas de
 * tests/economy_params.test.ts (o teste de guarda falha caso contrário).
 */

export const ECONOMY_PARAMS_SCHEMA_VERSION = 1;

export type EconomyParamValue = number | string | boolean;

type Source = number | string | boolean | null | readonly Source[] | { readonly [key: string]: Source };

/** Momento (ms) em que o processo subiu. */
export const PROCESS_STARTED_AT = Math.round(performance.timeOrigin);

const GROUPS: Record<string, Record<string, Source>> = {
  roll: {
    RARITY_BASE_WEIGHTS,
    KAKERA_CRYSTAL_BASE,
    KAKERA_CRYSTAL_KEY_BONUS,
    ROLL_MAX_BASE: config.ROLL_MAX_BASE,
    ROLL_REGEN_SECONDS: config.ROLL_REGEN_SECONDS,
    ROLL_REGEN_ACCEL_FACTOR: config.ROLL_REGEN_ACCEL_FACTOR,
    ROLL_LEGENDARY_CHANCE_CAP: config.ROLL_LEGENDARY_CHANCE_CAP,
    WEEKLY_LEGENDARY_HARD_CAP: config.WEEKLY_LEGENDARY_HARD_CAP,
    ROLL_LEGENDARY_PITY_STEP_PERCENT: config.ROLL_LEGENDARY_PITY_STEP_PERCENT,
    ROLL_LEGENDARY_PITY_MAX_WEEKS: config.ROLL_LEGENDARY_PITY_MAX_WEEKS,
    ROLL_LEGENDARY_PITY_CAP_PERCENT: config.ROLL_LEGENDARY_PITY_CAP_PERCENT,
    ROLL_PITY_INACTIVITY_DAYS: config.ROLL_PITY_INACTIVITY_DAYS,
    ROLL_COTA_PITY_STEP_FREE_PERCENT: config.ROLL_COTA_PITY_STEP_FREE_PERCENT,
    ROLL_COTA_PITY_STEP_MARRIED_PERCENT: config.ROLL_COTA_PITY_STEP_MARRIED_PERCENT,
    ROLL_COTA_PITY_MAX_WEEKS: config.ROLL_COTA_PITY_MAX_WEEKS,
    COOLDOWN_ROLL_SECONDS: config.COOLDOWN_ROLL_SECONDS,
    ROLL_SCRAP_BONUS_FACTOR: config.ROLL_SCRAP_BONUS_FACTOR,
    ROLL_SCRAP_BONUS_CAP: config.ROLL_SCRAP_BONUS_CAP,
    ROLL_SCRAP_MIN: config.ROLL_SCRAP_MIN,
    ROLL_SCRAP_MAX: config.ROLL_SCRAP_MAX,
    ROLL_RARITY_BONUS_RARE: config.ROLL_RARITY_BONUS_RARE,
    ROLL_RARITY_BONUS_EPIC: config.ROLL_RARITY_BONUS_EPIC,
    ROLL_RARITY_BONUS_LEGENDARY: config.ROLL_RARITY_BONUS_LEGENDARY,
    ROLL_STREAK_BONUS_FACTOR: config.ROLL_STREAK_BONUS_FACTOR,
    ROLL_DAILY_POOL: config.ROLL_DAILY_POOL,
    ROLL_RANK_MAX_DIFFICULTY: config.ROLL_RANK_MAX_DIFFICULTY,
    ROLL_RANK_REF_CUTOFF: config.ROLL_RANK_REF_CUTOFF,
    ROLL_MARRIED_REFUND_CHANCE: config.ROLL_MARRIED_REFUND_CHANCE,
    ROLL_SOULMATE_BONUS_ROLLS: config.ROLL_SOULMATE_BONUS_ROLLS,
    CHAMADA_OUTRORA_START_ISO: config.CHAMADA_OUTRORA_START_ISO,
    CHAMADA_OUTRORA_PEAK_PERCENT: config.CHAMADA_OUTRORA_PEAK_PERCENT,
    CHAMADA_OUTRORA_FULL_DAYS: config.CHAMADA_OUTRORA_FULL_DAYS,
    CHAMADA_OUTRORA_DECAY_DAYS: config.CHAMADA_OUTRORA_DECAY_DAYS,
    COTA_ROLL_MULT_COMMON: cotaRollMultipliers.COMMON,
    COTA_ROLL_MULT_UNCOMMON: cotaRollMultipliers.UNCOMMON,
    COTA_ROLL_MULT_RARE: cotaRollMultipliers.RARE,
    COTA_ROLL_MULT_EPIC: cotaRollMultipliers.EPIC,
    COTA_ROLL_MULT_LEGENDARY: cotaRollMultipliers.LEGENDARY,
    COTA_ROLL_MARRIED_MULT: config.COTA_ROLL_MARRIED_MULT,
  },
  claim: {
    RARITY_CLAIM_COOLDOWNS,
    COOLDOWN_CLAIM_SECONDS: config.COOLDOWN_CLAIM_SECONDS,
    CLAIM_LOCK_SECONDS: config.CLAIM_LOCK_SECONDS,
    SOULMATE_KEYS_REQUIRED: config.SOULMATE_KEYS_REQUIRED,
    WISHLIST_MAX_ITEMS: config.WISHLIST_MAX_ITEMS,
    COTA_INFLATION_ALPHA: config.COTA_INFLATION_ALPHA,
    COTA_SCARCITY_BETAS: config.COTA_SCARCITY_BETAS,
  },
  daily: {
    DAILY_KAKERA_AMOUNT: config.DAILY_KAKERA_AMOUNT,
    DAILY_KAKERA_VARIANCE: config.DAILY_KAKERA_VARIANCE,
    DAILY_RESET_HOUR_UTC: config.DAILY_RESET_HOUR_UTC,
    DAILY_RESET_MINUTE_UTC: config.DAILY_RESET_MINUTE_UTC,
    COOLDOWN_DAILY_SECONDS: config.COOLDOWN_DAILY_SECONDS,
    DAILY_STREAK_MAX_DAYS,
    DAILY_STREAK_BONUS_PERCENT,
    DAILY_MIN_BASE_AMOUNT,
    WISHLIST_DAILY_BONUS_DIVISOR,
    WISHLIST_DAILY_MULTIPLIER_CAP,
    DAILY_HOSTING_BONUS_PERCENT,
    DAILY_STREAK_MISS_PENALTY,
  },
  limits: {
    RARITY_DAILY_MARRY_LIMITS,
    RARITY_DAILY_TRADE_LIMITS,
  },
  divorce: {
    RARITY_DIVORCE_VALUES,
    RARITY_KEY_DIVORCE_BONUS,
    SOULMATE_KEY_DIVORCE_BONUS,
    SOULMATE_DIVORCE_VALUES,
    SOULMATE_KEY_KAKERA_BONUS,
    KEY_KAKERA_BONUS,
    DIVORCE_PENALTY_RATE,
    DAILY_DIVORCE_TIER_RATES,
    DAILY_DIVORCE_MIN_RATE,
    RANK_MULTIPLIER_MAX,
    RANK_MULTIPLIER_EXPONENT,
    DIVORCE_PAYOUT_MULTIPLIER: config.DIVORCE_PAYOUT_MULTIPLIER,
    REPORT_REMOVAL_COMPENSATION_MULTIPLIER: config.REPORT_REMOVAL_COMPENSATION_MULTIPLIER,
    REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER: config.REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER,
    REPORT_REMOVAL_COMPENSATION_MULTIPLIER_HIGH: config.REPORT_REMOVAL_COMPENSATION_MULTIPLIER_HIGH,
    REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER_HIGH: config.REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER_HIGH,
    REPORT_REMOVAL_INVESTMENT_REFUND_RATE: config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE,
  },
  market: {
    BASE_DAILY_ZINTHOS,
    RARITY_DAYS,
    COTA_PRICE_MULTIPLIER: config.COTA_PRICE_MULTIPLIER,
    BASE_MONEY_SUPPLY,
    INFLATION_ALPHA,
    SCARCITY_BETA,
    MARRIED_KEY_PROGRESSION_WEIGHTS,
    COMPETITOR_INVESTMENT_REFUND_RATE,
    MARKET_SELLER_NET_RATE,
    COTA_HAREM_EXTRA_KEY_SURCHARGE_PERCENT: config.COTA_HAREM_EXTRA_KEY_SURCHARGE_PERCENT,
    MARKET_ALLOW_RUNAS_OFFER: config.MARKET_ALLOW_RUNAS_OFFER,
    MARKET_ALLOW_FARM_ITEMS_OFFER: config.MARKET_ALLOW_FARM_ITEMS_OFFER,
  },
  hosting: {
    HOSTING_CONFISCO_PERMILLE: config.HOSTING_CONFISCO_PERMILLE,
    HOSTING_GRACE_HOURS: config.HOSTING_GRACE_HOURS,
    HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT: config.HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT,
    HOSTING_INACTIVE_MAX_MULTIPLIER: config.HOSTING_INACTIVE_MAX_MULTIPLIER,
    HOSTING_SOULMATE_MULTIPLIER: config.HOSTING_SOULMATE_MULTIPLIER,
    HOSTING_OVERLOAD_THRESHOLD: config.HOSTING_OVERLOAD_THRESHOLD,
    HOSTING_OVERLOAD_PERCENT_PER_WAIFU: config.HOSTING_OVERLOAD_PERCENT_PER_WAIFU,
    // Taxas efetivas (CSV do env já convertido; CSV inválido cai no padrão de config.ts).
    HOSTING_TAXAS_ATIVAS: activeHostingRates,
    HOSTING_TAXAS_INATIVAS: inactiveHostingRates,
  },
  shop: {
    SHOP_BACKGROUND_PRICES,
    SHOP_BORDER_STYLE_PRICES,
    SHOP_BORDER_COLOR_PRICES,
    SHOP_BORDER_GLOW_PRICES,
    SHOP_CONSUMABLE_DEFAULTS,
  },
};

function flatten(prefix: string, value: Source, out: Record<string, EconomyParamValue>): void {
  if (value === null) {
    out[prefix] = 'none';
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => flatten(`${prefix}.${i}`, v, out));
  } else if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as { readonly [key: string]: Source })) flatten(`${prefix}.${k}`, v, out);
  } else {
    out[prefix] = value as EconomyParamValue;
  }
}

/** Mapa plano e ordenado por chave com todos os parâmetros de balanceamento. */
export function buildEconomyParams(): Record<string, EconomyParamValue> {
  const flat: Record<string, EconomyParamValue> = {};
  for (const [group, entries] of Object.entries(GROUPS)) {
    for (const [name, value] of Object.entries(entries)) flatten(`${group}.${name}`, value, flat);
  }
  const sorted: Record<string, EconomyParamValue> = {};
  for (const key of Object.keys(flat).sort()) sorted[key] = flat[key];
  return sorted;
}

export interface EconomyParamsResponse {
  currency: 'zinthos';
  schemaVersion: number;
  generatedAt: number;
  startedAt: number;
  version: string | null;
  params: Record<string, EconomyParamValue>;
}

export function getEconomyParams(now: number = Date.now()): EconomyParamsResponse {
  return {
    currency: 'zinthos',
    schemaVersion: ECONOMY_PARAMS_SCHEMA_VERSION,
    generatedAt: now,
    startedAt: PROCESS_STARTED_AT,
    version: process.env.GIT_SHA || process.env.APP_VERSION || null,
    params: buildEconomyParams(),
  };
}
