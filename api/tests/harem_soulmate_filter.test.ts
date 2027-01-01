import { describe, it, expect } from 'vitest';
import { HaremService } from '../src/services/HaremService.js';

/**
 * Feedback #208: `GET /harem/:userId?soulmate=true` deve filtrar no servidor
 * (antes da paginação) por chaves suficientes OU registro em `soulmates`.
 */

const mockCharService: any = {
  getRandomImageUrl: (_id: string, urls: string[]) => urls[0],
  formatImageUrl: (_id: string, img: string) => `/media/characters/${_id}/${img}`,
};

function haremEntry(id: string, keys: number) {
  return {
    id,
    characterId: id,
    userId: 'user_1',
    claimedAt: new Date('2026-01-01T00:00:00Z'),
    marriedAt: null,
    claimedInGroup: null,
    keys,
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
      imageUrls: ['a.jpg'],
      _count: { wishlists: 0 },
    },
  };
}

function makeSvc(captured: { where?: any }) {
  const mockPrisma: any = {
    haremEntry: {
      count: async (args: any) => {
        captured.where = args.where;
        return 1;
      },
      findMany: async () => [haremEntry('char_record_only', 2), haremEntry('char_by_keys', 10)],
    },
    soulmate: {
      findMany: async () => [{ characterId: 'char_record_only', becameSoulmateAt: new Date('2026-02-01T00:00:00Z') }],
    },
  };
  return new HaremService(mockPrisma, mockCharService);
}

describe('Filtro de soulmates em getUserHarem (feedback #208)', () => {
  it('onlySoulmates=true monta OR (chaves >= teto OU registro) e marca isSoulmate dos dois caminhos', async () => {
    const captured: { where?: any } = {};
    const svc = makeSvc(captured);

    const result = await svc.getUserHarem('user_1', 1, 20, 'keys', false, undefined, true, true);

    expect(captured.where.OR).toEqual([
      { keys: { gte: 10 } },
      { characterId: { in: ['char_record_only'] } },
    ]);
    expect(result.total).toBe(1);
    const byId = new Map(result.data.map((d: any) => [d.character.id, d]));
    expect(byId.get('char_record_only')?.isSoulmate).toBe(true);
    expect(byId.get('char_by_keys')?.isSoulmate).toBe(true);
    expect(byId.get('char_record_only')?.becameSoulmateAt).toEqual(new Date('2026-02-01T00:00:00Z'));
  });

  it('sem onlySoulmates, o where não ganha OR', async () => {
    const captured: { where?: any } = {};
    const svc = makeSvc(captured);

    await svc.getUserHarem('user_1', 1, 20, 'keys');

    expect(captured.where.OR).toBeUndefined();
    expect(captured.where.userId).toBe('user_1');
  });

  it('onlySoulmates=true sem registros em soulmates não envia characterId IN vazio', async () => {
    const captured: { where?: any } = {};
    const mockPrisma: any = {
      haremEntry: {
        count: async (args: any) => {
          captured.where = args.where;
          return 0;
        },
        findMany: async () => [],
      },
      soulmate: {
        findMany: async () => [],
      },
    };
    const svc = new HaremService(mockPrisma, mockCharService);

    await svc.getUserHarem('user_1', 1, 20, 'keys', false, undefined, true, true);

    expect(captured.where.OR).toEqual([{ keys: { gte: 10 } }]);
  });
});
