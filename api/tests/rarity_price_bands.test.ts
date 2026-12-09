/**
 * 🛡️ GUARDA DE FAIXAS DE PREÇO POR RARIDADE
 *
 * A ordenação por preço do catálogo e a cotação de compra de cotas compartilham a
 * mesma fórmula (calculateCharacterSharePricing). Um typo nos dias de raridade no
 * .env (ex.: COTA_DAYS_LEGENDARY=25 em vez de 105) invertia as faixas: o topo
 * Épico ficava mais caro que o topo Lendário e o último Lendário mais barato que
 * o último Épico.
 *
 * Este teste lê a configuração REAL do .env do repositório (suportando tanto
 * COTA_SOULMATE_TARGET_DAYS + COTA_PRICE_MULTIPLIER + RARITY_DIVORCE_VALUES +
 * RARITY_KEY_DIVORCE_BONUS quanto o modo legado COTA_DAYS_<RARIDADE> / COTA_RARITY_DAYS,
 * espelhando exatamente o config.ts) e verifica, para cada par de raridades adjacentes,
 * que a faixa de preço da raridade superior fica inteiramente acima da inferior:
 *   última posição da raridade maior > topo da raridade imediatamente menor.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  RARITY_DIVORCE_VALUES,
  RARITY_KEY_DIVORCE_BONUS,
  MARRIED_KEY_PROGRESSION_WEIGHTS,
  RANK_MULTIPLIER_MAX,
  RANK_MULTIPLIER_EXPONENT,
} from '../src/utils/rarityCalculator.js';
import {
  cotaRarityDays,
  config,
  parseRarityNumbers,
  parseOptionalRarityNumbers,
  computeSoulmateTargetRarityDays,
} from '../src/config.js';
import { Rarity } from '@prisma/client';

const RARITIES: Rarity[] = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];

/** Extrai o primeiro token antes de espaço/comentário inline no .env. */
function readEnvToken(env: Record<string, string>, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  return raw.trim().split(/\s+/)[0];
}

function readEnvNumber(env: Record<string, string>, key: string): number | null {
  const token = readEnvToken(env, key);
  if (!token) return null;
  const n = Number(token);
  return Number.isFinite(n) && n > 0 ? n : null;
}

interface ResolvedEconomyEnv {
  baseDaily: number;
  priceMultiplier: number;
  divorcePayoutMultiplier: number;
  days: Record<Rarity, number>;
  divorceValues: Record<Rarity, number>;
  commonKeyDivorceBonus: Record<Rarity, number>;
  soulmateKeyDivorceBonus: Record<Rarity, number>;
}

/** Resolve parâmetros econômicos do .env exatamente como o config.ts faz em produção. */
function resolveEconomyEnv(): ResolvedEconomyEnv {
  const envPath = path.resolve(process.cwd(), '../.env');
  let baseDaily = config.COTA_BASE_DAILY_ZINTHOS;
  let priceMultiplier = config.COTA_PRICE_MULTIPLIER;
  let divorcePayoutMultiplier = config.DIVORCE_PAYOUT_MULTIPLIER;
  let divorceValues: Record<Rarity, number> = { ...RARITY_DIVORCE_VALUES };
  let commonKeyDivorceBonus: Record<Rarity, number> = { ...RARITY_KEY_DIVORCE_BONUS };
  let soulmateKeyDivorceBonus: Record<Rarity, number> = { ...RARITY_KEY_DIVORCE_BONUS };
  const days = {} as Record<Rarity, number>;

  if (fs.existsSync(envPath)) {
    const env: Record<string, string> = {};
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
      if (m) env[m[1]] = m[2];
    }

    const envBaseDaily = readEnvNumber(env, 'COTA_BASE_DAILY_ZINTHOS');
    if (envBaseDaily !== null) baseDaily = envBaseDaily;

    const envMult = readEnvNumber(env, 'COTA_PRICE_MULTIPLIER');
    if (envMult !== null) priceMultiplier = envMult;

    const envPayout = readEnvNumber(env, 'DIVORCE_PAYOUT_MULTIPLIER');
    if (envPayout !== null) divorcePayoutMultiplier = envPayout;

    const rawDivorce = parseRarityNumbers(readEnvToken(env, 'RARITY_DIVORCE_VALUES'), RARITY_DIVORCE_VALUES);
    const rawCommonKeyBonus = parseRarityNumbers(readEnvToken(env, 'RARITY_KEY_DIVORCE_BONUS'), RARITY_KEY_DIVORCE_BONUS);
    const rawCotaKeyBonus = parseOptionalRarityNumbers(readEnvToken(env, 'COTA_KEY_DIVORCE_BONUS')) ?? rawCommonKeyBonus;

    const targetDays = parseOptionalRarityNumbers(readEnvToken(env, 'COTA_SOULMATE_TARGET_DAYS'));
    if (targetDays) {
      const derived = computeSoulmateTargetRarityDays({
        targetDays,
        baseDailyZinthos: baseDaily,
        marriedWeights: MARRIED_KEY_PROGRESSION_WEIGHTS,
        rankMultiplierMax: RANK_MULTIPLIER_MAX,
        rankMultiplierExponent: RANK_MULTIPLIER_EXPONENT,
        soulmateKeysRequired: config.SOULMATE_KEYS_REQUIRED,
        rarityDivorceValues: rawDivorce,
        rarityKeyDivorceBonus: rawCotaKeyBonus,
      });
      for (const r of RARITIES) {
        days[r] = priceMultiplier === 1 ? derived[r] : Number((derived[r] * priceMultiplier).toFixed(4));
      }
    } else {
      const csvToken = readEnvToken(env, 'COTA_RARITY_DAYS');
      const csvDays = csvToken ? csvToken.split(',').map(Number) : null;
      RARITIES.forEach((r, i) => {
        const override = readEnvNumber(env, `COTA_DAYS_${r}`);
        const baseD =
          override !== null
            ? override
            : csvDays && csvDays.length === RARITIES.length && Number.isFinite(csvDays[i])
              ? csvDays[i]
              : cotaRarityDays[r];
        days[r] = priceMultiplier === 1 ? baseD : Number((baseD * priceMultiplier).toFixed(4));
      });
    }

    divorceValues = rawDivorce;
    commonKeyDivorceBonus = rawCommonKeyBonus;
    for (const r of RARITIES) {
      soulmateKeyDivorceBonus[r] = Math.max(1, Math.round(rawCotaKeyBonus[r] * priceMultiplier));
    }
  } else {
    for (const r of RARITIES) {
      days[r] = cotaRarityDays[r];
    }
  }

  return {
    baseDaily,
    priceMultiplier,
    divorcePayoutMultiplier,
    days,
    divorceValues,
    commonKeyDivorceBonus,
    soulmateKeyDivorceBonus,
  };
}

