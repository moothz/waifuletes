import { describe, it, expect, vi } from 'vitest';

const { CharacterService, MAX_DAILY_LIKES_PER_IP } = await import('../src/services/CharacterService.js');

function createFakeRedis() {
  const store = new Map<string, { value: string; ttl: number }>();

  return {
    store,
    ttl: vi.fn().mockImplementation(async (key: string) => {
      const entry = store.get(key);
      return entry ? entry.ttl : -2;
    }),
    set: vi.fn().mockImplementation(async (key: string, value: string, _ex?: string, ttl?: number) => {
      store.set(key, { value, ttl: ttl ?? 3600 });
      return 'OK';
    }),
    eval: vi.fn().mockImplementation(async (_script: string, _numKeys: number, key: string, ttlStr: string) => {
      const existing = store.get(key);
      const next = (existing ? Number(existing.value) : 0) + 1;
      store.set(key, { value: String(next), ttl: existing ? existing.ttl : Number(ttlStr) });
      return next;
    }),
  };
}

describe('❤️ Limite silencioso de likes por IP (MAX_DAILY_LIKES_PER_IP = 10)', () => {
  it('contabiliza os 10 primeiros likes de um IP e ignora silenciosamente do 11º em diante', async () => {
    expect(MAX_DAILY_LIKES_PER_IP).toBe(10);

    const redis = createFakeRedis();
    const chars = new Map<string, { id: string; name: string; likeCount: number; claimCount: number; rank: number | null }>();
    for (let i = 1; i <= 12; i++) {
      chars.set(`char-${i}`, { id: `char-${i}`, name: `Waifu ${i}`, likeCount: 5, claimCount: 0, rank: null });
    }

    const prismaMock = {
      character: {
        findFirst: vi.fn().mockImplementation(async ({ where }: any) => {
          const id = where?.id || where?.OR?.[0]?.id;
          return chars.get(id) ?? null;
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          const c = chars.get(where.id);
          if (!c) return null;
          return { ...c, haremEntries: [], _count: { wishlists: 0, covets: 0 } };
        }),
        update: vi.fn().mockImplementation(async ({ where, data }: any) => {
          const c = chars.get(where.id)!;
          if (data.likeCount?.increment) {
            c.likeCount += data.likeCount.increment;
          }
          return { ...c };
        }),
      },
      marketListing: { count: vi.fn().mockResolvedValue(0) },
      characterInvestment: { aggregate: vi.fn().mockResolvedValue({ _sum: { shares: 0 } }) },
      $queryRaw: vi.fn().mockResolvedValue([{ cnt: 0n }]),
    };

    const service = new CharacterService(prismaMock as any, redis as any);
    const updateScoreSpy = vi.spyOn(service, 'updateCharacterScore').mockResolvedValue(50);

    const ip = '::ffff:203.0.113.42';

    // Primeiros 10 likes devem gravar no banco normalmente
    for (let i = 1; i <= 10; i++) {
      const res = await service.likeCharacter(`user-a`, `char-${i}`, ip);
      expect(res.likeCount).toBe(6);
      expect(chars.get(`char-${i}`)!.likeCount).toBe(6);
    }
    expect(prismaMock.character.update).toHaveBeenCalledTimes(10);
    expect(updateScoreSpy).toHaveBeenCalledTimes(10);

    // 11º like do MESMO IP (mesmo com outro usuário e outro personagem):
    // devolve sucesso aparente (likeCount: 6), mas NÃO altera o banco nem chama updateCharacterScore
    const shadow11 = await service.likeCharacter('user-b', 'char-11', '203.0.113.42');
    expect(shadow11.likeCount).toBe(6);
    expect(chars.get('char-11')!.likeCount).toBe(5); // inalterado no banco!
    expect(prismaMock.character.update).toHaveBeenCalledTimes(10);
    expect(updateScoreSpy).toHaveBeenCalledTimes(10);

    // Se o mesmo usuário tentar curtir o mesmo personagem (char-11) de novo hoje, recebe o cooldown normal
    await expect(service.likeCharacter('user-b', 'char-11', '203.0.113.42')).rejects.toMatchObject({
      code: 'LIKE_ALREADY_GIVEN_TODAY',
      statusCode: 429,
    });

    // Outro IP diferente continua podendo dar likes reais normalmente
    const otherIpRes = await service.likeCharacter('user-c', 'char-12', '198.51.100.7');
    expect(otherIpRes.likeCount).toBe(6);
    expect(chars.get('char-12')!.likeCount).toBe(6);
    expect(prismaMock.character.update).toHaveBeenCalledTimes(11);
    expect(updateScoreSpy).toHaveBeenCalledTimes(11);
  });
});
