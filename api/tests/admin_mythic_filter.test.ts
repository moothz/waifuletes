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

describe('Admin Catalog Mythic Filter (GET /api/admin/characters)', () => {
  let server: any;
  let adminToken: string;
  const uniqueTag = `AdmMythicFilter_${Date.now()}`;
  const mythicCharId = `test_myt_${Date.now()}`;
  const normalRareCharId = `test_rare_${Date.now()}`;

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: process.env.ADMIN_PASSWORD || 'waifupass123' },
    });
    const loginData = JSON.parse(loginRes.body);
    adminToken = loginData.data?.token || '';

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
        id: normalRareCharId,
        name: `${uniqueTag} NormalRare`,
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
        where: { id: { in: [mythicCharId, normalRareCharId] } },
      });
    }
    if (server) {
      await server.close();
    }
  });

  it('oculta personagens míticos por padrão quando nenhuma raridade é selecionada', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/characters?search=${encodeURIComponent(uniqueTag)}`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const ids = (body.data?.data || []).map((c: any) => c.id);
    expect(ids).toContain(normalRareCharId);
    expect(ids).not.toContain(mythicCharId);
  });

  it('oculta personagens míticos ao filtrar por raridade RARE mesmo com baseRarity=RARE', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/characters?search=${encodeURIComponent(uniqueTag)}&rarity=RARE`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const ids = (body.data?.data || []).map((c: any) => c.id);
    expect(ids).toContain(normalRareCharId);
    expect(ids).not.toContain(mythicCharId);
  });

  it('exibe personagens míticos somente quando rarity=MYTHIC é selecionado', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/characters?search=${encodeURIComponent(uniqueTag)}&rarity=MYTHIC`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const items = body.data?.data || [];
    const ids = items.map((c: any) => c.id);
    expect(ids).toContain(mythicCharId);
    expect(ids).not.toContain(normalRareCharId);
    const mythicItem = items.find((c: any) => c.id === mythicCharId);
    expect(mythicItem?.isMythic).toBe(true);
  });
});
