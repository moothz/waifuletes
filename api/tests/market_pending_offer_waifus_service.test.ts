import { describe, it, expect, vi } from 'vitest';
import { ListingStatus, OfferStatus } from '@prisma/client';
import { MarketService } from '../src/services/MarketService.js';
import { DomainError } from '../src/errors/DomainError.js';

// Feedback #135: o mesmo personagem não pode ficar em ofertas PENDING de
// anúncios diferentes ao mesmo tempo.
describe('🚫 Oferta com waifu já em oferta PENDING de outro anúncio', () => {
  function makePrisma(otherPending: any[] = []) {
    return {
      marketListing: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'list_2',
          userId: 'seller_2',
          characterId: 'char_target',
          status: ListingStatus.ACTIVE,
          character: { id: 'char_target', name: 'Rem', isMythic: false, baseRarity: 'LEGENDARY' },
        }),
      },
      marketOffer: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue(otherPending),
        create: vi.fn().mockImplementation((args: any) => Promise.resolve({ id: 'off_new', ...args.data })),
      },
      haremEntry: {
        findMany: vi.fn().mockImplementation((args: any) => {
          const ids: string[] = args?.where?.characterId?.in || [];
          const all = [
            { userId: 'buyer_1', characterId: 'char_a', isLocked: false, character: { id: 'char_a', isMythic: false, baseRarity: 'EPIC' }, collection: null },
            { userId: 'buyer_1', characterId: 'char_b', isLocked: false, character: { id: 'char_b', isMythic: false, baseRarity: 'RARE' }, collection: null },
          ];
          return Promise.resolve(all.filter((e) => ids.includes(e.characterId)));
        }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 'buyer_1', name: 'Comprador', publicId: 'pub_b1', kakera: 5000 }),
      },
      userNotification: { create: vi.fn().mockResolvedValue({}) },
    };
  }

  it('rejeita WAIFU_IN_PENDING_OFFER quando um waifu já está em PENDING de outro anúncio', async () => {
    const prisma: any = makePrisma([{ offeredItems: { waifuIds: ['char_a', 'char_z'] } }]);
    const svc = new MarketService(prisma);
    await expect(
      svc.createOffer('buyer_1', 'list_2', { offeredItems: { waifuIds: ['char_a'] } })
    ).rejects.toMatchObject({ code: 'WAIFU_IN_PENDING_OFFER' });
    expect(prisma.marketOffer.create).not.toHaveBeenCalled();
  });

  it('aceita quando as ofertas pendentes de outros anúncios usam waifus diferentes', async () => {
    const prisma: any = makePrisma([{ offeredItems: { waifuIds: ['char_z'] } }]);
    const svc = new MarketService(prisma);
    const offer = await svc.createOffer('buyer_1', 'list_2', { offeredItems: { waifuIds: ['char_a', 'char_b'] } });
    expect(offer.id).toBe('off_new');
    expect(prisma.marketOffer.create).toHaveBeenCalledTimes(1);
  });

  it('aceita quando não há ofertas pendentes de outros anúncios', async () => {
    const prisma: any = makePrisma([]);
    const svc = new MarketService(prisma);
    await svc.createOffer('buyer_1', 'list_2', { offeredItems: { waifuIds: ['char_a'] } });
    expect(prisma.marketOffer.create).toHaveBeenCalledTimes(1);
  });
});
