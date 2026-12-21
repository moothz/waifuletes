import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HaremService } from '../src/services/HaremService.js';

describe('Harem Sorting — Soulmates e Raridades', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('deve ordenar Soulmates no topo acima de Lendários e Épicos quando limit=0', async () => {
    const mockEntries = [
      {
        id: 'entry-legendary',
        characterId: 'char-legendary',
        userId: 'user-1',
        claimedAt: new Date(),
        claimedInGroup: 'group-1',
        keys: 1,
        isFavorite: false,
        isLocked: false,
        note: null,
        collectionId: null,
        collection: null,
        pinnedPhoto: null,
        character: {
          id: 'char-legendary',
          name: 'Waifu Lendária',
          series: 'Anime A',
          baseRarity: 'LEGENDARY',
          isMythic: false,
          imageUrls: ['img1.jpg'],
          claimCount: 50,
          _count: { wishlists: 10 },
        },
      },
      {
        id: 'entry-soulmate-common',
        characterId: 'char-soulmate-common',
        userId: 'user-1',
        claimedAt: new Date(),
        claimedInGroup: 'group-1',
        keys: 10,
        isFavorite: false,
        isLocked: false,
        note: null,
        collectionId: null,
        collection: null,
        pinnedPhoto: null,
        character: {
          id: 'char-soulmate-common',
          name: 'Waifu Soulmate Comum',
          series: 'Anime B',
          baseRarity: 'COMMON',
          isMythic: false,
          imageUrls: ['img2.jpg'],
          claimCount: 5,
          _count: { wishlists: 2 },
        },
      },
      {
        id: 'entry-epic',
        characterId: 'char-epic',
        userId: 'user-1',
        claimedAt: new Date(),
        claimedInGroup: 'group-1',
        keys: 3,
        isFavorite: false,
        isLocked: false,
        note: null,
        collectionId: null,
        collection: null,
        pinnedPhoto: null,
        character: {
          id: 'char-epic',
          name: 'Waifu Épica',
          series: 'Anime C',
          baseRarity: 'EPIC',
          isMythic: false,
          imageUrls: ['img3.jpg'],
          claimCount: 20,
          _count: { wishlists: 5 },
        },
      },
      {
        id: 'entry-soulmate-rare',
        characterId: 'char-soulmate-rare',
        userId: 'user-1',
        claimedAt: new Date(),
        claimedInGroup: 'group-1',
        keys: 15,
        isFavorite: true,
        isLocked: false,
        note: null,
        collectionId: null,
        collection: null,
        pinnedPhoto: null,
        character: {
          id: 'char-soulmate-rare',
          name: 'Waifu Soulmate Rara Favorita',
          series: 'Anime D',
          baseRarity: 'RARE',
          isMythic: false,
          imageUrls: ['img4.jpg'],
          claimCount: 15,
          _count: { wishlists: 8 },
        },
      },
    ];

    const mockPrisma: any = {
      haremEntry: {
        findMany: vi.fn().mockResolvedValue(mockEntries),
        count: vi.fn().mockResolvedValue(mockEntries.length),
      },
      soulmate: {
        findMany: vi.fn().mockResolvedValue([{ characterId: 'char-soulmate-common' }, { characterId: 'char-soulmate-rare' }]),
      },
    };
    const mockCharService: any = {
      formatImageUrl: vi.fn((_id, u) => u),
      getRandomImageUrl: vi.fn((_id, imgs) => imgs?.[0] || ''),
    };

    const service = new HaremService(mockPrisma, mockCharService);
    const result = await service.getUserHarem('user-1', 1, 0, 'keys');

    expect(result.data).toHaveLength(4);

    // Soulmate favorita deve vir primeiro
    expect(result.data[0].id).toBe('entry-soulmate-rare');
    expect(result.data[0].isSoulmate).toBe(true);

    // Segunda Soulmate (comum, 10 chaves)
    expect(result.data[1].id).toBe('entry-soulmate-common');
    expect(result.data[1].isSoulmate).toBe(true);

    // Em seguida, os não-soulmates por raridade: Lendário > Épico
    expect(result.data[2].id).toBe('entry-legendary');
    expect(result.data[2].isSoulmate).toBe(false);

    expect(result.data[3].id).toBe('entry-epic');
    expect(result.data[3].isSoulmate).toBe(false);
  });

  it('deve ordenar por data de casamento ascendente (mais antigos primeiro) com sort=date-asc', async () => {
    const mockPrisma: any = {
      haremEntry: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
      soulmate: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const mockCharService: any = {
      formatImageUrl: vi.fn((_id, u) => u),
      getRandomImageUrl: vi.fn((_id, imgs) => imgs?.[0] || ''),
    };

    const service = new HaremService(mockPrisma, mockCharService);
    await service.getUserHarem('user-1', 1, 20, 'date-asc');

    const orderBy = mockPrisma.haremEntry.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual([
      { character: { isMythic: 'desc' } },
      { isFavorite: 'desc' },
      { claimedAt: 'asc' },
    ]);
  });

  it('deve manter sort=date como mais recentes primeiro (legado)', async () => {
    const mockPrisma: any = {
      haremEntry: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
      soulmate: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const mockCharService: any = {
      formatImageUrl: vi.fn((_id, u) => u),
      getRandomImageUrl: vi.fn((_id, imgs) => imgs?.[0] || ''),
    };

    const service = new HaremService(mockPrisma, mockCharService);
    await service.getUserHarem('user-1', 1, 20, 'date');

    const orderBy = mockPrisma.haremEntry.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual([
      { character: { isMythic: 'desc' } },
      { isFavorite: 'desc' },
      { claimedAt: 'desc' },
    ]);
  });

  it('deve expor becameSoulmateAt (linha soulmates) com fallback claimedAt para 10+ chaves', async () => {
    const becameAt = new Date('2026-12-10T20:00:00.000Z');
    const claimedAt = new Date('2026-11-25T22:00:00.000Z');
    const makeEntry = (id: string, characterId: string, keys: number) => ({
      id,
      characterId,
      userId: 'user-1',
      claimedAt,
      claimedInGroup: 'group-1',
      keys,
      isFavorite: false,
      isLocked: false,
      note: null,
      collectionId: null,
      collection: null,
      pinnedPhoto: null,
      character: {
        id: characterId,
        name: `Personagem ${characterId}`,
        series: 'Serie',
        baseRarity: 'COMMON',
        isMythic: false,
        imageUrls: ['img.jpg'],
        claimCount: 1,
        _count: { wishlists: 0 },
      },
    });
    const mockEntries = [
      makeEntry('entry-soulmate-row', 'char-row', 12),
      makeEntry('entry-soulmate-keys', 'char-keys', 10),
      makeEntry('entry-plain', 'char-plain', 3),
    ];
    const mockPrisma: any = {
      haremEntry: {
        findMany: vi.fn().mockResolvedValue(mockEntries),
        count: vi.fn().mockResolvedValue(mockEntries.length),
      },
      soulmate: {
        findMany: vi.fn().mockResolvedValue([
          { characterId: 'char-row', becameSoulmateAt: becameAt },
        ]),
      },
    };
    const mockCharService: any = {
      formatImageUrl: vi.fn((_id, u) => u),
      getRandomImageUrl: vi.fn((_id, imgs) => imgs?.[0] || ''),
    };

    const service = new HaremService(mockPrisma, mockCharService);
    const result = await service.getUserHarem('user-1', 1, 20, 'keys');
    const byId = new Map(result.data.map((d: any) => [d.id, d]));

    expect(byId.get('entry-soulmate-row')!.becameSoulmateAt).toEqual(becameAt);
    expect(byId.get('entry-soulmate-keys')!.becameSoulmateAt).toEqual(claimedAt);
    expect(byId.get('entry-plain')!.becameSoulmateAt).toBeNull();
    expect(byId.get('entry-plain')!.isSoulmate).toBe(false);
  });
});
