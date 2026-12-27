import { describe, it, expect } from 'vitest';
import { HaremService } from '../src/services/HaremService.js';
import { WishlistService } from '../src/services/WishlistService.js';

/**
 * Feedback #161: o painel web baixava harém/wishlist inteiros com
 * `imageUrls[]` completo (limit=0), travando o mobile em contas grandes.
 * O modo leve (`includeImages=false`) deve manter só `imageUrl`.
 */

const mockCharService: any = {
  getRandomImageUrl: (_id: string, urls: string[]) => urls[0],
  formatImageUrl: (_id: string, img: string) => `/media/characters/${_id}/${img}`,
};

function haremEntry(id: string) {
  return {
    id,
    characterId: id,
    userId: 'user_1',
    claimedAt: new Date('2026-01-01T00:00:00Z'),
    marriedAt: null,
    claimedInGroup: null,
    keys: 1,
    isFavorite: false,
    isLocked: false,
    note: null,
    collectionId: null,
    pinnedPhoto: null,
    equippedBorderId: null,
    borderOrnamentOff: false,
    collection: null,
    equippedBorder: null,
    character: {
      id,
      name: `Char ${id}`,
      series: 'Test Series',
      baseRarity: 'COMMON',
      isMythic: false,
      claimCount: 1,
      imageUrls: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'],
      _count: { wishlists: 3 },
    },
  };
}

function wishlistEntry(id: string) {
  return {
    id: `wish_${id}`,
    userId: 'user_1',
    characterId: id,
    isStarWish: false,
    addedAt: new Date('2026-01-01T00:00:00Z'),
    character: {
      id,
      name: `Char ${id}`,
      series: 'Test Series',
      baseRarity: 'COMMON',
      imageUrls: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg'],
      _count: { wishlists: 3 },
      marketListings: [],
      haremEntries: [],
    },
  };
}

describe('📦 Payload leve de harém/wishlist (feedback #161)', () => {
  it('getUserHarem com includeImages=false omite imageUrls[] e mantém imageUrl', async () => {
    const mockPrisma: any = {
      haremEntry: {
        count: async () => 2,
        findMany: async () => [haremEntry('char_1'), haremEntry('char_2')],
      },
      soulmate: { findMany: async () => [] },
    };
    const svc = new HaremService(mockPrisma, mockCharService);

    const light = await svc.getUserHarem('user_1', 1, 0, 'keys', false, undefined, false);
    expect(light.total).toBe(2);
    expect(light.data).toHaveLength(2);
    for (const item of light.data as any[]) {
      expect(item.character.imageUrl).toBe('a.jpg');
      expect('imageUrls' in item.character).toBe(false);
    }

    // Default (sem flag) continua completo — retrocompatibilidade da rota privada.
    const full = await svc.getUserHarem('user_1', 1, 0, 'keys');
    expect((full.data[0] as any).character.imageUrls).toHaveLength(5);
  });

  it('getWishlistPaged com includeImages=false omite imageUrls[] e mantém imageUrl', async () => {
    const mockPrisma: any = {
      wishlistEntry: {
        count: async () => 1,
        findMany: async () => [wishlistEntry('char_1')],
      },
    };
    const svc = new WishlistService(mockPrisma, mockCharService);

    const light = await svc.getWishlistPaged('user_1', { limit: 50, includeImages: false });
    expect(light.total).toBe(1);
    const char = (light.data[0] as any).character;
    expect(char.imageUrl).toBe('a.jpg');
    expect('imageUrls' in char).toBe(false);

    const full = await svc.getWishlistPaged('user_1', { limit: 50 });
    expect((full.data[0] as any).character.imageUrls).toHaveLength(5);
  });
});
