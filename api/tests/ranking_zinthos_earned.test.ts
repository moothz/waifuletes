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

const API_KEY = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');

describe('Ranking de Zinthos Ganhos (7 dias e Maiores Fortunas)', () => {
  let server: any;
  let ZINTHOS_EARNED_CACHE_KEY_PREFIX: string;
  let ZINTHOS_EARNED_CACHE_TTL_SECONDS: number;
  let weeklyCycleBounds: (date?: Date) => { currentCycleStart: Date; nextReset: Date };
  const suffix = `${Date.now()}`;
  const userA = `test_zearn_a_${suffix}`;
  const userB = `test_zearn_b_${suffix}`;
  const userExcluded = `test_zearn_excl_${suffix}`;
  const nameA = `ZearnAlpha${suffix}`;
  const nameB = `ZearnBeta${suffix}`;
  const nameExcluded = `ZearnExcl${suffix}`;
  const haremB = `PalacioZearn${suffix}`;

  const clearEarnedCache = async () => {
    if (!server?.redis || !ZINTHOS_EARNED_CACHE_KEY_PREFIX) return;
    await server.redis.del(
      `${ZINTHOS_EARNED_CACHE_KEY_PREFIX}:7d`,
      `${ZINTHOS_EARNED_CACHE_KEY_PREFIX}:all`,
    );
  };

  beforeAll(async () => {
    const lbMod = await import('../src/routes/public/leaderboard.js');
    ZINTHOS_EARNED_CACHE_KEY_PREFIX = lbMod.ZINTHOS_EARNED_CACHE_KEY_PREFIX;
    ZINTHOS_EARNED_CACHE_TTL_SECONDS = lbMod.ZINTHOS_EARNED_CACHE_TTL_SECONDS;
    weeklyCycleBounds = lbMod.weeklyCycleBounds;

    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.user.createMany({
      data: [
        { id: userA, name: nameA, kakera: 100 },
        { id: userB, name: nameB, haremName: haremB, haremPrivate: true, kakera: 50 },
        { id: userExcluded, name: nameExcluded, kakera: 999999 },
      ],
    });

    const now = Date.now();
    // 1 hora atrás: sempre dentro do ciclo semanal vigente, independente do dia da semana
    const recent = new Date(now - 1 * 60 * 60 * 1000);
    const old = new Date(now - 10 * 24 * 60 * 60 * 1000); // 10 dias atrás: ciclo anterior

    await server.prisma.kakeraTransaction.createMany({
      data: [
        // User A: ganhos recentes que DEVEM contar
        // 1000 + 250 + 500 + 300 + 150 + 200 + 400 + 100 + 600 + 700 = 4200 no ciclo semanal vigente
        { userId: userA, amount: 1000, reason: 'DAILY_REWARD', createdAt: recent },
        { userId: userA, amount: 250, reason: 'ROLL_CRYSTAL', createdAt: recent },
        { userId: userA, amount: 500, reason: 'DIVORCE', createdAt: recent },
        { userId: userA, amount: 300, reason: 'EVENT_REWARD', createdAt: recent },
        { userId: userA, amount: 150, reason: 'WISHLIST_BONUS', createdAt: recent },
        { userId: userA, amount: 200, reason: 'SOULMATE_BONUS', createdAt: recent },
        { userId: userA, amount: 400, reason: 'ADMIN_GRANT', metadata: { source: 'SLOTS_PRIZE' }, createdAt: recent },
        { userId: userA, amount: 700, reason: 'ADMIN_GRANT', metadata: { source: 'FISHING_PRIZE' }, createdAt: recent },
        { userId: userA, amount: 100, reason: 'ADMIN_GRANT', metadata: { source: 'DONOR_BONUS' }, createdAt: recent },
        { userId: userA, amount: 600, reason: 'ADMIN_GRANT', metadata: { source: 'report_removal_compensation' }, createdAt: recent },
        { userId: userA, amount: 950, reason: 'MARKET_TRADE', metadata: { type: 'market_offer_received' }, createdAt: recent },
        // User A: ganho antigo (10d atrás) -> entra só em period=all (+2000 => 6200 total)
        { userId: userA, amount: 2000, reason: 'DIVORCE', createdAt: old },
        // User A: transações que NÃO devem contar (a venda MARKET_TRADE de 950 acima também é giro, não ganho)
        { userId: userA, amount: 50000, reason: 'HOSTING_FEE_WAIFU', createdAt: recent },
        { userId: userA, amount: 40000, reason: 'MARKET_REFUND', metadata: { type: 'INVESTMENT_MARRIED_REFUND' }, createdAt: recent },
        { userId: userA, amount: 30000, reason: 'ADMIN_GRANT', metadata: { reason: 'bank_withdraw_zinthos' }, createdAt: recent },
        { userId: userA, amount: 20000, reason: 'ADMIN_GRANT', metadata: { source: 'admin_panel_edit' }, createdAt: recent },
        { userId: userA, amount: 10000, reason: 'ADMIN_GRANT', createdAt: recent },
        { userId: userA, amount: 8000, reason: 'MARKET_TRADE', metadata: { type: 'market_offer_reverted_admin' }, createdAt: recent },
        { userId: userA, amount: -500, reason: 'MARKET_BUY', createdAt: recent },
        { userId: userA, amount: -300, reason: 'HOSTING_FEE', createdAt: recent },

        // User B: pouco ganho recente (500), mas grande fortuna antiga (+15000 => 15500 total)
        { userId: userB, amount: 500, reason: 'DAILY_REWARD', createdAt: recent },
        { userId: userB, amount: 15000, reason: 'ROLL_CRYSTAL', createdAt: old },

        // User Excluded: só tem transações excluídas -> não deve aparecer no ranking
        { userId: userExcluded, amount: 90000, reason: 'HOSTING_FEE_WAIFU', createdAt: recent },
        { userId: userExcluded, amount: 80000, reason: 'MARKET_REFUND', createdAt: recent },
        { userId: userExcluded, amount: 70000, reason: 'ADMIN_GRANT', metadata: { reason: 'bank_withdraw_zinthos' }, createdAt: recent },
        { userId: userExcluded, amount: 60000, reason: 'MARKET_TRADE', metadata: { type: 'market_offer_reverted_admin' }, createdAt: recent },
      ],
    });

    await clearEarnedCache();
  });

  afterAll(async () => {
    try {
      await clearEarnedCache();
      if (server?.prisma) {
        await server.prisma.kakeraTransaction.deleteMany({
          where: { userId: { in: [userA, userB, userExcluded] } },
        });
        await server.prisma.user.deleteMany({
          where: { id: { in: [userA, userB, userExcluded] } },
        });
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('period=7d soma apenas ganhos elegíveis do ciclo semanal vigente, respeita PII e grava cache de 15min', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/leaderboard/zinthos-earned?period=7d&limit=50&search=Zearn`,
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.period).toBe('7d');
    expect(body.data.cacheTtlSeconds).toBe(ZINTHOS_EARNED_CACHE_TTL_SECONDS);
    expect(typeof body.data.cachedAt).toBe('string');

    const rows = body.data.topEarned as any[];
    const rowA = rows.find((u) => u.name === nameA);
    const rowB = rows.find((u) => u.name === nameB);
    const rowExcl = rows.find((u) => u.name === nameExcluded);

    expect(rowA).toBeTruthy();
    expect(rowA.totalEarned).toBe(4200);
    expect(rowA).not.toHaveProperty('id');
    expect(rowA).not.toHaveProperty('platform');
    expect(typeof rowA.rank).toBe('number');
    expect(rowA.publicId).toBeTruthy();

    expect(rowB).toBeTruthy();
    expect(rowB.totalEarned).toBe(500);
    expect(rowB.haremName).toBe(haremB);
    expect(rowB.haremPrivate).toBe(true);

    expect(rowExcl).toBeUndefined();
    expect(rowA.rank).toBeLessThan(rowB.rank);

    // Confere TTL do cache no Redis (15 minutos = 900s, limitado ao próximo reset semanal)
    const ttl = await server.redis.ttl(`${ZINTHOS_EARNED_CACHE_KEY_PREFIX}:7d`);
    expect(ttl).toBeGreaterThan(60);
    expect(ttl).toBeLessThanOrEqual(ZINTHOS_EARNED_CACHE_TTL_SECONDS);
  });

  it('period=all (Maiores Fortunas) soma histórico completo elegível e busca por haremName sobre o cache', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/leaderboard/zinthos-earned?period=all&limit=50&search=Zearn`,
    });
    expect(res.statusCode).toBe(200);

    const rows = res.json().data.topEarned as any[];
    const rowA = rows.find((u) => u.name === nameA);
    const rowB = rows.find((u) => u.name === nameB);
    const rowExcl = rows.find((u) => u.name === nameExcluded);

    expect(rowA).toBeTruthy();
    expect(rowA.totalEarned).toBe(6200);
    expect(rowB).toBeTruthy();
    expect(rowB.totalEarned).toBe(15500);
    expect(rowExcl).toBeUndefined();
    // No histórico total, B (15500) fica acima de A (6200)
    expect(rowB.rank).toBeLessThan(rowA.rank);

    // Busca pelo nome do harém de B deve encontrar B mantendo o rank real
    const resHaremSearch = await server.inject({
      method: 'GET',
      url: `/leaderboard/zinthos-earned?period=all&limit=10&search=${encodeURIComponent(haremB)}`,
    });
    expect(resHaremSearch.statusCode).toBe(200);
    const haremRows = resHaremSearch.json().data.topEarned as any[];
    expect(haremRows.length).toBe(1);
    expect(haremRows[0].name).toBe(nameB);
    expect(haremRows[0].rank).toBe(rowB.rank);

    const ttl = await server.redis.ttl(`${ZINTHOS_EARNED_CACHE_KEY_PREFIX}:all`);
    expect(ttl).toBeGreaterThan(60);
    expect(ttl).toBeLessThanOrEqual(ZINTHOS_EARNED_CACHE_TTL_SECONDS);
  });

  it('chamada autenticada inclui id e platform; parâmetros inválidos são rejeitados', async () => {
    if (API_KEY) {
      const authRes = await server.inject({
        method: 'GET',
        url: `/leaderboard/zinthos-earned?period=7d&limit=5&search=${encodeURIComponent(nameA)}`,
        headers: { authorization: `Bearer ${API_KEY}` },
      });
      expect(authRes.statusCode).toBe(200);
      const row = authRes.json().data.topEarned.find((u: any) => u.name === nameA);
      expect(row).toBeTruthy();
      expect(row.id).toBe(userA);
      expect(row.platform).toBeTruthy();
    }

    const badPeriod = await server.inject({
      method: 'GET',
      url: '/leaderboard/zinthos-earned?period=30d',
    });
    expect(badPeriod.statusCode).toBe(400);

    const badLimit = await server.inject({
      method: 'GET',
      url: '/leaderboard/zinthos-earned?period=7d&limit=9999',
    });
    expect(badLimit.statusCode).toBe(400);
  });

  it('weeklyCycleBounds: corte na segunda 07:00 UTC (reset diário), não janela móvel', () => {
    // Domingo antes do reset da segunda: ciclo ainda é o da segunda anterior
    const before = weeklyCycleBounds(new Date('2026-12-21T06:59:59Z'));
    expect(before.currentCycleStart.toISOString()).toBe('2026-12-14T07:00:00.000Z');
    expect(before.nextReset.toISOString()).toBe('2026-12-21T07:00:00.000Z');

    // No reset da segunda: ciclo novo começa
    const atReset = weeklyCycleBounds(new Date('2026-12-21T07:00:00Z'));
    expect(atReset.currentCycleStart.toISOString()).toBe('2026-12-21T07:00:00.000Z');
    expect(atReset.nextReset.toISOString()).toBe('2026-12-28T07:00:00.000Z');

    // Domingo no meio da semana: mesmo ciclo
    const sunday = weeklyCycleBounds(new Date('2026-12-27T12:00:00Z'));
    expect(sunday.currentCycleStart.toISOString()).toBe('2026-12-21T07:00:00.000Z');
    expect(sunday.nextReset.toISOString()).toBe('2026-12-28T07:00:00.000Z');
  });
});
