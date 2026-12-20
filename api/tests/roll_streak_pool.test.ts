import { describe, it, expect, vi } from 'vitest';
import { RollService } from '../src/services/RollService.js';

// Ciclo diário fixa às 07:00 UTC (04:00 BRT), espelhando CooldownService.getDailyCycleInfo
function cycleStartOf(date: Date): Date {
  const today = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 7, 0, 0, 0));
  return date.getTime() < today.getTime() ? new Date(today.getTime() - 24 * 3600 * 1000) : today;
}

function makeService(opts: {
  married?: boolean;
  lastDailyTx?: { createdAt: Date; metadata: unknown } | null;
  poolResult?: (desired: number) => { credited: number; remaining: number; poolLimit: number };
}) {
  const transactions: any[] = [];
  const increments: number[] = [];
  const char: any = {
    id: 'char_pool',
    numericId: 202,
    name: 'Pool Char',
    series: 'Anime',
    description: 'Desc',
    gender: 'FEMALE',
    baseRarity: 'COMMON',
    isMythic: false,
    mythicCustomization: null,
    imageUrls: ['img.jpg'],
    tags: [],
    claimCount: opts.married ? 1 : 0,
    rank: null,
    _count: { wishlists: 0 },
    haremEntries: opts.married
      ? [{ id: 'entry_other', userId: 'other_user', keys: 3, user: { id: 'other_user', name: 'Other' } }]
      : [],
  };

  const mockPrisma: any = {
    groupDisabledSeries: { findMany: vi.fn().mockResolvedValue([]) },
    wishlistEntry: { findMany: vi.fn().mockResolvedValue([]) },
    characterInvestment: { findMany: vi.fn().mockResolvedValue([]) },
    character: {
      findMany: vi.fn().mockResolvedValue([char]),
      findUnique: vi.fn().mockResolvedValue(char),
      update: vi.fn().mockResolvedValue({}),
    },
    haremEntry: {
      findUnique: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({ legendaryPityWeeks: 0 }),
      update: vi.fn().mockImplementation((args: any) => {
        increments.push(args.data.kakera.increment);
        return Promise.resolve(args);
      }),
    },
    kakeraTransaction: {
      findFirst: vi.fn().mockResolvedValue(opts.lastDailyTx ?? null),
      create: vi.fn().mockImplementation((args: any) => {
        transactions.push(args);
        return Promise.resolve(args);
      }),
    },
    $transaction: vi.fn().mockImplementation(async (callback: any) => callback(mockPrisma)),
  };

  const mockCooldown: any = {
    consumeRoll: vi.fn().mockResolvedValue({
      success: true,
      rollsState: {
        availableRolls: 8,
        maxRolls: 9,
        secondsToNext: 0,
        fullRechargeSeconds: 0,
        fullRechargeAt: new Date(),
        regenSeconds: 300,
      },
    }),
    refundRoll: vi.fn().mockResolvedValue(undefined),
    getUserRolls: vi.fn().mockResolvedValue({
      availableRolls: 8,
      maxRolls: 9,
      secondsToNext: 0,
      fullRechargeSeconds: 0,
      fullRechargeAt: new Date(),
      regenSeconds: 300,
    }),
    canMarryDaily: vi.fn().mockResolvedValue({ allowed: true }),
    getWeeklyLegendaryCount: vi.fn().mockResolvedValue(0),
    setClaimLock: vi.fn().mockResolvedValue(undefined),
    getDailyCycleInfo: vi.fn((date: Date = new Date()) => ({
      currentCycleStart: cycleStartOf(date),
      nextReset: new Date(cycleStartOf(date).getTime() + 24 * 3600 * 1000),
      secondsUntilReset: 3600,
    })),
    consumeRollPool: vi.fn().mockImplementation(async (_userId: string, desired: number) =>
      opts.poolResult ? opts.poolResult(desired) : { credited: desired, remaining: 500000 - desired, poolLimit: 500000 }
    ),
  };

  const mockCharacterService: any = {
    getRandomImageUrl: vi.fn(() => 'img.jpg'),
    formatImageUrl: vi.fn((_id: string, u: string) => u),
  };

  return {
    service: new RollService(mockPrisma, mockCooldown, mockCharacterService),
    transactions,
    increments,
    mockCooldown,
  };
}

