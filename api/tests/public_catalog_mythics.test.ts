/**
 * 🚫 MÍTICOS FORA DO CATÁLOGO PÚBLICO
 *
 * Personagens míticos não devem aparecer no catálogo de personagens
 * (GET /characters, com ou sem filtro rarity=MYTHIC). Eles só existem
 * no harém de quem os criou.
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

describe('Catálogo público oculta míticos (GET /characters)', () => {
  let server: any;
  const uniqueTag = `PubNoMythic_${Date.now()}`;
  const mythicCharId = `test_pubmyt_${Date.now()}`;
  const normalCharId = `test_pubnorm_${Date.now()}`;

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.character.create({
      data: {
        id: mythicCharId,
        name: `${uniqueTag} Mythic`,
        series: uniqueTag,
        baseRarity: 'RARE',
        gender: 'MALE',
        isMythic: true,
        isActive: true,
      },
    });

    await server.prisma.character.create({
      data: {
        id: normalCharId,
        name: `${uniqueTag} Normal`,
        series: uniqueTag,
        baseRarity: 'RARE',
        gender: 'FEMALE',
        isMythic: false,
        isActive: true,
      },
    });
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.character.deleteMany({
        where: { id: { in: [mythicCharId, normalCharId] } },
      });
    }
    if (server) {
      await server.close();
    }
  });

  it('não exibe míticos na listagem pública nem na busca por nome', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/characters?search=${encodeURIComponent(uniqueTag)}`,
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const ids = (body.data?.data || []).map((c: any) => c.id);
    expect(ids).toContain(normalCharId);
    expect(ids).not.toContain(mythicCharId);
  });

  it('devolve listagem vazia quando rarity=MYTHIC é solicitado no catálogo público', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/characters?rarity=MYTHIC&limit=20`,
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data?.total).toBe(0);
    expect(body.data?.data).toEqual([]);
  });

  it('pool de sorteio do deck e do satélite não inclui míticos', async () => {
    // Recria o pool do catálogo web forçando refresh e garante que o mítico
    // não entra em nenhuma amostra do deck.
    const { CatalogService } = await import('../src/services/CatalogService.js');
    const catalogService = new CatalogService(server.prisma, server.redis);
    await catalogService.refreshPoolIfNeeded(true);

    for (let i = 0; i < 20; i++) {
      const deck = await catalogService.getDeck({});
      const ids = deck.characters.map((c: any) => c.id);
      expect(ids).not.toContain(mythicCharId);
    }
  });
});