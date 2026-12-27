import { describe, it, expect, vi } from 'vitest';
import { ListingStatus } from '@prisma/client';
import { MarketService } from '../src/services/MarketService.js';
import { DomainError } from '../src/errors/DomainError.js';

// Feedback #170: editar o `interest` de um anúncio publicado, sem cancelar
// o anúncio nem tocar nas ofertas pendentes dele.
function makeMarket(listing: any) {
  const moderation = { scheduleModeration: vi.fn() };
  const prisma: any = {
    marketListing: {
      findUnique: vi.fn().mockResolvedValue(listing),
      update: vi.fn().mockImplementation(async (args: any) => ({
        ...(listing || {}),
        interest: args.data.interest,
        character: listing?.character,
        user: listing?.user,
      })),
    },
    marketOffer: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const market = new MarketService(prisma, undefined, undefined, moderation as any);
  return { market, prisma, moderation };
}

const ACTIVE_LISTING = {
  id: 'lst_1',
  userId: 'seller_1',
  characterId: 'char_1',
  interest: 'Zinthos',
  status: ListingStatus.ACTIVE,
  character: { id: 'char_1', name: 'Rem', baseRarity: 'LEGENDARY', isMythic: false, imageUrls: [] },
  user: { name: 'Vendedor', publicId: 'pub_1' },
};

describe('📢 MarketService.updateListing (feedback #170)', () => {
  it('dono edita o interest (trim) de anúncio ACTIVE, sem tocar ofertas e reagendando a moderação', async () => {
    const { market, prisma, moderation } = makeMarket(ACTIVE_LISTING);

    const res = await market.updateListing('seller_1', 'lst_1', '  500 Zinthos ou RARE  ');

    expect(res.interest).toBe('500 Zinthos ou RARE');
    expect(res.status).toBe(ListingStatus.ACTIVE);
    expect(prisma.marketListing.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'lst_1' }, data: { interest: '500 Zinthos ou RARE' } })
    );
    expect(prisma.marketOffer.updateMany).not.toHaveBeenCalled();
    expect(moderation.scheduleModeration).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'lst_1', interest: '500 Zinthos ou RARE', characterId: 'char_1' })
    );
  });

  it('não-dono recebe UNAUTHORIZED e nada é atualizado', async () => {
    const { market, prisma } = makeMarket(ACTIVE_LISTING);

    await expect(market.updateListing('outro_1', 'lst_1', 'Novo texto')).rejects.toThrow(DomainError);
    await expect(market.updateListing('outro_1', 'lst_1', 'Novo texto')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(prisma.marketListing.update).not.toHaveBeenCalled();
  });

  it('anúncio inativo recebe INVALID_STATUS e nada é atualizado', async () => {
    const { market, prisma } = makeMarket({ ...ACTIVE_LISTING, status: ListingStatus.CANCELLED });

    await expect(market.updateListing('seller_1', 'lst_1', 'Novo texto')).rejects.toMatchObject({ code: 'INVALID_STATUS' });
    expect(prisma.marketListing.update).not.toHaveBeenCalled();
  });

  it('anúncio inexistente recebe NOT_FOUND', async () => {
    const { market } = makeMarket(null);
    await expect(market.updateListing('seller_1', 'lst_x', 'Novo texto')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('interest vazio, só espaços ou > 500 caracteres recebe INVALID_INPUT', async () => {
    const { market, prisma } = makeMarket(ACTIVE_LISTING);

    await expect(market.updateListing('seller_1', 'lst_1', '   ')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(market.updateListing('seller_1', 'lst_1', '')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(market.updateListing('seller_1', 'lst_1', 'x'.repeat(501))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(prisma.marketListing.update).not.toHaveBeenCalled();
  });
});
