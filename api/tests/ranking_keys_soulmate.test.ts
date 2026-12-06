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

/**
 * GET /leaderboard/harem: chaves pontuam por raridade a partir da 2ª (1/9 do valor cheio)
 * e o Soulmate conta cheio com +15%.
 */
describe('Ranking: pontos de chaves por raridade e bônus de Soulmate', () => {
  let server: any;
  const suffix = `${Date.now()}`;
  const userId = `test_rankkeys_${suffix}`;
  const userName = `RankKeys${suffix}`;
  const married: string[] = [];

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
    await server.prisma.user.create({ data: { id: userId, name: userName, kakera: 0 } });

    const pick = (baseRarity: string) =>
      server.prisma.character.findFirst({
        where: { baseRarity, isMythic: false, isActive: true, haremEntries: { none: {} } },
        select: { id: true },
      });
    const common = await pick('COMMON');
    const rare = await pick('RARE');
    // Comum Soulmate (10 chaves) e Raro com 4 chaves
    for (const [char, keys] of [[common, 10], [rare, 4]] as const) {
      await server.prisma.haremEntry.create({ data: { userId, characterId: char.id, keys, claimedInGroup: 'test_grp_rankkeys' } });
      await server.prisma.character.update({ where: { id: char.id }, data: { claimCount: { increment: 1 } } });
      married.push(char.id);
    }
    await server.prisma.soulmate.create({ data: { userId, characterId: common.id } });
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.soulmate.deleteMany({ where: { userId } });
        await server.prisma.haremEntry.deleteMany({ where: { userId } });
        for (const id of married) {
          await server.prisma.character.update({ where: { id }, data: { claimCount: { decrement: 1 } } }).catch(() => {});
        }
        await server.prisma.user.deleteMany({ where: { id: userId } });
      }
      if (server?.redis) {
        const keys = await server.redis.keys(`cache:leaderboard:harem:*${userName.toLowerCase()}*`);
        if (keys.length) await server.redis.del(...keys);
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('soma raridade + chaves por raridade (+15% no Soulmate)', async () => {
    const res = await server.inject({ method: 'GET', url: `/leaderboard/harem?limit=5&search=${userName}` });
    expect(res.statusCode).toBe(200);
    const row = res.json().data.topHarem.find((u: any) => u.name === userName);
    expect(row).toBeTruthy();
    // Comum 2 + Raro 20 (faixa 1) + Soulmate Comum 149,5 + Raro 3 chaves extras (3*520/9 = 173,3)
    const expected = 2 + 20 + Math.floor(149.5 + (3 * 520) / 9);
    expect(row.collectionPoints).toBe(expected);
    expect(row.totalSoulmates).toBe(1);
  });
});
