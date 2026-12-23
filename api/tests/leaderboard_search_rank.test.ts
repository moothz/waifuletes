import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}
if (process.env.REDIS_URL?.startsWith('redis://:')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis://:', 'redis://default:');
}

/**
 * Feedback #122: buscar um jogador nos rankings web não pode mostrá-lo em 1º
 * lugar. `rank` deve ser a posição global (antes da busca/limit), não a
 * posição entre os correspondidos à busca.
 */
describe('Leaderboard: rank global na busca (feedback #122)', () => {
  let server: any;
  const suffix = `${Date.now()}`;
  const topUserId = `test_ranksearch_top_${suffix}`;
  const lowUserId = `test_ranksearch_low_${suffix}`;
  const topName = `RankSearchTop${suffix}`;
  const lowName = `RankSearchLow${suffix}`;
  const haremTopId = `test_ranksearch_harem_top_${suffix}`;
  const haremLowId = `test_ranksearch_harem_low_${suffix}`;
  const haremTopName = `RankSearchHaremTop${suffix}`;
  const haremLowName = `RankSearchHaremLow${suffix}`;
  const married: string[] = [];

  const pickFree = (baseRarity: string) =>
    server.prisma.character.findFirst({
      where: { baseRarity, isMythic: false, isActive: true, haremEntries: { none: {} } },
      select: { id: true },
    });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
    // Limpa o cache do ranking sem busca para não ler resultado pré-fix.
    await server.redis.del('cache:leaderboard:users:3');

    // Kakera: topo bem acima do máximo real; alvo bem abaixo.
    await server.prisma.user.create({ data: { id: topUserId, name: topName, kakera: 999999999 } });
    await server.prisma.user.create({ data: { id: lowUserId, name: lowName, kakera: 1 } });

    // Harém: lendário (200 pts) acima de comum (2 pts).
    await server.prisma.user.create({ data: { id: haremTopId, name: haremTopName, kakera: 0 } });
    await server.prisma.user.create({ data: { id: haremLowId, name: haremLowName, kakera: 0 } });
    const legendary = await pickFree('LEGENDARY');
    const common = await pickFree('COMMON');
    expect(legendary).toBeTruthy();
    expect(common).toBeTruthy();
    for (const [userId, char] of [
      [haremTopId, legendary],
      [haremLowId, common],
    ] as const) {
      await server.prisma.haremEntry.create({
        data: { userId, characterId: char.id, keys: 1, claimedInGroup: 'test_grp_ranksearch' },
      });
      await server.prisma.character.update({ where: { id: char.id }, data: { claimCount: { increment: 1 } } });
      married.push(char.id);
    }
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.haremEntry.deleteMany({
          where: { userId: { in: [haremTopId, haremLowId] } },
        });
        for (const id of married) {
          await server.prisma.character.update({ where: { id }, data: { claimCount: { decrement: 1 } } }).catch(() => {});
        }
        await server.prisma.user.deleteMany({
          where: { id: { in: [topUserId, lowUserId, haremTopId, haremLowId] } },
        });
      }
      if (server?.redis) {
        const keys = await server.redis.keys(`cache:leaderboard:*ranksearch*`);
        if (keys.length) await server.redis.del(...keys);
        await server.redis.del('cache:leaderboard:users:3');
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('GET /leaderboard/users sem busca retorna ranks 1..N', async () => {
    const res = await server.inject({ method: 'GET', url: '/leaderboard/users?limit=3' });
    expect(res.statusCode).toBe(200);
    const rows = res.json().data.topRich;
    expect(rows.map((u: any) => u.rank)).toEqual([1, 2, 3]);
  });

  it('GET /leaderboard/users com busca retorna o rank global (>1 para jogador fora do topo)', async () => {
    const res = await server.inject({ method: 'GET', url: `/leaderboard/users?search=${lowName}` });
    expect(res.statusCode).toBe(200);
    const rows = res.json().data.topRich;
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe(lowName);
    expect(rows[0].rank).toBeGreaterThan(1);
  });

  it('GET /leaderboard/users com busca pelo topo retorna rank 1', async () => {
    const res = await server.inject({ method: 'GET', url: `/leaderboard/users?search=${topName}` });
    expect(res.statusCode).toBe(200);
    const rows = res.json().data.topRich;
    expect(rows).toHaveLength(1);
    expect(rows[0].rank).toBe(1);
  });

  it('GET /leaderboard/harem com busca retorna o rank global (>1 para harém fraco)', async () => {
    const res = await server.inject({ method: 'GET', url: `/leaderboard/harem?limit=5&search=${haremLowName}` });
    expect(res.statusCode).toBe(200);
    const rows = res.json().data.topHarem;
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe(haremLowName);
    expect(rows[0].rank).toBeGreaterThan(1);
  });

  it('GET /leaderboard/harem preserva a ordem global entre buscados', async () => {
    const [topRes, lowRes] = await Promise.all([
      server.inject({ method: 'GET', url: `/leaderboard/harem?limit=5&search=${haremTopName}` }),
      server.inject({ method: 'GET', url: `/leaderboard/harem?limit=5&search=${haremLowName}` }),
    ]);
    const topRow = topRes.json().data.topHarem[0];
    const lowRow = lowRes.json().data.topHarem[0];
    expect(topRow.rank).toBeLessThan(lowRow.rank);
  });
});