/** Faixa de preço de uma raridade (valor de 4 cotas) do topo ao último do rank. */
function priceBand(
  days: number,
  baseDaily: number,
  rarity: Rarity,
  divorceValues: Record<Rarity, number>,
  keyDivorceBonus: Record<Rarity, number>
) {
  const soulmateBase = Math.round(days * baseDaily);
  const keysBonus = config.SOULMATE_KEYS_REQUIRED * (keyDivorceBonus[rarity] ?? 0);
  const rarityDivorce = divorceValues[rarity] ?? 0;

  const rawFor = (rankMult: number) => soulmateBase + (rarityDivorce + keysBonus) * rankMult;

  // Trava anti-exploit: 75% do custo mínimo de reposição (1 + soma dos pesos de evolução).
  const replacementWeight = 1.0 + MARRIED_KEY_PROGRESSION_WEIGHTS.reduce((a, b) => a + b, 0);
  const cap = 0.75 * replacementWeight * soulmateBase;

  const clamp = (v: number) => Math.min(v, cap);
  const basePrice = soulmateBase;

  return {
    top: Math.max(basePrice, clamp(rawFor(RANK_MULTIPLIER_MAX))),
    median: Math.max(
      basePrice,
      clamp(rawFor(1.0 + (RANK_MULTIPLIER_MAX - 1.0) * Math.pow(0.5, RANK_MULTIPLIER_EXPONENT)))
    ),
    bottom: Math.max(basePrice, clamp(rawFor(1.0))),
  };
}

