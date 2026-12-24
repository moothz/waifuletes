import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ListingModerationService } from '../src/services/ListingModerationService.js';
import { ListingStatus } from '@prisma/client';

function llmResponse(verdict: object) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      model: 'gemma4-test',
      choices: [{ message: { content: JSON.stringify(verdict) } }],
    }),
  };
}

function buildService(opts: { fetchImpl?: any; enabledOverride?: boolean; cancelledCount?: number } = {}) {
  const prisma: any = {
    marketListing: {
      updateMany: vi.fn().mockResolvedValue({ count: opts.cancelledCount ?? 1 }),
    },
    marketOffer: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    listingModeration: {
      create: vi.fn().mockResolvedValue({ id: 'mod_1' }),
    },
  };
  const telegram: any = { notifyListingModeration: vi.fn().mockResolvedValue(undefined) };
  const notifyUser = vi.fn().mockResolvedValue(undefined);
  const service = new ListingModerationService(prisma, {
    fetchImpl: opts.fetchImpl ?? vi.fn(),
    telegramService: telegram,
    notifyUser,
    enabledOverride: opts.enabledOverride,
  });
  return { service, prisma, telegram, notifyUser };
}

const TARGET = {
  id: 'listing_1',
  userId: 'user_1',
  characterId: 'thor',
  interest: 'O thor morre',
  userName: 'Jogador',
  userPublicId: 'pub_1',
  characterName: 'Thor',
};

describe('ListingModerationService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('mantém anúncio adequado sem tocar no banco', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(llmResponse({ adequate: true, category: null, reason: '', confidence: 0.95 }));
    const { service, prisma, telegram } = buildService({ fetchImpl });

    const result = await service.moderateListing({ ...TARGET, interest: 'qualquer oferta de zinthos' });

    expect(result.action).toBe('kept');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
    expect(telegram.notifyListingModeration).not.toHaveBeenCalled();
  });

  it('remove spoiler com confiança alta: cancela, rejeita ofertas, registra e notifica', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'SPOILER', reason: 'Revela a morte do personagem', confidence: 0.92 })
    );
    const { service, prisma, telegram, notifyUser } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('removed');
    expect(prisma.marketListing.updateMany).toHaveBeenCalledWith({
      where: { id: 'listing_1', status: ListingStatus.ACTIVE },
      data: { status: ListingStatus.CANCELLED },
    });
    expect(prisma.marketOffer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ listingId: { in: ['listing_1'] }, status: 'PENDING' }) })
    );
    expect(prisma.listingModeration.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          listingId: 'listing_1',
          interest: 'O thor morre',
          category: 'SPOILER',
          source: 'AI',
          model: 'gemma4-test',
        }),
      })
    );
    expect(telegram.notifyListingModeration).toHaveBeenCalledWith(expect.objectContaining({ category: 'SPOILER', interest: 'O thor morre' }));
    expect(notifyUser).toHaveBeenCalled();
  });

  it('fail-open: LLM fora do ar mantém o anúncio', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const { service, prisma } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('unavailable');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
  });

  it('fail-open: resposta não-JSON mantém o anúncio', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'isso é um spoiler, claro' } }] }),
    });
    const { service, prisma } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('unavailable');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
  });

  it('não remove com confiança baixa (falso positivo)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'SPOILER', reason: 'talvez seja spoiler', confidence: 0.4 })
    );
    const { service, prisma } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('kept');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
  });

  it('desligado por flag: nem chama a LLM', async () => {
    const fetchImpl = vi.fn();
    const { service } = buildService({ fetchImpl, enabledOverride: false });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('skipped');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('anúncio já cancelado pelo dono: não registra nem notifica', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'PROFANITY', reason: 'palavrão', confidence: 0.95 })
    );
    const { service, prisma, telegram } = buildService({ fetchImpl, cancelledCount: 0 });

    const result = await service.moderateListing({ ...TARGET, interest: 'merda' });

    expect(result.action).toBe('kept');
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
    expect(telegram.notifyListingModeration).not.toHaveBeenCalled();
  });
});
