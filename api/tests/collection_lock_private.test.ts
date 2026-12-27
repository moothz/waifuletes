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

const SUFFIX = Date.now().toString(36);
const USER_ID = `test_collock_${SUFFIX}`;
const API_KEY = (process.env.API_KEYS || process.env.API_KEY || '').split(',')[0].trim();

describe.skipIf(!process.env.DATABASE_URL || !API_KEY)('PATCH privado de lock de coleção — feedback #154', () => {
  let server: any;
  let collectionId = '';

  const authHeaders = () => ({ Authorization: `Bearer ${API_KEY}` });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.user.create({
      data: { id: USER_ID, name: 'Col Lock Teste', platform: 'WHATSAPP', kakera: 0 },
    });

    const createRes = await server.inject({
      method: 'POST',
      url: `/user/${USER_ID}/collections`,
      headers: authHeaders(),
      payload: { name: 'Pasta Lock Teste' },
    });
    expect(createRes.statusCode).toBe(200);
    collectionId = JSON.parse(createRes.body).data.id;
    expect(collectionId).toBeTruthy();
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.userCollection.deleteMany({ where: { userId: USER_ID } });
        await server.prisma.user.deleteMany({ where: { id: USER_ID } });
      }
      await server?.close();
    } catch (_) {}
  });

  it('sem isLocked alterna: desbloqueada -> bloqueada -> desbloqueada', async () => {
    const lockRes = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}/lock`,
      headers: authHeaders(),
      payload: {},
    });
    expect(lockRes.statusCode).toBe(200);
    expect(JSON.parse(lockRes.body).data.isLocked).toBe(true);

    const unlockRes = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}/lock`,
      headers: authHeaders(),
      payload: {},
    });
    expect(unlockRes.statusCode).toBe(200);
    expect(JSON.parse(unlockRes.body).data.isLocked).toBe(false);
  });

  it('isLocked explícito fixa o estado (idempotente)', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}/lock`,
      headers: authHeaders(),
      payload: { isLocked: true },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data.isLocked).toBe(true);

    const again = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}/lock`,
      headers: authHeaders(),
      payload: { isLocked: true },
    });
    expect(again.statusCode).toBe(200);
    expect(JSON.parse(again.body).data.isLocked).toBe(true);
  });

  it('resolve a coleção pelo nome', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${encodeURIComponent('Pasta Lock Teste')}/lock`,
      headers: authHeaders(),
      payload: { isLocked: false },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data.isLocked).toBe(false);
  });

  it('sem API key, recusa com 401', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}/lock`,
      payload: { isLocked: true },
    });
    expect(res.statusCode).toBe(401);
  });

  it('coleção inexistente devolve 404', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/inexistente-${SUFFIX}/lock`,
      headers: authHeaders(),
      payload: { isLocked: true },
    });
    expect(res.statusCode).toBe(404);
  });
});
