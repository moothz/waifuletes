import { describe, it, expect, vi } from 'vitest';
import { ListingStatus, Rarity } from '@prisma/client';
import { MarketService } from '../src/services/MarketService.js';
import { CharacterService } from '../src/services/CharacterService.js';
import {
  calculateDivorceRefund,
  calculateReferenceDivorcePrice,
  calculateRankMultiplier,
} from '../src/utils/rarityCalculator.js';
import { config } from '../src/config.js';

function listingFixture(overrides: Record<string, any> = {}) {
  return {
    id: 'listing_1',
    userId: 'u1',
    characterId: 'c1',
    interest: 'Troco por lendário',
    status: ListingStatus.ACTIVE,
    createdAt: new Date('2026-12-01T12:00:00Z'),
    user: { id: 'u1', name: 'Player 1', publicId: 'pub1' },
    character: {
      id: 'c1',
      name: 'Asuna',
      series: 'SAO',
      baseRarity: 'EPIC',
      isMythic: false,
      imageUrls: [],
      _count: { wishlists: 10 },
      haremEntries: [{ userId: 'u1', keys: 3, isFavorite: false }],
    },
    ...overrides,
  };
}

function fakeCharacterService(metaById: Map<string, { marketPrice: number; rankMultiplier: number }>, inflation = 1.2) {
  return {
    getRandomImageUrl: () => '/media/characters/default.jpg',
    formatImageUrl: (id: string, img: string) => img,
    getMarketPricingMetaMap: vi.fn().mockResolvedValue({ inflationMultiplier: inflation, byId: metaById }),
  } as any;
}