describe('🛡️ Faixas de preço por raridade não se invertem', () => {
  const resolved = resolveEconomyEnv();

  it('deve ter dias de referência estritamente crescentes por raridade', () => {
    for (let i = 1; i < RARITIES.length; i++) {
      expect(resolved.days[RARITIES[i]]).toBeGreaterThan(resolved.days[RARITIES[i - 1]]);
    }
  });

  it('a última posição de cada raridade deve custar mais que o topo da raridade inferior', () => {
    const bands = RARITIES.map((r) => ({
      rarity: r,
      ...priceBand(resolved.days[r], resolved.baseDaily, r, resolved.divorceValues, resolved.soulmateKeyDivorceBonus),
    }));
    for (let i = 1; i < bands.length; i++) {
      const higher = bands[i];
      const lower = bands[i - 1];
      expect(
        higher.bottom,
        `${higher.rarity} (última posição, ${higher.bottom}) deve ser mais cara que ` +
          `${lower.rarity} (topo, ${lower.top}) — dias: ${JSON.stringify(resolved.days)}`
      ).toBeGreaterThan(lower.top);
    }
  });

  it('o topo Lendário deve superar o topo Épico e o último Lendário o último Épico', () => {
    const epic = priceBand(
      resolved.days.EPIC,
      resolved.baseDaily,
      'EPIC',
      resolved.divorceValues,
      resolved.soulmateKeyDivorceBonus
    );
    const legendary = priceBand(
      resolved.days.LEGENDARY,
      resolved.baseDaily,
      'LEGENDARY',
      resolved.divorceValues,
      resolved.soulmateKeyDivorceBonus
    );
    expect(legendary.top).toBeGreaterThan(epic.top);
    expect(legendary.bottom).toBeGreaterThan(epic.bottom);
  });

  it('anti-exploit: comprar cotas e divorciar nunca gera lucro (divórcio comum 1..9 e Soulmate 10)', () => {
    const totalWeight = 1.0 + MARRIED_KEY_PROGRESSION_WEIGHTS.reduce((a, b) => a + b, 0);
    for (const r of RARITIES) {
      const band = priceBand(
        resolved.days[r],
        resolved.baseDaily,
        r,
        resolved.divorceValues,
        resolved.soulmateKeyDivorceBonus
      );
      const soulmateBase = Math.round(resolved.days[r] * resolved.baseDaily);

      for (const [label, rm, price4c] of [
        ['fundo', 1.0, band.bottom],
        ['topo', RANK_MULTIPLIER_MAX, band.top],
      ] as const) {
        let cumCost = price4c;
        let prevDiv = 0;
        for (let k = 1; k <= 10; k++) {
          const stepCost = k === 1 ? price4c : Math.round(price4c * MARRIED_KEY_PROGRESSION_WEIGHTS[k - 2]);
          if (k > 1) cumCost += stepCost;

          let divNet: number;
          if (k < 10) {
            const raw = Math.round(
              (resolved.divorceValues[r] + k * resolved.commonKeyDivorceBonus[r]) * rm * resolved.divorcePayoutMultiplier
            );
            divNet = Math.floor(raw * 0.95);
          } else {
            const rawBefore =
              soulmateBase + (resolved.divorceValues[r] + 10 * resolved.soulmateKeyDivorceBonus[r]) * rm;
            const cap = Math.round(soulmateBase * totalWeight * 0.75);
            divNet = Math.floor(Math.min(Math.round(rawBefore * resolved.divorcePayoutMultiplier), cap) * 0.95);
          }

          expect(
            divNet,
            `EXPLOIT 0→${k} em ${r} (${label}): divórcio (${divNet}) >= custo acumulado (${cumCost})`
          ).toBeLessThan(cumCost);

          if (k >= 2 && k <= 9) {
            const deltaDiv = divNet - prevDiv;
            expect(
              deltaDiv,
              `EXPLOIT marginal ${k - 1}→${k} em ${r} (${label}): ganho divórcio (${deltaDiv}) >= custo da chave (${stepCost})`
            ).toBeLessThan(stepCost);
          }
          prevDiv = divNet;
        }
      }
    }
  });

  it('computeSoulmateTargetRarityDays calibra exatamente os dias 0→Soulmate na mediana (50% do rank) e escala com COTA_PRICE_MULTIPLIER', () => {
    const targetDays: Record<Rarity, number> = {
      COMMON: 20,
      UNCOMMON: 30,
      RARE: 40,
      EPIC: 50,
      LEGENDARY: 70,
    };
    const divorceValues: Record<Rarity, number> = {
      COMMON: 50,
      UNCOMMON: 150,
      RARE: 350,
      EPIC: 700,
      LEGENDARY: 1500,
    };
    const keyBonus: Record<Rarity, number> = {
      COMMON: 200,
      UNCOMMON: 350,
      RARE: 500,
      EPIC: 750,
      LEGENDARY: 1500,
    };
    const baseDaily = 17500;
    const totalWeight = 1.0 + MARRIED_KEY_PROGRESSION_WEIGHTS.reduce((a, b) => a + b, 0);

    const derived = computeSoulmateTargetRarityDays({
      targetDays,
      baseDailyZinthos: baseDaily,
      marriedWeights: MARRIED_KEY_PROGRESSION_WEIGHTS,
      rankMultiplierMax: RANK_MULTIPLIER_MAX,
      rankMultiplierExponent: RANK_MULTIPLIER_EXPONENT,
      soulmateKeysRequired: config.SOULMATE_KEYS_REQUIRED,
      rarityDivorceValues: divorceValues,
      rarityKeyDivorceBonus: keyBonus,
    });

    for (const r of RARITIES) {
      const band1x = priceBand(derived[r], baseDaily, r, divorceValues, keyBonus);
      const estimatedDays1x = (band1x.median * totalWeight) / baseDaily;
      expect(Math.round(estimatedDays1x)).toBe(targetDays[r]);

      // Com multiplicador global 0.5, tanto 4 cotas quanto o teto de divórcio caem exatamente pela metade
      const halfDivorce = { ...divorceValues, [r]: Math.max(1, Math.round(divorceValues[r] * 0.5)) };
      const halfKeyBonus = { ...keyBonus, [r]: Math.max(1, Math.round(keyBonus[r] * 0.5)) };
      const bandHalf = priceBand(Number((derived[r] * 0.5).toFixed(4)), baseDaily, r, halfDivorce, halfKeyBonus);
      expect(Math.abs(bandHalf.median - band1x.median * 0.5)).toBeLessThanOrEqual(5);
    }
  });
});
