import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ListingStatus, OfferStatus } from '@prisma/client';
import { MarketService } from '../src/services/MarketService.js';
import { DomainError } from '../src/errors/DomainError.js';

// Issue #184 (feedback #69): o modal "Ofertas Recebidas" ganhou toggle
// simplificado/detalhado; o modo detalhado mostra imagem + nome + chaves de cada
// waifu ofertada. As chaves vêm do harém do COMPRADOR (HaremEntry.keys), então
// getListingOffers precisa enriquecer cada waifu com o keys do buyer da oferta.
describe('🔑 getListingOffers expõe as chaves do harém de quem ofertou', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function makePrisma(overrides: any = {}) {
    return {
      marketListing: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'lst_1',
          userId: 'seller_1',
          status: ListingStatus.ACTIVE,
        }),
        ...overrides.marketListing,
      },
      marketOffer: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'off_1',
            listingId: 'lst_1',
            buyerId: 'buyer_1',
            status: OfferStatus.PENDING,
            offeredItems: { waifuIds: ['char_a', 'char_b'], zinthos: 5000 },
            buyer: { id: 'buyer_1', name: 'Comprador Um', publicId: 'pub_b1' },
          },
          {
            id: 'off_2',
            listingId: 'lst_1',
            buyerId: 'buyer_2',
            status: OfferStatus.PENDING,
            offeredItems: { waifuIds: ['char_a'], zinthos: 100 },
            buyer: { id: 'buyer_2', name: 'Comprador Dois', publicId: 'pub_b2' },
          },
        ]),
        ...overrides.marketOffer,
      },
      character: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'char_a', name: 'Asuka', series: 'Eva', baseRarity: 'EPIC', imageUrls: [] },
          { id: 'char_b', name: 'Rei', series: 'One Piece', baseRarity: 'LEGENDARY', imageUrls: [] },
        ]),
        ...overrides.character,
      },
      haremEntry: {
        findMany: vi.fn().mockResolvedValue([
          { userId: 'buyer_1', characterId: 'char_a', keys: 3 },
          { userId: 'buyer_1', characterId: 'char_b', keys: 12 },
          { userId: 'buyer_2', characterId: 'char_a', keys: 1 },
        ]),
        ...overrides.haremEntry,
      },
    };
  }

  it('anexa keys de cada comprador em cada waifu ofertada (mapa buyer:character)', async () => {
    const prisma = makePrisma();
    const market = new MarketService(prisma as any);

    const offers = await market.getListingOffers('seller_1', 'lst_1');

    expect(offers).toHaveLength(2);
    const [off1, off2] = offers;

    // off_1: buyer_1 tem char_a com 3 chaves e char_b com 12 (soulmate)
    const w1a = off1.offeredItems.waifus.find((w: any) => w.id === 'char_a');
    const w1b = off1.offeredItems.waifus.find((w: any) => w.id === 'char_b');
    expect(w1a.keys).toBe(3);
    expect(w1b.keys).toBe(12);
    // dados do personagem seguem expostos pro modo detalhado
    expect(w1a.name).toBe('Asuka');
    expect(w1b.name).toBe('Rei');

    // off_2: outro comprador, keys independentes (não vaza do buyer_1)
    const w2a = off2.offeredItems.waifus.find((w: any) => w.id === 'char_a');
    expect(w2a.keys).toBe(1);

    // a consulta ao harém usa os buyers das ofertas e os personagens ofertados
    const haremCall = prisma.haremEntry.findMany.mock.calls[0][0];
    expect(haremCall.where.userId.in).toEqual(['buyer_1', 'buyer_2']);
    expect(haremCall.where.characterId.in.sort()).toEqual(['char_a', 'char_b']);
    expect(haremCall.select).toMatchObject({ userId: true, characterId: true, keys: true });
  });

  it('oferta sem entrada no harém do comprador fica sem keys (frontend esconde o badge)', async () => {
    const prisma = makePrisma({
      haremEntry: {
        findMany: vi.fn().mockResolvedValue([
          { userId: 'buyer_1', characterId: 'char_a', keys: 3 },
          // char_b de buyer_1 sumiu do harém; char_a de buyer_2 também
        ]),
      },
    });
    const market = new MarketService(prisma as any);

    const offers = await market.getListingOffers('seller_1', 'lst_1');
    const w1b = offers[0].offeredItems.waifus.find((w: any) => w.id === 'char_b');
    expect(w1b.keys).toBeUndefined();
    const w2a = offers[1].offeredItems.waifus.find((w: any) => w.id === 'char_a');
    expect(w2a.keys).toBeUndefined();
  });

  it('mantém as validações de dono e existência do anúncio', async () => {
    const prisma = makePrisma({
      marketListing: { findUnique: vi.fn().mockResolvedValue(null) },
    });
    const market = new MarketService(prisma as any);
    await expect(market.getListingOffers('seller_1', 'lst_x')).rejects.toThrow(DomainError);

    const prisma2 = makePrisma({
      marketListing: {
        findUnique: vi.fn().mockResolvedValue({ id: 'lst_1', userId: 'outro_seller' }),
      },
    });
    const market2 = new MarketService(prisma2 as any);
    await expect(market2.getListingOffers('seller_1', 'lst_1')).rejects.toThrow(/dono do anúncio/);
  });

  it('oferta só com moedas (sem waifus) não consulta o harém', async () => {
    const prisma = makePrisma({
      marketOffer: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'off_3',
            listingId: 'lst_1',
            buyerId: 'buyer_1',
            status: OfferStatus.PENDING,
            offeredItems: { zinthos: 900 },
            buyer: { id: 'buyer_1', name: 'Comprador Um', publicId: 'pub_b1' },
          },
        ]),
      },
    });
    const market = new MarketService(prisma as any);

    const offers = await market.getListingOffers('seller_1', 'lst_1');
    expect(offers[0].offeredItems.waifus).toEqual([]);
    expect(prisma.haremEntry.findMany).not.toHaveBeenCalled();
  });
});