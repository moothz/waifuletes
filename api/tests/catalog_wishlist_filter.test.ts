/**
 * ⭐ FILTRO DE WISHLIST NO CATÁLOGO (GET /characters) & REDIRECT /catalogo -> /waifinder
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

describe('Catálogo: filtro de wishlist e rotas Waifinder', () => {
  let server: any;
  const suffix = Date.now();
  const uniqueSeries = `CatWish_${suffix}`;
  const userId = `test_catwish_u_${suffix}`;
  const inWishId = `test_catwish_in_${suffix}`;
  const outWishId = `test_catwish_out_${suffix}`;
  let token = '';

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.character.createMany({
      data: [
        { id: inWishId, name: `CatWish In ${suffix}`, series: uniqueSeries, baseRarity: 'RARE', gender: 'FEMALE', isActive: true },
        { id: outWishId, name: `CatWish Out ${suffix}`, series: uniqueSeries, baseRarity: 'RARE', gender: 'FEMALE', isActive: true },
      ],
    });

    await server.prisma.user.create({
      data: { id: userId, name: `Jogador CatWish ${suffix}` },
    });

    await server.prisma.wishlistEntry.create({
      data: { userId, characterId: inWishId },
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
    token = sessionJson.data.token;
    expect(sessionJson.data.waifinderUrl).toContain('/waifinder?token=');
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.wishlistEntry.deleteMany({ where: { userId } });
      await server.prisma.character.deleteMany({ where: { id: { in: [inWishId, outWishId] } } });
      await server.prisma.user.deleteMany({ where: { id: userId } });
    }
    if (server) {
      await server.close();
    }
  });

  it('wishlistFilter=in retorna apenas personagens na wishlist do usuário logado', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/characters?series=${encodeURIComponent(uniqueSeries)}&sort=wishlist&wishlistFilter=in&token=${encodeURIComponent(token)}`,
    });
    expect(res.statusCode).toBe(200);
    const ids = JSON.parse(res.body).data.data.map((c: any) => c.id);
    expect(ids).toEqual([inWishId]);
  });

  it('wishlistFilter=out retorna apenas personagens fora da wishlist do usuário logado', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/characters?series=${encodeURIComponent(uniqueSeries)}&sort=wishlist&wishlistFilter=out&token=${encodeURIComponent(token)}`,
    });
    expect(res.statusCode).toBe(200);
    const ids = JSON.parse(res.body).data.data.map((c: any) => c.id);
    expect(ids).toEqual([outWishId]);
  });

  it('wishlistFilter=in também funciona com sort=price-desc', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/characters?series=${encodeURIComponent(uniqueSeries)}&sort=price-desc&wishlistFilter=in&token=${encodeURIComponent(token)}`,
    });
    expect(res.statusCode).toBe(200);
    const ids = JSON.parse(res.body).data.data.map((c: any) => c.id);
    expect(ids).toEqual([inWishId]);
  });

  it('sem token válido, wishlistFilter é ignorado e retorna ambos', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/characters?series=${encodeURIComponent(uniqueSeries)}&sort=wishlist&wishlistFilter=in`,
    });
    expect(res.statusCode).toBe(200);
    const ids = JSON.parse(res.body).data.data.map((c: any) => c.id).sort();
    expect(ids).toEqual([inWishId, outWishId].sort());
  });

  it('GET /catalogo redireciona 302 para /waifinder preservando querystring e GET /waifinder retorna 200', async () => {
    const redir = await server.inject({ method: 'GET', url: '/catalogo?token=abc123' });
    expect(redir.statusCode).toBe(302);
    expect(redir.headers.location).toBe('/waifinder?token=abc123');

    const page = await server.inject({ method: 'GET', url: '/waifinder' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Waifinder');
    expect(page.body).not.toContain('icon-wishlist-filter');
  });
});
