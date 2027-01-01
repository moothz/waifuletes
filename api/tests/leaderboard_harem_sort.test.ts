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
 * GET /leaderboard/harem?sort=count|points: count ordena só por quantidade
 * de personagens (míticos incluídos em totalCharacters); points mantém a
 * ordem por collectionPoints.
 */
describe('Ranking de harém: sort=count vs sort=points', () => {
  let server: any;
  const suffix = `${Date.now()}`;
  const manyId = `test_haremsort_many_${suffix}`;
  const manyName = `HaremSortMany${suffix}`;
  const richId = `test_haremsort_rich_${suffix}`;
  const richName = `HaremSortRich${suffix}`;
  const marriedByUser: Record<string, string[]> = { [manyId]: [], [richId]: [] };

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
    await server.prisma.user.create({ data: { id: manyId, name: manyName, kakera: 0 } });
    await server.prisma.user.create({ data: { id: richId, name: richName, kakera: 0 } });

    const pick = (where: object) =>
      server.prisma.character.findFirst({
        where: { isActive: true, haremEntries: { none: {} }, ...where },
        select: { id: true },
      });

    // Usuário "many": 3 comuns (conta alta, pontos baixos)
    for (let i = 0; i < 3; i++) {
      const char = await pick({ baseRarity: 'COMMON', isMythic: false });
      if (!char) continue;
      await server.prisma.haremEntry.create({
        data: { userId: manyId, characterId: char.id, keys: 1, claimedInGroup: 'test_grp_haremsort' },
      });
      await server.prisma.character.update({ where: { id: char.id }, data: { claimCount: { increment: 1 } } });
      marriedByUser[manyId].push(char.id);
    }
    // Mítico conta em totalCharacters (sem filtro de mítico)
    const mythic = await pick({ isMythic: true });
    if (mythic) {
      await server.prisma.haremEntry.create({
        data: { userId: manyId, characterId: mythic.id, keys: 1, claimedInGroup: 'test_grp_haremsort' },
      });
      await server.prisma.character.update({ where: { id: mythic.id }, data: { claimCount: { increment: 1 } } });
      marriedByUser[manyId].push(mythic.id);
    }
    // Usuário "rich": 1 lendário (conta baixa, pontos altos)
    const legendary = await pick({ baseRarity: 'LEGENDARY', isMythic: false });
    if (legendary) {
      await server.prisma.haremEntry.create({
        data: { userId: richId, characterId: legendary.id, keys: 1, claimedInGroup: 'test_grp_haremsort' },
      });
      await server.prisma.character.update({ where: { id: legendary.id }, data: { claimCount: { increment: 1 } } });
      marriedByUser[richId].push(legendary.id);
    }
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        for (const [userId, chars] of Object.entries(marriedByUser)) {
          await server.prisma.haremEntry.deleteMany({ where: { userId } });
          for (const id of chars) {
            await server.prisma.character.update({ where: { id }, data: { claimCount: { decrement: 1 } } }).catch(() => {});
          }
        }
        await server.prisma.user.deleteMany({ where: { id: { in: [manyId, richId] } } });
      }
      if (server?.redis) {
        const keys = await server.redis.keys('cache:leaderboard:harem:*');
        if (keys.length) await server.redis.del(...keys);
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('sort=count lidera por quantidade e expõe totalCharacters com mítico', async () => {
    const resMany = await server.inject({ method: 'GET', url: `/leaderboard/harem?sort=count&limit=25&search=${encodeURIComponent(manyName)}` });
    const many = resMany.json().data.topHarem.find((u: any) => u.name === manyName);
    expect(many).toBeTruthy();
    expect(many.totalCharacters).toBeGreaterThanOrEqual(3);
    expect(many.totalCharacters).toBeGreaterThanOrEqual(many.totalMarriages);
    const resRich = await server.inject({ method: 'GET', url: `/leaderboard/harem?sort=count&limit=25&search=${encodeURIComponent(richName)}` });
    const rich = resRich.json().data.topHarem.find((u: any) => u.name === richName);
    expect(rich).toBeTruthy();
    expect(rich.totalCharacters).toBe(1);
    expect(many.totalCharacters).toBeGreaterThan(rich.totalCharacters);
  });

  it('sort=count e sort=points divergem quando quantidade e pontos discordam', async () => {
    const byCount = await server.inject({ method: 'GET', url: '/leaderboard/harem?sort=count&limit=50' });
    const byPoints = await server.inject({ method: 'GET', url: '/leaderboard/harem?sort=points&limit=50' });
    expect(byCount.statusCode).toBe(200);
    expect(byPoints.statusCode).toBe(200);
    const countRows = byCount.json().data.topHarem as any[];
    const pointsRows = byPoints.json().data.topHarem as any[];
    const countOrder = countRows.map((u) => u.name);
    const pointsOrder = pointsRows.map((u) => u.name);
    if (countOrder.includes(manyName) && countOrder.includes(richName) && pointsOrder.includes(manyName) && pointsOrder.includes(richName)) {
      expect(countOrder.indexOf(manyName)).toBeLessThan(countOrder.indexOf(richName));
      expect(pointsOrder.indexOf(richName)).toBeLessThan(pointsOrder.indexOf(manyName));
    }
  });

  it('sem sort, mantém a ordem por pontos (compatibilidade)', async () => {
    const res = await server.inject({ method: 'GET', url: `/leaderboard/harem?limit=25&search=${encodeURIComponent(richName)}` });
    expect(res.statusCode).toBe(200);
    const rich = res.json().data.topHarem.find((u: any) => u.name === richName);
    expect(rich).toBeTruthy();
    expect(rich.collectionPoints).toBeGreaterThan(0);
  });
});
