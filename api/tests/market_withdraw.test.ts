import { describe, it, expect, vi } from 'vitest';
import { MarketInvestmentService } from '../src/services/MarketInvestmentService.js';
import { DomainError } from '../src/errors/DomainError.js';

const CHARACTER = {
  id: 'makima',
  name: 'Makima',
  series: 'Chainsaw Man',
  baseRarity: 'EPIC',
  imageUrls: [],
};

function makeService(overrides: {
  investment?: any;
  haremEntry?: any;
  soulmate?: any;
} = {}) {
  const state = {
    investment: 'investment' in overrides ? overrides.investment : {
      id: 'inv-1',
      characterId: 'makima',
      userId: 'user-1',
      shares: 3,
      totalZinthos: 900000,
      pityWeeks: 2,
    },
    haremEntry: overrides.haremEntry ?? null,
    soulmate: overrides.soulmate ?? null,
    kakera: 1000,
    updated: null as any,
    deleted: null as string | null,
    transaction: null as any,
  };

  const tx: any = {
    characterInvestment: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (
          !state.investment ||
          state.investment.id !== where.id ||
          state.investment.shares !== where.shares ||
          state.investment.totalZinthos !== where.totalZinthos
        ) {
          return { count: 0 };
        }
        state.updated = data;
        Object.assign(state.investment, data);
        return { count: 1 };
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        if (
          !state.investment ||
          state.investment.id !== where.id ||
          state.investment.shares !== where.shares ||
          state.investment.totalZinthos !== where.totalZinthos
        ) {
          return { count: 0 };
        }
        state.deleted = where.id;
        state.investment = null;
        return { count: 1 };
      }),
    },
    user: {
      update: vi.fn(async ({ data }: any) => {
        state.kakera += data.kakera.increment;
        return { id: 'user-1', kakera: state.kakera };
      }),
    },
    kakeraTransaction: {
      create: vi.fn(async ({ data }: any) => {
        state.transaction = data;
        return data;
      }),
    },
  };

  const mockPrisma: any = {
    characterInvestment: {
      findUnique: vi.fn(async () => state.investment ? { ...state.investment } : null),
    },
    haremEntry: {
      findFirst: vi.fn(async () => overrides.haremEntry ?? null),
    },
    soulmate: {
      findUnique: vi.fn(async () => overrides.soulmate ?? null),
    },
    $transaction: vi.fn(async (cb: any) => cb(tx)),
    user: {
      findUnique: vi.fn(async () => ({ id: 'user-1', kakera: state.kakera })),
    },
  };

  const mockCharacterService: any = {
    findCharacter: vi.fn(async () => CHARACTER),
    getRandomImageUrl: vi.fn(() => ''),
    formatImageUrl: vi.fn((_: string, img: string) => img),
  };

  return { service: new MarketInvestmentService(mockPrisma, mockCharacterService), state, tx };
}

describe('MarketInvestmentService.withdrawInvestment', () => {
  it('resgata 1 de 3 cotas com 50% do investido proporcional e reduz pity proporcional', async () => {
    const { service, state } = makeService();
    const res = await service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima', shares: 1 });

    expect(res.sharesWithdrawn).toBe(1);
    expect(res.investedRemoved).toBe(300000);
    expect(res.refundAmount).toBe(150000);
    expect(res.refundRate).toBe(0.5);
    expect(res.totalShares).toBe(2);
    expect(res.newBalance).toBe(151000);
    expect(state.updated).toMatchObject({ shares: 2, totalZinthos: 600000, pityWeeks: 1 });
    expect(state.transaction).toMatchObject({
      userId: 'user-1',
      amount: 150000,
      reason: 'MARKET_REFUND',
      metadata: expect.objectContaining({ type: 'INVESTMENT_WITHDRAW', sharesWithdrawn: 1, investedRemoved: 300000, refundRate: 0.5 }),
    });
  });

  it('resgate total remove o registro e devolve 50% de tudo', async () => {
    const { service, state } = makeService({
      investment: { id: 'inv-2', characterId: 'makima', userId: 'user-1', shares: 2, totalZinthos: 500000, pityWeeks: 1 },
    });
    const res = await service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima', shares: 2 });

    expect(res.refundAmount).toBe(250000);
    expect(res.totalShares).toBe(0);
    expect(state.deleted).toBe('inv-2');
    expect(state.updated).toBeNull();
  });

  it('sem investimento lança NO_INVESTMENT', async () => {
    const { service } = makeService({ investment: null });
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima' })
    ).rejects.toMatchObject({ code: 'NO_INVESTMENT' } as Partial<DomainError>);
  });

  it('quantidade acima do possuído lança INSUFFICIENT_SHARES', async () => {
    const { service } = makeService();
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima', shares: 4 })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_SHARES' });
  });

  it('4 cotas bloqueiam o resgate', async () => {
    const { service } = makeService({
      investment: { id: 'inv-4', characterId: 'makima', userId: 'user-1', shares: 4, totalZinthos: 1000000, pityWeeks: 0 },
    });
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima' })
    ).rejects.toMatchObject({ code: 'ALREADY_ACQUIRED' });
  });

  it('soulmate bloqueia o resgate', async () => {
    const { service } = makeService({
      haremEntry: { id: 'h-1', userId: 'user-1', characterId: 'makima', keys: 10 },
    });
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima' })
    ).rejects.toMatchObject({ code: 'ALREADY_SOULMATE' });
  });

  it('personagem casado com outro dono bloqueia o resgate', async () => {
    const { service } = makeService({
      haremEntry: { id: 'h-2', userId: 'user-other', characterId: 'makima', keys: 1 },
    });
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima' })
    ).rejects.toMatchObject({ code: 'CHARACTER_ALREADY_CLAIMED' });
  });

  it('conflito concorrente na atualização CAS não credita o usuário', async () => {
    const { service, state, tx } = makeService();
    tx.characterInvestment.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima', shares: 1 })
    ).rejects.toMatchObject({ code: 'CONCURRENT_INVESTMENT_CONFLICT' });
    expect(state.kakera).toBe(1000);
    expect(state.transaction).toBeNull();
  });

  it('quantidade inválida (NaN ou <= 0) lança INVALID_SHARES', async () => {
    const { service } = makeService();
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima', shares: Number.NaN })
    ).rejects.toMatchObject({ code: 'INVALID_SHARES' });
    await expect(
      service.withdrawInvestment({ userId: 'user-1', characterIdOrSlug: 'makima', shares: 0 })
    ).rejects.toMatchObject({ code: 'INVALID_SHARES' });
  });
});
