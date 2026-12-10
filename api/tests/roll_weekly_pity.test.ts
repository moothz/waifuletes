import { describe, it, expect, vi } from 'vitest';
import {
  calculateLegendaryPityMultiplier,
  calculateEffectiveLegendaryCap,
  calculateCotaPityBonus,
  calculateCharacterWeight,
} from '../src/utils/rarityCalculator.js';
import { RollPityService } from '../src/services/RollPityService.js';

describe('Roll Weekly Pity — cálculos puros', () => {
  it('escala o multiplicador de lendário em +50%/semana até o limite de 4 semanas (+200% = 3.0x)', () => {
    expect(calculateLegendaryPityMultiplier(0, 50, 4)).toBe(1.0);
    expect(calculateLegendaryPityMultiplier(1, 50, 4)).toBe(1.5);
    expect(calculateLegendaryPityMultiplier(2, 50, 4)).toBe(2.0);
    expect(calculateLegendaryPityMultiplier(3, 50, 4)).toBe(2.5);
    expect(calculateLegendaryPityMultiplier(4, 50, 4)).toBe(3.0);
    // Acima de 4 semanas trava no teto
    expect(calculateLegendaryPityMultiplier(8, 50, 4)).toBe(3.0);
    expect(calculateLegendaryPityMultiplier(-2, 50, 4)).toBe(1.0);
  });

  it('eleva o cap de lendário de 0.80% até o teto máximo absoluto de 2.00%', () => {
    const baseCap = 0.008; // 0.80%
    expect(calculateEffectiveLegendaryCap(baseCap, 1.0, 2.0)).toBeCloseTo(0.008, 6);
    expect(calculateEffectiveLegendaryCap(baseCap, 1.5, 2.0)).toBeCloseTo(0.012, 6);
    expect(calculateEffectiveLegendaryCap(baseCap, 2.0, 2.0)).toBeCloseTo(0.016, 6);
    expect(calculateEffectiveLegendaryCap(baseCap, 2.5, 2.0)).toBeCloseTo(0.020, 6);
    // 4 semanas (3.0x * 0.80% = 2.40%) deve ficar travado em 2.00%
    expect(calculateEffectiveLegendaryCap(baseCap, 3.0, 2.0)).toBeCloseTo(0.020, 6);
  });

  it('calcula o pity de cotas: +50%/cota/sem (solteiro) e +75%/cota/sem (casado), máx 4 semanas', () => {
    // Solteiro
    expect(calculateCotaPityBonus(0, 3, false, 50, 75, 4)).toBe(0);
    expect(calculateCotaPityBonus(1, 1, false, 50, 75, 4)).toBe(0.5);
    expect(calculateCotaPityBonus(1, 3, false, 50, 75, 4)).toBe(1.5);
    expect(calculateCotaPityBonus(4, 3, false, 50, 75, 4)).toBe(6.0);
    expect(calculateCotaPityBonus(6, 3, false, 50, 75, 4)).toBe(6.0); // teto 4 semanas

    // Já casado com o personagem
    expect(calculateCotaPityBonus(1, 1, true, 50, 75, 4)).toBe(0.75);
    expect(calculateCotaPityBonus(1, 3, true, 50, 75, 4)).toBe(2.25);
    expect(calculateCotaPityBonus(4, 3, true, 50, 75, 4)).toBe(9.0);
  });

  it('soma o bônus de pity lendário com o bônus de pity de cotas em calculateCharacterWeight', () => {
    const baseWeight = calculateCharacterWeight({
      baseRarity: 'LEGENDARY',
      claimCount: 0,
      totalActiveUsersOrClaims: 1000,
      investmentShares: 2,
      weeklyLegendaryMultiplier: 1.0,
      rollRankWeight: 1.0,
    });

    // 2 semanas sem lendário (+100%) + 1 semana com 2 cotas solteiro (+100%) => totalPityMult = 1 + 1 + 1 = 3.0x
    const boostedWeight = calculateCharacterWeight({
      baseRarity: 'LEGENDARY',
      claimCount: 0,
      totalActiveUsersOrClaims: 1000,
      investmentShares: 2,
      weeklyLegendaryMultiplier: 1.0,
      legendaryPityMultiplier: 2.0,
      cotaPityBonus: 1.0,
      rollRankWeight: 1.0,
    });

    expect(boostedWeight).toBe(Math.round(baseWeight * 3));
  });

  it('aplica pity de cotas em raridades não-lendárias (ex: COMMON) ignorando legendaryPityMultiplier', () => {
    const baseWeight = calculateCharacterWeight({
      baseRarity: 'COMMON',
      claimCount: 0,
      totalActiveUsersOrClaims: 1000,
      investmentShares: 3,
      rollRankWeight: 1.0,
    });

    const boostedWeight = calculateCharacterWeight({
      baseRarity: 'COMMON',
      claimCount: 0,
      totalActiveUsersOrClaims: 1000,
      investmentShares: 3,
      legendaryPityMultiplier: 3.0, // deve ser ignorado em COMMON
      cotaPityBonus: 2.25, // 1 semana, 3 cotas, casado (+225% => 3.25x)
      rollRankWeight: 1.0,
    });

    expect(boostedWeight).toBe(Math.round(baseWeight * 3.25));
  });
});

describe('RollPityService — avaliação do ciclo semanal e idempotência', () => {
  it('calcula janela de 5 dias de inatividade a partir do reset de segunda-feira 04:00 BRT (07:00 UTC)', async () => {
    const executeRaw = vi.fn().mockResolvedValue(3);
    const prismaMock = { $executeRaw: executeRaw } as any;
    const redisStore = new Map<string, string>();
    const redisMock = {
      get: vi.fn(async (k: string) => redisStore.get(k) ?? null),
      set: vi.fn(async (k: string, v: string, ...args: any[]) => {
        if (args.includes('NX') && redisStore.has(k)) return null;
        redisStore.set(k, v);
        return 'OK';
      }),
      del: vi.fn(async (k: string) => {
        redisStore.delete(k);
        return 1;
      }),
    } as any;

    const service = new RollPityService(prismaMock, redisMock);
    // Segunda-feira 2026-12-14 07:05:00 UTC (= 04:05 BRT)
    const mondayMorning = new Date('2026-12-14T07:05:00.000Z');
    const summary = await service.runWeeklyRollPity(mondayMorning);

    expect(summary.skipped).toBe(false);
    expect(summary.cycleStart).toBe('2026-12-14T07:00:00.000Z');
    expect(summary.prevCycleStart).toBe('2026-12-07T07:00:00.000Z');
    // 5 dias antes de segunda 07:00 UTC = quarta-feira 07:00 UTC (roll no domingo libera o bônus)
    expect(summary.inactivityCutoff).toBe('2026-12-09T07:00:00.000Z');
    expect(executeRaw).toHaveBeenCalledTimes(4);

    // Segunda execução no mesmo ciclo semanal deve ser pulada (idempotência via Redis)
    const second = await service.runWeeklyRollPity(mondayMorning);
    expect(second.skipped).toBe(true);
    expect(second.skipReason).toBe('already_done');
    expect(executeRaw).toHaveBeenCalledTimes(4);
  });
});
