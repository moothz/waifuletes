import { describe, it, expect, afterEach } from 'vitest';
import { calculateCharacterWeight } from '../src/utils/rarityCalculator.js';
import { config } from '../src/config.js';

const base = {
  claimCount: 0,
  totalActiveUsersOrClaims: 1000,
  rollRankWeight: 1.0,
} as const;

describe('COTA_ROLL_MARRIED_MULT — dobro de chance de cota para casado com o rolador', () => {
  const original = config.COTA_ROLL_MARRIED_MULT;

  afterEach(() => {
    config.COTA_ROLL_MARRIED_MULT = original;
  });

  it('dobra o peso com cota quando isOwned (default 2), para qualquer raridade', () => {
    expect(config.COTA_ROLL_MARRIED_MULT).toBe(2);
    for (const rarity of ['COMMON', 'RARE', 'EPIC', 'LEGENDARY'] as const) {
      const single = calculateCharacterWeight({ ...base, baseRarity: rarity, investmentShares: 2, isOwned: false });
      const married = calculateCharacterWeight({ ...base, baseRarity: rarity, investmentShares: 2, isOwned: true });
      expect(married).toBe(Math.round(single * 2));
    }
  });

  it('sem cotas, isOwned não altera o peso', () => {
    const single = calculateCharacterWeight({ ...base, baseRarity: 'RARE', isOwned: false });
    const married = calculateCharacterWeight({ ...base, baseRarity: 'RARE', isOwned: true });
    expect(married).toBe(single);
  });

  it('respeita o fator definido no .env (config mutada)', () => {
    config.COTA_ROLL_MARRIED_MULT = 1.5;
    const single = calculateCharacterWeight({ ...base, baseRarity: 'EPIC', investmentShares: 1, isOwned: false });
    const married = calculateCharacterWeight({ ...base, baseRarity: 'EPIC', investmentShares: 1, isOwned: true });
    expect(married).toBe(Math.round(single * 1.5));

    config.COTA_ROLL_MARRIED_MULT = 1;
    expect(
      calculateCharacterWeight({ ...base, baseRarity: 'EPIC', investmentShares: 1, isOwned: true })
    ).toBe(single);
  });

  it('preserva o pity de cota: fator casado compõe com cotaPityBonus, sem somar pity', () => {
    // 1 semana, 1 cota: solteiro +50% (1.5x), casado +75% (1.75x) — pity já distinto.
    const single = calculateCharacterWeight({
      ...base, baseRarity: 'RARE', investmentShares: 1, isOwned: false, cotaPityBonus: 0.5,
    });
    const married = calculateCharacterWeight({
      ...base, baseRarity: 'RARE', investmentShares: 1, isOwned: true, cotaPityBonus: 0.75,
    });
    // married = base * cotaMult * 2 * 1.75 ; single = base * cotaMult * 1.5
    expect(married).toBe(Math.round(single * (2 * 1.75) / 1.5));
  });
});
