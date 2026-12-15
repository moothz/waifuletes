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
const suggestionIds: string[] = [];

describe.skipIf(!process.env.DATABASE_URL)('GET /api/admin/suggestions/type-counts (Issue #182)', () => {
  let server: any;
  let adminToken: string;

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: process.env.ADMIN_PASSWORD || 'waifupass123' },
    });
    adminToken = JSON.parse(loginRes.body).data?.token || '';

    // Semeia uma sugestão PENDING por bucket de filtro da aba de moderação.
    const seeds: any[] = [
      { type: 'RARITY', currentRarity: 'RARE', suggestedRarity: 'EPIC' },
      // EDIT apenas de raridade → conta no bucket RARITY (semântica do filtro)
      { type: 'EDIT', currentRarity: 'RARE', suggestedRarity: 'LEGENDARY' },
      // EDIT apenas de nome → conta no bucket EDIT
      { type: 'EDIT', suggestedName: `Nome Teste ${SUFFIX}` },
      { type: 'IMAGE', description: JSON.stringify({ action: 'REPLACE', targetPhoto: 'a.jpg' }) },
      { type: 'IMAGE', description: null },
      { type: 'IMAGE', description: JSON.stringify({ action: 'DELETE', targetPhoto: 'b.jpg' }) },
      { type: 'MARRIAGE_PHOTO' },
      { type: 'DELETE_CHARACTER' },
      { type: 'NEW_CHARACTER', characterName: `Novo Teste ${SUFFIX}` },
    ];

    for (const seed of seeds) {
      const created = await server.prisma.characterSuggestion.create({
        data: { ...seed, status: 'PENDING' } as any,
      });
      suggestionIds.push(created.id);
    }
  });

  afterAll(async () => {
    if (server) {
      if (suggestionIds.length > 0) {
        await server.prisma.characterSuggestion.deleteMany({
          where: { id: { in: suggestionIds } },
        });
      }
      await server.close();
    }
  });

  it('retorna 401 sem token de admin', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/suggestions/type-counts',
    });
    expect(res.statusCode).toBe(401);
  });

  it('conta pendentes por tipo com a mesma semântica dos filtros de tipo', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/suggestions/type-counts',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(res.statusCode).toBe(200);

    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);

    const { total, byType } = body.data;
    expect(total).toBe(9);
    expect(byType.all).toBe(9);
    expect(byType.RARITY).toBe(2); // 1 RARITY pura + 1 EDIT só de raridade
    expect(byType.EDIT).toBe(1); // 1 EDIT só de nome
    expect(byType.IMAGE_REPLACE).toBe(1);
    expect(byType.IMAGE_ADD).toBe(1);
    expect(byType.IMAGE_DELETE).toBe(1);
    expect(byType.MARRIAGE_PHOTO).toBe(1);
    expect(byType.REPORT_REMOVE).toBe(1);
    expect(byType.NEW_CHARACTER).toBe(1);
  });

  it('a contagem cai quando uma sugestão pendente é resolvida (badge automático)', async () => {
    // Localiza o id da sugestão MARRIAGE_PHOTO semeada
    const found = await server.prisma.characterSuggestion.findFirst({
      where: { id: { in: suggestionIds }, type: 'MARRIAGE_PHOTO', status: 'PENDING' },
      select: { id: true },
    });
    expect(found).not.toBeNull();

    await server.prisma.characterSuggestion.update({
      where: { id: found!.id },
      data: { status: 'APPROVED', reviewedAt: new Date() },
    });

    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/suggestions/type-counts',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const body = JSON.parse(res.body);
    expect(body.data.total).toBe(8);
    expect(body.data.byType.MARRIAGE_PHOTO).toBe(0);
    expect(body.data.byType.all).toBe(8);
  });
});