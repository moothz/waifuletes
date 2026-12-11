/**
 * 💰 ORDENAÇÃO DO MEU HARÉM POR PREÇO DE MERCADO
 *
 * GET /api/web/user/:publicId/harem/prices deve devolver o preço de mercado
 * (cotação dinâmica) de cada personagem do harém do dono, para o painel web
 * ordenar "Meu Harém" por preço. Míticos ficam fora (não têm cotação) e
 * raridade maior = preço maior (preço base por raridade × inflação × escassez
 * × multiplicador de rank). Rota exige token do dono.
 */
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

describe('Preços de mercado do harém (GET /api/web/user/:publicId/harem/prices)', () => {
  let server: any;
  const suffix = Date.now();
  const uniqueSeries = `HaremPrice_${suffix}`;
  const userId = `test_haremprice_u_${suffix}`;
  const otherUserId = `test_haremprice_o_${suffix}`;
  const ids = {
    common: `test_haremprice_c_${suffix}`,
    epic: `test_haremprice_e_${suffix}`,
    legendary: `test_haremprice_l_${suffix}`,
    mythic: `test_haremprice_m_${suffix}`,
  };
  let publicId = '';
  let token = '';
  let otherToken = '';

  async function fetchPrices(query: string) {
    return server.inject({ method: 'GET', url: `/api/web/user/${publicId}/harem/prices${query}` });
  }

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.character.createMany({
      data: [
        { id: ids.common, name: `HaremPrice Common ${suffix}`, series: uniqueSeries, baseRarity: 'COMMON', gender: 'FEMALE', isActive: true },
        { id: ids.epic, name: `HaremPrice Epic ${suffix}`, series: uniqueSeries, baseRarity: 'EPIC', gender: 'MALE', isActive: true },
        { id: ids.legendary, name: `HaremPrice Legendary ${suffix}`, series: uniqueSeries, baseRarity: 'LEGENDARY', gender: 'FEMALE', isActive: true },
        { id: ids.mythic, name: `HaremPrice Mythic ${suffix}`, series: uniqueSeries, baseRarity: 'LEGENDARY', gender: 'FEMALE', isActive: true, isMythic: true },
      ],
    });

    await server.prisma.user.create({
      data: { id: userId, name: `Jogador Harem Price ${suffix}` },
    });
    await server.prisma.user.create({
      data: { id: otherUserId, name: `Outro Jogador Harem Price ${suffix}` },
    });

    await server.prisma.haremEntry.createMany({
      data: Object.values(ids).map((characterId) => ({
        userId,
        characterId,
        claimedInGroup: 'test_haremprice_group',
      })),
    });

    const apiKey = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');
    const sessionRes = await server.inject({
      method: 'POST',
      url: '/user/session',
      headers: { Authorization: `Bearer ${apiKey}` },
      payload: { userId },
    });
    expect(sessionRes.statusCode).toBe(200);
    const sessionJson = JSON.parse(sessionRes.body);
    publicId = sessionJson.data.publicId;
    token = sessionJson.data.token;

    const otherSessionRes = await server.inject({
      method: 'POST',
      url: '/user/session',
      headers: { Authorization: `Bearer ${apiKey}` },
      payload: { userId: otherUserId },
    });
    otherToken = JSON.parse(otherSessionRes.body).data.token;
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.haremEntry.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
      await server.prisma.character.deleteMany({ where: { id: { in: Object.values(ids) } } });
      await server.prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    }
    if (server) {
      await server.close();
    }
  });

  it('dono com token recebe preço de mercado de cada personagem do harém', async () => {
    const res = await fetchPrices(`?token=${encodeURIComponent(token)}`);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);

    const byId = new Map(body.data.prices.map((p: any) => [p.characterId, p]));
    expect(typeof (byId.get(ids.common) as any)?.marketPrice).toBe('number');
    expect(typeof (byId.get(ids.epic) as any)?.marketPrice).toBe('number');
    expect(typeof (byId.get(ids.legendary) as any)?.marketPrice).toBe('number');
    expect(typeof (byId.get(ids.common) as any)?.divorcePrice).toBe('number');
    expect(typeof (byId.get(ids.epic) as any)?.divorcePrice).toBe('number');
    expect(typeof (byId.get(ids.legendary) as any)?.divorcePrice).toBe('number');
    // Míticos não têm cotação de mercado/divórcio e ficam fora do mapa
    expect(byId.has(ids.mythic)).toBe(false);
  });

  it('divorcePrice reflete bônus de chaves/Soulmate (diferente do marketPrice)', async () => {
    const beforeRes = await fetchPrices(`?token=${encodeURIComponent(token)}`);
    expect(beforeRes.statusCode).toBe(200);
    const beforeEntry = JSON.parse(beforeRes.body).data.prices.find((p: any) => p.characterId === ids.common);
    expect(beforeEntry).toBeDefined();

    await server.prisma.haremEntry.update({
      where: { userId_characterId: { userId, characterId: ids.common } },
      data: { keys: 10 },
    });

    try {
      const afterRes = await fetchPrices(`?token=${encodeURIComponent(token)}`);
      expect(afterRes.statusCode).toBe(200);
      const afterEntry = JSON.parse(afterRes.body).data.prices.find((p: any) => p.characterId === ids.common);
      expect(afterEntry).toBeDefined();
      // Preço de mercado ignora chaves/Soulmate; preço de divórcio sobe bastante
      expect(afterEntry.marketPrice).toBe(beforeEntry.marketPrice);
      expect(afterEntry.divorcePrice).toBeGreaterThan(beforeEntry.divorcePrice);
    } finally {
      await server.prisma.haremEntry.update({
        where: { userId_characterId: { userId, characterId: ids.common } },
        data: { keys: 1 },
      });
    }
  });

  it('raridade maior custa mais (legendary > epic > common)', async () => {
    const res = await fetchPrices(`?token=${encodeURIComponent(token)}`);
    const body = JSON.parse(res.body);
    const byId = new Map(body.data.prices.map((p: any) => [p.characterId, p.marketPrice]));
    expect(byId.get(ids.legendary)).toBeGreaterThan(byId.get(ids.epic));
    expect(byId.get(ids.epic)).toBeGreaterThan(byId.get(ids.common));
  });

  it('token de outro usuário é recusado com 403', async () => {
    const res = await fetchPrices(`?token=${encodeURIComponent(otherToken)}`);
    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('FORBIDDEN');
  });

  it('sem token o validador de querystring recusa a chamada', async () => {
    const res = await fetchPrices('');
    expect(res.statusCode).toBe(400);
  });
});