describe('💔 Divórcio de referência (feedback #164)', () => {
  describe('calculateReferenceDivorcePrice', () => {
    it('é o refund a 100%, ignorando o soft limit diário', () => {
      const reference = calculateReferenceDivorcePrice('EPIC', 3, { rankMultiplier: 2.5, inflationMultiplier: 1.2 });
      const at100 = calculateDivorceRefund('EPIC', 3, {
        dailyDivorceRate: 1.0,
        rankMultiplier: 2.5,
        inflationMultiplier: 1.2,
        payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
      });
      expect(reference).toBe(at100.netKakera);
      const softLimited = calculateDivorceRefund('EPIC', 3, {
        dailyDivorceRate: 0.5,
        rankMultiplier: 2.5,
        inflationMultiplier: 1.2,
        payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
      });
      expect(reference).toBeGreaterThan(softLimited.netKakera);
    });

    it('respeita soulmate e defaults (rank/inflação 1.0)', () => {
      const soulmate = calculateReferenceDivorcePrice('COMMON', 10, { isSoulmate: true });
      const plain = calculateReferenceDivorcePrice('COMMON', 1);
      expect(soulmate).toBeGreaterThan(plain);
      expect(plain).toBe(
        calculateDivorceRefund('COMMON', 1, { payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER }).netKakera
      );
    });
  });

  describe('MarketService.listGlobalListings', () => {
    it('calcula divorcePrice com as chaves do vendedor, rank e inflação', async () => {
      const meta = new Map([['c1', { marketPrice: 999, rankMultiplier: 2.5 }]]);
      const mockPrisma: any = {
        marketListing: {
          count: vi.fn().mockResolvedValue(1),
          findMany: vi.fn().mockResolvedValue([listingFixture()]),
        },
      };
      const service = new MarketService(mockPrisma, fakeCharacterService(meta, 1.2));
      const res = await service.listGlobalListings({});
      expect(res.listings).toHaveLength(1);
      expect(res.listings[0].keys).toBe(3);
      expect(res.listings[0].divorcePrice).toBe(
        calculateReferenceDivorcePrice('EPIC', 3, { rankMultiplier: 2.5, inflationMultiplier: 1.2 })
      );
    });

    it('mítico, personagem fora do mapa e falha de pricing viram null sem quebrar', async () => {
      const mythic = listingFixture({
        id: 'listing_mythic',
        character: { ...listingFixture().character, id: 'cm', isMythic: true, baseRarity: 'MYTHIC' },
      });
      const unknown = listingFixture({
        id: 'listing_unknown',
        characterId: 'c_unknown',
        character: { ...listingFixture().character, id: 'c_unknown' },
      });
      const mockPrisma: any = {
        marketListing: {
          count: vi.fn().mockResolvedValue(2),
          findMany: vi.fn().mockResolvedValue([mythic, unknown]),
        },
      };
      const service = new MarketService(
        mockPrisma,
        fakeCharacterService(new Map([['c1', { marketPrice: 1, rankMultiplier: 1 }]]))
      );
      const res = await service.listGlobalListings({});
      expect(res.listings.map((l) => l.divorcePrice)).toEqual([null, null]);

      const failing: any = fakeCharacterService(new Map());
      failing.getMarketPricingMetaMap = vi.fn().mockRejectedValue(new Error('boom'));
      const service2 = new MarketService(
        { marketListing: { count: vi.fn().mockResolvedValue(1), findMany: vi.fn().mockResolvedValue([listingFixture()]) } },
        failing
      );
      expect((await service2.listGlobalListings({})).listings[0].divorcePrice).toBeNull();
    });

    it('sem characterService, divorcePrice é null (compat com testes antigos)', async () => {
      const mockPrisma: any = {
        marketListing: {
          count: vi.fn().mockResolvedValue(1),
          findMany: vi.fn().mockResolvedValue([listingFixture()]),
        },
      };
      const service = new MarketService(mockPrisma);
      const res = await service.listGlobalListings({});
      expect(res.listings[0].divorcePrice).toBeNull();
      expect(res.listings[0].keys).toBe(3);
    });

    it('getWishlistListings também enriquece', async () => {
      const mockPrisma: any = {
        marketListing: { findMany: vi.fn().mockResolvedValue([listingFixture()]) },
      };
      const service = new MarketService(
        mockPrisma,
        fakeCharacterService(new Map([['c1', { marketPrice: 1, rankMultiplier: 1.5 }]]), 1.0)
      );
      const res = await service.getWishlistListings('u2');
      expect(res[0].divorcePrice).toBe(
        calculateReferenceDivorcePrice('EPIC', 3, { rankMultiplier: 1.5, inflationMultiplier: 1.0 })
      );
    });
  });

  describe('CharacterService.getReferenceDivorcePrice (página/popup)', () => {
    it('usa 1 chave, posição ao vivo (não rarityRank) e inflação injetada', async () => {
      const mockPrisma: any = {
        character: {
          count: vi
            .fn()
            // Nova ordem: total (sem OR) primeiro, depois "melhores" (com OR)
            .mockResolvedValueOnce(10)
            .mockResolvedValueOnce(0),
        },
      };
      const service = new CharacterService(mockPrisma, undefined as any);
      const price = await service.getReferenceDivorcePrice(
        { id: 'c1', baseRarity: Rarity.EPIC, rank: 1, popularityScore: 100, claimCount: 5, isActive: true },
        1.3
      );
      expect(price).toBe(
        calculateReferenceDivorcePrice('EPIC', 1, {
          rankMultiplier: calculateRankMultiplier(1, 10),
          inflationMultiplier: 1.3,
        })
      );
    });

    it('mítico é null e falha de contagem degrada para rank 1.0', async () => {
      const service = new CharacterService({ character: { count: vi.fn() } } as any, undefined as any);
      expect(await service.getReferenceDivorcePrice({ id: 'm1', baseRarity: Rarity.LEGENDARY, isMythic: true }, 1.0)).toBeNull();

      const failing = new CharacterService(
        { character: { count: vi.fn().mockRejectedValue(new Error('db down')) } } as any,
        undefined as any
      );
      expect(
        await failing.getReferenceDivorcePrice({ id: 'c2', baseRarity: Rarity.RARE, isActive: true }, 1.0)
      ).toBe(calculateReferenceDivorcePrice('RARE', 1, { rankMultiplier: 1.0, inflationMultiplier: 1.0 }));
    });
  });
});