describe('Roll: streak em dobro, pool diária e cristal de casado', () => {
  it('streak 15 aplica 5,0x sobre baseScrap (bônus do daily em dobro)', async () => {
    const yesterdayCycle = new Date(cycleStartOf(new Date()).getTime() - 24 * 3600 * 1000);
    const { service, transactions } = makeService({
      lastDailyTx: { createdAt: yesterdayCycle, metadata: { streak: 14 } },
    });
    // getDailyCycleInfo precisa ver o "hoje" do ciclo seguinte ao do lastDailyTx
    const result: any = await service.roll({ userId: 'u_pool', groupId: 'g_pool' });
    expect(result.success).toBe(true);
    const meta = transactions[0].data.metadata;
    expect(meta.streak).toBe(15);
    expect(meta.streakBonusPercent).toBe(200);
    expect(meta.effectiveStreakBonusPercent).toBe(400);
    expect(meta.streakMultiplier).toBe(5);
    expect(meta.baseScrap).toBe(meta.scrapRandom + 2 + 0); // available 8 → floor(8*0.3)=2
    expect(transactions[0].data.amount).toBe(Math.round(meta.baseScrap * 5));
  });

  it('daily já resgatado no ciclo atual mantém o mesmo streak (não soma +1 adiantado)', async () => {
    const todayCycle = new Date(cycleStartOf(new Date()).getTime() + 60_000);
    const { service, transactions } = makeService({
      lastDailyTx: { createdAt: todayCycle, metadata: { streak: 5 } },
    });
    const result: any = await service.roll({ userId: 'u_pool', groupId: 'g_pool' });
    expect(result.success).toBe(true);
    expect(transactions[0].data.metadata.streak).toBe(5);
  });

  it('pool parcial credita só o restante disponível', async () => {
    const { service, transactions, increments } = makeService({
      poolResult: () => ({ credited: 100, remaining: 42, poolLimit: 500000 }),
    });
    const result: any = await service.roll({ userId: 'u_pool', groupId: 'g_pool' });
    expect(result.success).toBe(true);
    expect(transactions[0].data.amount).toBe(100);
    expect(increments).toEqual([100]);
    expect(result.data.rollReward.poolRemaining).toBe(42);
    expect(result.data.rollReward.poolExhausted).toBe(false);
  });

  it('pool esgotada: roll funciona, crédito zero', async () => {
    const { service, transactions, increments } = makeService({
      poolResult: () => ({ credited: 0, remaining: 0, poolLimit: 500000 }),
    });
    const result: any = await service.roll({ userId: 'u_pool', groupId: 'g_pool' });
    expect(result.success).toBe(true);
    expect(transactions[0].data.amount).toBe(0);
    expect(increments).toEqual([]);
    expect(result.data.rollReward.poolExhausted).toBe(true);
  });

  it('casado de outro: cristal (base 10 + 3 chaves × 5 = 25) é creditado', async () => {
    const { service, transactions, increments } = makeService({ married: true });
    const result: any = await service.roll({ userId: 'u_pool', groupId: 'g_pool' });
    expect(result.success).toBe(true);
    const scrapTx = transactions.find((t) => t.data.metadata?.type !== 'MARRIED_CRYSTAL');
    const crystalTx = transactions.find((t) => t.data.metadata?.type === 'MARRIED_CRYSTAL');
    expect(crystalTx).toBeTruthy();
    expect(crystalTx.data.amount).toBe(25);
    expect(crystalTx.data.metadata.kakeraCrystalValue).toBe(25);
    expect(increments).toEqual([scrapTx.data.amount + 25]);
    expect(result.data.rollReward.crystalCredited).toBe(25);
    expect(result.data.kakeraValue).toBe(25);
  });
});
