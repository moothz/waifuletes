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
const USER_ID = `test_colpatch_${SUFFIX}`;
const API_KEY = (process.env.API_KEYS || process.env.API_KEY || '').split(',')[0].trim();

describe.skipIf(!process.env.DATABASE_URL || !API_KEY)('PATCH interno de coleção (nome/descrição) — feedback #86', () => {
  let server: any;
  let collectionId = '';

  const authHeaders = () => ({ Authorization: `Bearer ${API_KEY}` });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.user.create({
      data: { id: USER_ID, name: 'Col Patch Teste', platform: 'WHATSAPP', kakera: 0 },
    });

    const createRes = await server.inject({
      method: 'POST',
      url: `/user/${USER_ID}/collections`,
      headers: authHeaders(),
      payload: { name: 'Favoritas Teste', description: 'Descrição original' },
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

  it('atualiza só a descrição e preserva o nome', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}`,
      headers: authHeaders(),
      payload: { description: 'Nova descrição' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.name).toBe('Favoritas Teste');
    expect(body.data.description).toBe('Nova descrição');
  });

  it('atualiza só o nome e preserva a descrição', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}`,
      headers: authHeaders(),
      payload: { name: 'Renomeadas Teste' },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data.name).toBe('Renomeadas Teste');
    expect(body.data.description).toBe('Nova descrição');
  });

  it('descrição vazia limpa o campo', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}`,
      headers: authHeaders(),
      payload: { description: '' },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data.description).toBeNull();
  });

  it('sem API key, recusa com 401', async () => {
    const res = await server.inject({
      method: 'PATCH',
      url: `/user/${USER_ID}/collections/${collectionId}`,
      payload: { description: 'x' },
    });
    expect(res.statusCode).toBe(401);
  });
});
