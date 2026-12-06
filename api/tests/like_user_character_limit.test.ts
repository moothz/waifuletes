/**
 * ❤️ Teto definitivo de likes por conta em um personagem (likes orgânicos)
 *
 * Camada 2 do likeCharacter: além do 1 like/dia (cooldown até as 04:00) e do
 * limite global por IP (MAX_LIKES_PER_IP), cada conta só contribui com
 * MAX_LIKES_PER_USER_PER_CHARACTER likes reais (padrão 10, configurável via
 * LIKE_USER_CHARACTER_LIFETIME_LIMIT) em cada personagem. Excedeu o teto:
 * o like é ignorado silenciosamente no banco, mas a interface recebe
 * resposta normal (mesmo padrão do limite por IP).
 */
import { describe, it, expect, vi } from 'vitest';

const { CharacterService, MAX_LIKES_PER_USER_PER_CHARACTER } = await import(
  '../src/services/CharacterService.js'
);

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
    incr: vi.fn().mockImplementation(async (key: string) => {
      const existing = store.get(key);
      const next = (existing ? Number(existing.value) : 0) + 1;
      store.set(key, { value: String(next), ttl: -1 }); // sem expiração (teto definitivo)
      return next;
    }),
    // Simula a virada do dia (04:00): apaga os cooldowns diários, mas mantém
    // os contadores definitivos (likes:lifetime:*) e por IP.
    clearDailyCooldowns: () => {
      for (const key of [...store.keys()]) {
        if (key.startsWith('cooldown:like:')) store.delete(key);
      }
    },
  };
}

