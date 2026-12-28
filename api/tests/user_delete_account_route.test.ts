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

// Issue #305: DELETE /api/web/user/:publicId/account
// dono + token + frase exata; divorcia casados (claimCount) e grava auditoria.
describe.skipIf(!process.env.DATABASE_URL)('DELETE conta do usuário (Issue #305)', () => {
  let server: any;
  const suffix = Date.now().toString(36);
  const userId = `test_delacct_${suffix}`;
  const otherUserId = `test_delacct_other_${suffix}`;
  const charId = `test_delacct_char_${suffix}`;
  let publicId = '';
  let token = '';
  let otherToken = '';

  const del = (phrase: string, t: string = token, pid: string = publicId) =>
    server.inject({
      method: 'DELETE',
      url: `/api/web/user/${encodeURIComponent(pid)}/account?token=${encodeURIComponent(t)}&confirmPhrase=${encodeURIComponent(phrase)}`,
    });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    await server.prisma.user.create({ data: { id: userId, name: 'Del Acct', platform: 'WHATSAPP', kakera: 777 } });
    await server.prisma.user.create({ data: { id: otherUserId, name: 'Del Acct Other', platform: 'WHATSAPP' } });
    await server.prisma.character.create({
      data: { id: charId, name: 'Del Acct Char', series: 'Test', baseRarity: 'RARE', gender: 'FEMALE', claimCount: 1 },
    });
    await server.prisma.haremEntry.create({ data: { userId, characterId: charId, claimedInGroup: 'test_group' } });
    const session = await ws.createUserSession(userId);
    publicId = session.publicId;
    token = session.token;
    const otherSession = await ws.createUserSession(otherUserId);
    otherToken = otherSession.token;
  });

  afterAll(async () => {
    try {
      if (server) {
        await server.prisma.accountDeletion.deleteMany({ where: { userId } });
        await server.prisma.haremEntry.deleteMany({ where: { userId } });
        await server.prisma.character.deleteMany({ where: { id: charId } });
        await server.prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('frase errada: 400 e a conta permanece', async () => {
    const res = await del('errada');
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error.code).toBe('CONFIRM_PHRASE_MISMATCH');
    expect(await server.prisma.user.findUnique({ where: { id: userId } })).not.toBeNull();
  });

  it('token de outro dono: 401 (sessão é ligada ao publicId)', async () => {
    const res = await del('Quero deletar minha conta', otherToken);
    expect(res.statusCode).toBe(401);
  });

  it('token inválido: 401', async () => {
    const res = await del('Quero deletar minha conta', 'token-inexistente');
    expect(res.statusCode).toBe(401);
  });

  it('dono com frase exata: 200, claimCount zerado, auditoria gravada e usuário removido', async () => {
    const res = await del('Quero deletar minha conta');
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.freedMarriages).toBe(1);
    expect(await server.prisma.user.findUnique({ where: { id: userId } })).toBeNull();
    const char = await server.prisma.character.findUnique({ where: { id: charId } });
    expect(char.claimCount).toBe(0);
    const log = await server.prisma.accountDeletion.findFirst({ where: { userId } });
    expect(log).toMatchObject({ publicId, kakera: 777, freedMarriages: 1, source: 'self' });
    expect(log.characterIds).toEqual([charId]);
  });
});
