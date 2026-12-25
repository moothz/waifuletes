import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.startsWith('redis://:')) {
  process.env.REDIS_URL = 'redis://default:' + process.env.REDIS_URL.slice('redis://:'.length);
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}

// Issue #267: DELETE /api/web/user/:publicId/suggestions/:suggestionId
// cancela só sugestão PENDENTE do próprio usuário, com token na query.
describe.skipIf(!process.env.DATABASE_URL)('DELETE sugestão do usuário (Issue #267)', () => {
  let server: any;
  const suffix = Date.now().toString(36);
  const userId = `test_cancel_sug_${suffix}`;
  const otherUserId = `test_cancel_sug_other_${suffix}`;
  let publicId = '';
  let token = '';
  let pendingId = '';
  let approvedId = '';
  let otherPendingId = '';

  const del = (id: string, t: string = token) =>
    server.inject({
      method: 'DELETE',
      url: `/api/web/user/${encodeURIComponent(publicId)}/suggestions/${encodeURIComponent(id)}?token=${encodeURIComponent(t)}`,
    });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    await server.prisma.user.create({ data: { id: userId, name: 'Cancel Sug', platform: 'WHATSAPP' } });
    await server.prisma.user.create({ data: { id: otherUserId, name: 'Cancel Sug Other', platform: 'WHATSAPP' } });
    const session = await ws.createUserSession(userId);
    publicId = session.publicId;
    token = session.token;

    const mk = (status: string, uid: string) =>
      server.prisma.characterSuggestion.create({
        data: { type: 'EDIT', status: status as any, userId: uid, characterName: `Teste ${suffix}` },
      });
    pendingId = (await mk('PENDING', userId)).id;
    approvedId = (await mk('APPROVED', userId)).id;
    otherPendingId = (await mk('PENDING', otherUserId)).id;
  });

  afterAll(async () => {
    try {
      if (server) {
        await server.prisma.characterSuggestion.deleteMany({
          where: { id: { in: [pendingId, approvedId, otherPendingId].filter(Boolean) } },
        });
        await server.prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('PENDING do próprio usuário: 200 e a linha some', async () => {
    const res = await del(pendingId);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
    expect(await server.prisma.characterSuggestion.findUnique({ where: { id: pendingId } })).toBeNull();
  });

  it('já avaliada: 400 e a linha permanece', async () => {
    const res = await del(approvedId);
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error.code).toBe('SUGGESTION_ALREADY_REVIEWED');
    expect(await server.prisma.characterSuggestion.findUnique({ where: { id: approvedId } })).not.toBeNull();
  });

  it('sugestão de outro usuário: 404', async () => {
    const res = await del(otherPendingId);
    expect(res.statusCode).toBe(404);
    expect(await server.prisma.characterSuggestion.findUnique({ where: { id: otherPendingId } })).not.toBeNull();
  });

  it('sem token válido: 401', async () => {
    const res = await del(otherPendingId, 'token_invalido');
    expect(res.statusCode).toBe(401);
  });
});