describe(`🚫 Teto de likes por conta em um personagem (padrão: ${MAX_LIKES_PER_USER_PER_CHARACTER})`, () => {
  it('cada conta contribui com o teto de likes reais no mesmo personagem e depois é ignorada silenciosamente', async () => {
    expect(MAX_LIKES_PER_USER_PER_CHARACTER).toBeGreaterThanOrEqual(1);

    const redis = createFakeRedis();
    const char = { id: 'char-unica', name: 'Waifu Única', likeCount: 0, claimCount: 0, rank: null };
    const charOutro = { id: 'char-outro', name: 'Waifu Outra', likeCount: 0, claimCount: 0, rank: null };
    const charsById: Record<string, typeof char> = {
      'char-unica': char,
      'char-outro': charOutro,
    };

    const prismaMock = {
      character: {
        findFirst: vi.fn().mockImplementation(async ({ where }: any) => {
          const id = where?.id || where?.OR?.[0]?.id;
          return charsById[id] ? { ...charsById[id] } : null;
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }: any) =>
          charsById[where.id]
            ? { ...charsById[where.id], haremEntries: [], _count: { wishlists: 0, covets: 0 } }
            : null
        ),
        update: vi.fn().mockImplementation(async ({ where, data }: any) => {
          const target = charsById[where.id];
          if (target && data.likeCount?.increment) target.likeCount += data.likeCount.increment;
          return { ...target };
        }),
      },
      marketListing: { count: vi.fn().mockResolvedValue(0) },
      characterInvestment: { aggregate: vi.fn().mockResolvedValue({ _sum: { shares: 0 } }) },
      $queryRaw: vi.fn().mockResolvedValue([{ cnt: 0n }]),
    };

    const service = new CharacterService(prismaMock as any, redis as any);
    const updateScoreSpy = vi.spyOn(service, 'updateCharacterScore').mockResolvedValue(0);

    // Cada like usa um IP distinto para o teto por IP (10 por vida) não interferir.
    let ipSeq = 0;
    const nextIp = () => `203.0.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

    // Likes diários da MESMA conta no MESMO personagem até o teto
    for (let i = 1; i <= MAX_LIKES_PER_USER_PER_CHARACTER; i++) {
      const res = await service.likeCharacter('user-spam', 'char-unica', nextIp());
      expect(res.likeCount).toBe(i);
      expect(char.likeCount).toBe(i);
      redis.clearDailyCooldowns(); // simula a virada das 04:00
    }
    expect(prismaMock.character.update).toHaveBeenCalledTimes(MAX_LIKES_PER_USER_PER_CHARACTER);

    // Like além do teto (mesma conta, mesmo personagem): sucesso aparente, banco intocado
    const capped = await service.likeCharacter('user-spam', 'char-unica', nextIp());
    expect(capped.likeCount).toBe(char.likeCount + 1); // resposta aparente
    expect(prismaMock.character.update).toHaveBeenCalledTimes(MAX_LIKES_PER_USER_PER_CHARACTER);
    expect(updateScoreSpy).toHaveBeenCalledTimes(MAX_LIKES_PER_USER_PER_CHARACTER);

    // Outra conta ODAVA tem o próprio teto (não herda o estouro da primeira)
    const otherUser = await service.likeCharacter('user-novo', 'char-unica', nextIp());
    expect(otherUser.likeCount).toBe(MAX_LIKES_PER_USER_PER_CHARACTER + 1);
    expect(char.likeCount).toBe(MAX_LIKES_PER_USER_PER_CHARACTER + 1);
    expect(prismaMock.character.update).toHaveBeenCalledTimes(MAX_LIKES_PER_USER_PER_CHARACTER + 1);

    // Mesma conta em OUTRO personagem continua orgânica (teto é por par conta+personagem)
    const otherChar = await service.likeCharacter('user-spam', 'char-outro', nextIp());
    expect(otherChar.likeCount).toBe(1);
    expect(charOutro.likeCount).toBe(1);
  });

  it('limite por IP tem precedência: estouro de IP não consome o teto da conta', async () => {
    const redis = createFakeRedis();
    const char = { id: 'char-ip', name: 'Waifu IP', likeCount: 0, claimCount: 0, rank: null };

    const prismaMock = {
      character: {
        findFirst: vi.fn().mockImplementation(async () => ({ ...char })),
        findUnique: vi.fn().mockImplementation(async () => ({ ...char, haremEntries: [], _count: { wishlists: 0, covets: 0 } })),
        update: vi.fn().mockImplementation(async ({ data }: any) => {
          if (data.likeCount?.increment) char.likeCount += data.likeCount.increment;
          return { ...char };
        }),
      },
      marketListing: { count: vi.fn().mockResolvedValue(0) },
      characterInvestment: { aggregate: vi.fn().mockResolvedValue({ _sum: { shares: 0 } }) },
      $queryRaw: vi.fn().mockResolvedValue([{ cnt: 0n }]),
    };

    const service = new CharacterService(prismaMock as any, redis as any);
    vi.spyOn(service, 'updateCharacterScore').mockResolvedValue(0);

    const sharedIp = '198.51.100.9';

    // 10 likes do mesmo IP em personagens diferentes: todos reais
    for (let i = 1; i <= 10; i++) {
      char.id = `char-ip-${i}`;
      await service.likeCharacter(`user-${i}`, char.id, sharedIp);
      redis.clearDailyCooldowns();
    }
    expect(prismaMock.character.update).toHaveBeenCalledTimes(10);

    // 11º like do IP: ignorado silenciosamente e NÃO consome o teto da conta nova
    const before = char.likeCount;
    char.id = 'char-ip-extra';
    const shadow = await service.likeCharacter('user-extra', 'char-ip-extra', sharedIp);
    expect(shadow.likeCount).toBe(before + 1);
    expect(prismaMock.character.update).toHaveBeenCalledTimes(10);

    // O mesmo usuário em outro IP ainda tem o teto completo de likes no personagem
    char.id = 'char-ip-final';
    const organic = await service.likeCharacter('user-extra', 'char-ip-final', '203.0.113.200');
    expect(organic.likeCount).toBe(before + 1);
    expect(prismaMock.character.update).toHaveBeenCalledTimes(11);
  });
});