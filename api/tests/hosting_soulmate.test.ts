import { describe, it, expect } from 'vitest';
import { config, parseDailyPercents, DEFAULT_DAILY_HOSTING_BONUS_PERCENTS } from '../src/config.js';
import { computeHostingCosts, withSoulmateHostingRate, hostingCategoryOf } from '../src/services/HostingFeeService.js';
import { simulateInactiveLoss } from '../src/services/InactiveProjectionService.js';

/** Soulmate paga a taxa do Lendário x HOSTING_SOULMATE_MULTIPLIER, qualquer que seja a raridade. */
describe('Hospedagem de Soulmate', () => {
  const rates = { COMMON: 1, UNCOMMON: 3, RARE: 8, EPIC: 15, LEGENDARY: 40 };

  it('taxa do Soulmate = Lendário x fator do .env', () => {
    const full = withSoulmateHostingRate(rates);
    expect(full.SOULMATE).toBe(Math.round(40 * config.HOSTING_SOULMATE_MULTIPLIER));
    expect(full.LEGENDARY).toBe(40);
  });

  it('Soulmate sai da contagem da raridade e é cobrado à parte', () => {
    const r = computeHostingCosts(
      [
        { rarity: 'COMMON', isSoulmate: false },
        { rarity: 'COMMON', isSoulmate: true },
        { rarity: 'RARE', isSoulmate: true },
        { rarity: 'LEGENDARY', isSoulmate: false },
      ],
      rates
    );
    const soulRate = Math.round(40 * config.HOSTING_SOULMATE_MULTIPLIER);
    expect(r.counts).toEqual({ COMMON: 1, UNCOMMON: 0, RARE: 0, EPIC: 0, LEGENDARY: 1, SOULMATE: 2 });
    expect(r.costs.SOULMATE).toBe(2 * soulRate);
    expect(r.totalCost).toBe(1 + 40 + 2 * soulRate);
    expect(hostingCategoryOf('EPIC', true)).toBe('SOULMATE');
    expect(hostingCategoryOf('EPIC', false)).toBe('EPIC');
  });

  it('projeção de inativo usa a mesma taxa do Soulmate', () => {
    const base = {
      balance: 1_000_000_000,
      offlineMs: 0,
      graceMs: 72 * 3600 * 1000,
      inflationMultiplier: 1,
      maxDays: 1,
    };
    const entry = { characterId: 'x', rarity: 'COMMON' as const, keys: 10, claimedAt: new Date() };
    const comum = simulateInactiveLoss({ ...base, harem: [{ ...entry, isSoulmate: false }] } as any);
    const soul = simulateInactiveLoss({ ...base, harem: [{ ...entry, isSoulmate: true }] } as any);
    expect(soul.todayFee).toBeGreaterThan(comum.todayFee);
  });

  it('percentuais do diário vêm do CSV do .env (15 dias)', () => {
    const csv = '0,1,2,3,4,5,6,7,8,9,10,11,12,13,14';
    expect(parseDailyPercents(csv, DEFAULT_DAILY_HOSTING_BONUS_PERCENTS)[15]).toBe(14);
    // tamanho errado ou negativo cai no padrão
    expect(parseDailyPercents('1,2,3', DEFAULT_DAILY_HOSTING_BONUS_PERCENTS)[15]).toBe(765);
    expect(parseDailyPercents(csv.replace('14', '-1'), DEFAULT_DAILY_HOSTING_BONUS_PERCENTS)[15]).toBe(765);
  });
});
