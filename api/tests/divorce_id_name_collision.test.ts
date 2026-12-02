import { describe, it, expect, beforeEach } from 'vitest';
import { DivorceService } from '../src/services/DivorceService.js';

interface MockEntry {
  id: string;
  userId: string;
  characterId: string;
  keys: number;
  isLocked: boolean;
  collection: any;
  character: {
    id: string;
    name: string;
    series: string;
    baseRarity: 'COMMON' | 'UNCOMMON' | 'RARE' | 'EPIC' | 'LEGENDARY';
    isMythic: boolean;
    rank: number | null;
    popularityScore: number;
    claimCount: number;
  };
}

function createInMemoryPrisma(initialEntries: MockEntry[]) {
  const entries = [...initialEntries];
  const deletedIds: string[] = [];
  let userKakera = 100000;

  const prisma: any = {
    deletedIds,
    entries,
    haremEntry: {
      findUnique: async ({ where }: any) => {
        const key = where?.userId_characterId;
        if (!key) return null;
        return entries.find((e) => e.userId === key.userId && e.characterId === key.characterId) || null;
      },
      findMany: async ({ where, take }: any) => {
        const nameEq = where?.character?.name?.equals;
        let result = entries.filter((e) => {
          if (where?.userId && e.userId !== where.userId) return false;
          if (nameEq) {
            return e.character.name.toLowerCase() === String(nameEq).toLowerCase();
          }
          return true;
        });
        if (typeof take === 'number') result = result.slice(0, take);
        return result;
      },
      delete: async ({ where }: any) => {
        const idx = entries.findIndex((e) => e.id === where.id);
        if (idx >= 0) {
          const [removed] = entries.splice(idx, 1);
          deletedIds.push(removed.characterId);
          return removed;
        }
        throw new Error('Not found');
      },
    },
    soulmate: {
      findUnique: async () => null,
      deleteMany: async () => ({ count: 0 }),
    },
    character: {
      count: async () => 100,
    },
    marketListing: {
      findMany: async () => [],
    },
    user: {
      update: async ({ data }: any) => {
        userKakera += data?.kakera?.increment || 0;
        return { id: 'user_1', kakera: userKakera };
      },
    },
    kakeraTransaction: {
      create: async ({ data }: any) => data,
    },
    $queryRaw: async () => [{ count: 10n }],
    $executeRaw: async () => 1,
    $transaction: async (fn: any) => fn(prisma),
  };

  return prisma;
}

describe('DivorceService - Colisão entre characterId curto e name de outro personagem', () => {
  let mockRedis: any;

  const astaLegendary: MockEntry = {
    id: 'entry_asta_bc',
    userId: 'user_1',
    characterId: 'asta-black-clover',
    keys: 1,
    isLocked: false,
    collection: null,
    character: {
      id: 'asta-black-clover',
      name: 'Asta',
      series: 'Black Clover',
      baseRarity: 'LEGENDARY',
      isMythic: false,
      rank: 101,
      popularityScore: 9500,
      claimCount: 1,
    },
  };

  const astaRare: MockEntry = {
    id: 'entry_asta_helck',
    userId: 'user_1',
    characterId: 'asta',
    keys: 1,
    isLocked: false,
    collection: null,
    character: {
      id: 'asta',
      name: 'Asta',
      series: 'Helck',
      baseRarity: 'RARE',
      isMythic: false,
      rank: null,
      popularityScore: 100,
      claimCount: 1,
    },
  };

  const astaEpic: MockEntry = {
    id: 'entry_asta_hsr',
    userId: 'user_1',
    characterId: 'asta-hsr',
    keys: 1,
    isLocked: false,
    collection: null,
    character: {
      id: 'asta-hsr',
      name: 'Asta',
      series: 'Honkai: Star Rail',
      baseRarity: 'EPIC',
      isMythic: false,
      rank: 4688,
      popularityScore: 2000,
      claimCount: 1,
    },
  };

  beforeEach(() => {
    mockRedis = {
      get: async () => null,
      set: async () => 'OK',
      exists: async () => 0,
      incr: async () => 1,
      expire: async () => 1,
    };
  });

  it('previewDivorce("asta") deve retornar exatamente o personagem de id "asta" (Helck, RARE) mesmo com "asta-black-clover" listado antes', async () => {
    const prisma = createInMemoryPrisma([astaLegendary, astaRare]);
    const service = new DivorceService(prisma, undefined, mockRedis);

    const preview = await service.previewDivorce('user_1', 'asta');

    expect(preview.character.id).toBe('asta');
    expect(preview.character.series).toBe('Helck');
    expect(preview.character.rarity).toBe('RARE');
  });

  it('divorce("asta") deve divorciar exclusivamente "asta" (Helck, RARE) e manter "asta-black-clover" (LEGENDARY) no harém', async () => {
    const prisma = createInMemoryPrisma([astaLegendary, astaRare]);
    const service = new DivorceService(prisma, undefined, mockRedis);

    const res = await service.divorce('user_1', 'asta');

    expect(res.success).toBe(true);
    expect(res.data?.character.id).toBe('asta');
    expect(res.data?.character.rarity).toBe('RARE');
    expect(prisma.deletedIds).toEqual(['asta']);
    expect(prisma.entries.map((e: MockEntry) => e.characterId)).toEqual(['asta-black-clover']);
  });

  it('divorce("ASTA") com maiúsculas deve priorizar o id normalizado "asta" antes do fallback por nome', async () => {
    const prisma = createInMemoryPrisma([astaLegendary, astaRare]);
    const service = new DivorceService(prisma, undefined, mockRedis);

    const res = await service.divorce('user_1', 'ASTA');

    expect(res.success).toBe(true);
    expect(res.data?.character.id).toBe('asta');
    expect(prisma.deletedIds).toEqual(['asta']);
  });

  it('forceDivorce("asta") deve remover exclusivamente "asta" e preservar "asta-black-clover"', async () => {
    const prisma = createInMemoryPrisma([astaLegendary, astaRare]);
    const service = new DivorceService(prisma, undefined, mockRedis);

    const res = await service.forceDivorce('user_1', 'asta');

    expect(res.success).toBe(true);
    expect(prisma.deletedIds).toEqual(['asta']);
    expect(prisma.entries.map((e: MockEntry) => e.characterId)).toEqual(['asta-black-clover']);
  });

  it('divorce("Asta") quando não existe id exato "asta" mas há 2 personagens chamados "Asta" deve retornar AMBIGUOUS_CHARACTER_NAME sem deletar nenhum', async () => {
    const prisma = createInMemoryPrisma([astaLegendary, astaEpic]);
    const service = new DivorceService(prisma, undefined, mockRedis);

    const res = await service.divorce('user_1', 'Asta');

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe('AMBIGUOUS_CHARACTER_NAME');
    expect(res.error?.message).toContain('asta-black-clover');
    expect(res.error?.message).toContain('asta-hsr');
    expect(prisma.deletedIds).toEqual([]);
    expect(prisma.entries).toHaveLength(2);
  });

  it('divorce("Asta") quando há apenas um personagem chamado "Asta" no harém deve funcionar normalmente via fallback por nome', async () => {
    const prisma = createInMemoryPrisma([astaLegendary]);
    const service = new DivorceService(prisma, undefined, mockRedis);

    const res = await service.divorce('user_1', 'Asta');

    expect(res.success).toBe(true);
    expect(res.data?.character.id).toBe('asta-black-clover');
    expect(prisma.deletedIds).toEqual(['asta-black-clover']);
  });
});
