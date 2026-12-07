/**
 * 💰 ORDENAÇÃO DO CATÁLOGO POR PREÇO DE MERCADO
 *
 * GET /characters?sort=price-asc e ?sort=price-desc devem ordenar os personagens
 * pelo preço de mercado (cotação dinâmica), combinando com os demais filtros e
 * com a paginação. Personagens de raridade maior custam mais (preço base por
 * raridade × inflação × escassez × multiplicador de rank).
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

describe('Catálogo ordenado por preço de mercado (GET /characters)', () => {
  let server: any;
  const uniqueSeries = `PriceSort_${Date.now()}`;
  const ids = {
    common: `test_pricesort_c_${Date.now()}`,
    epic: `test_pricesort_e_${Date.now()}`,
    legendary: `test_pricesort_l_${Date.now()}`,
  };

  async function fetchCharacters(query: string) {
    const res = await server.inject({ method: 'GET', url: `/characters?${query}` });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    return body.data;
  }

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.character.createMany({
      data: [
        { id: ids.common, name: `${uniqueSeries} Common`, series: uniqueSeries, baseRarity: 'COMMON', gender: 'FEMALE', isActive: true },
        { id: ids.epic, name: `${uniqueSeries} Epic`, series: uniqueSeries, baseRarity: 'EPIC', gender: 'MALE', isActive: true },
        { id: ids.legendary, name: `${uniqueSeries} Legendary`, series: uniqueSeries, baseRarity: 'LEGENDARY', gender: 'FEMALE', isActive: true },
      ],
    });
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.character.deleteMany({
        where: { id: { in: Object.values(ids) } },
      });
    }
    if (server) {
      await server.close();
    }
  });

  it('ordena de forma decrescente pelo preço (maior raridade = preço maior)', async () => {
    const data = await fetchCharacters(
      `search=${encodeURIComponent(uniqueSeries)}&sort=price-desc&limit=10`
    );

    const order = data.data.map((c: any) => c.id);
    expect(order).toEqual([ids.legendary, ids.epic, ids.common]);

    const prices = data.data.map((c: any) => c.marketPrice);
    expect(typeof prices[0]).toBe('number');
    expect(prices[0]).toBeGreaterThanOrEqual(prices[1]);
    expect(prices[1]).toBeGreaterThanOrEqual(prices[2]);
  });

  it('ordena de forma crescente pelo preço (menor raridade = preço menor)', async () => {
    const data = await fetchCharacters(
      `search=${encodeURIComponent(uniqueSeries)}&sort=price-asc&limit=10`
    );

    const order = data.data.map((c: any) => c.id);
    expect(order).toEqual([ids.common, ids.epic, ids.legendary]);

    const prices = data.data.map((c: any) => c.marketPrice);
    expect(prices[0]).toBeLessThanOrEqual(prices[1]);
    expect(prices[1]).toBeLessThanOrEqual(prices[2]);
  });

  it('mantém os demais filtros combinados com a ordenação por preço', async () => {
    const data = await fetchCharacters(
      `search=${encodeURIComponent(uniqueSeries)}&gender=MALE&sort=price-desc&limit=10`
    );

    expect(data.total).toBe(1);
    expect(data.data.map((c: any) => c.id)).toEqual([ids.epic]);
  });

  it('paginar a ordenação por preço cobre todos os itens sem duplicatas', async () => {
    const page1 = await fetchCharacters(
      `search=${encodeURIComponent(uniqueSeries)}&sort=price-desc&limit=2&page=1`
    );
    const page2 = await fetchCharacters(
      `search=${encodeURIComponent(uniqueSeries)}&sort=price-desc&limit=2&page=2`
    );

    expect(page1.total).toBe(3);
    expect(page1.totalPages).toBe(2);
    expect(page1.data.map((c: any) => c.id)).toEqual([ids.legendary, ids.epic]);
    expect(page2.data.map((c: any) => c.id)).toEqual([ids.common]);
  });

  it('não expõe míticos na ordenação por preço', async () => {
    const mythicId = `test_pricesort_m_${Date.now()}`;
    await server.prisma.character.create({
      data: {
        id: mythicId,
        name: `${uniqueSeries} Mythic`,
        series: uniqueSeries,
        baseRarity: 'LEGENDARY',
        gender: 'MALE',
        isMythic: true,
        isActive: true,
      },
    });

    try {
      const data = await fetchCharacters(
        `search=${encodeURIComponent(uniqueSeries)}&sort=price-desc&limit=10`
      );
      const order = data.data.map((c: any) => c.id);
      expect(order).not.toContain(mythicId);
      expect(data.total).toBe(3);
    } finally {
      await server.prisma.character.deleteMany({ where: { id: mythicId } });
    }
  });

  it('desempata de forma determinística personagens com mesmo preço entre páginas', async () => {
    const tieSeries = `PriceSortTie_${Date.now()}`;
    const tieIds = [
      `test_pricesort_tie_a_${Date.now()}`,
      `test_pricesort_tie_b_${Date.now()}`,
      `test_pricesort_tie_c_${Date.now()}`,
    ];
    await server.prisma.character.createMany({
      data: tieIds.map((id, idx) => ({
        id,
        name: `${tieSeries} ${idx}`,
        series: tieSeries,
        baseRarity: 'COMMON',
        gender: 'FEMALE',
        isActive: true,
      })),
    });

    try {
      const p1 = await fetchCharacters(
        `search=${encodeURIComponent(tieSeries)}&sort=price-asc&limit=2&page=1`
      );
      const p2 = await fetchCharacters(
        `search=${encodeURIComponent(tieSeries)}&sort=price-asc&limit=2&page=2`
      );
      const combined = [...p1.data.map((c: any) => c.id), ...p2.data.map((c: any) => c.id)];
      expect(combined).toEqual(tieIds);
    } finally {
      await server.prisma.character.deleteMany({ where: { id: { in: tieIds } } });
    }
  });
});