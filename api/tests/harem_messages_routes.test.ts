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

describe('Harem messages — rotas web (issue #307)', () => {
  let server: any;
  let publicId: string;
  let token: string;
  const stamp = Date.now();
  const userId = `test_hm_${stamp}`;
  const charId = `test_hm_char_${stamp}`;
  let messageId: string;

  beforeAll(async () => {
    const { currentCycleDate } = await import('../src/services/HaremMessageService.js');
    const cycleDate = currentCycleDate();
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    const user = await server.prisma.user.create({ data: { id: userId, name: `HM Test ${stamp}`, platform: 'WHATSAPP' } });
    publicId = user.publicId;
    const session = await ws.createUserSession(userId);
    token = session.token;
    await server.prisma.character.create({
      data: {
        id: charId,
        name: `HM Test Char ${stamp}`,
        series: 'Série Teste HM',
        personality: 'Calma, protetora e seca; responde em frases curtas.',
        baseRarity: 'LEGENDARY',
      },
    });
    await server.prisma.haremEntry.create({
      data: { userId, characterId: charId, keys: 10, isFavorite: true, claimedInGroup: 'test_grp_hm' },
    });
    const msg = await server.prisma.haremMessage.create({
      data: {
        userId,
        characterId: charId,
        cycleDate,
        bucket: 'SOULMATE',
        text: 'Te mantenho vivo, não adianta encher o harém de gente frágil.',
        status: 'DONE',
        generatedAt: new Date(),
      },
    });
    messageId = msg.id;
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.haremMessage.deleteMany({ where: { userId } });
      await server.prisma.haremEntry.deleteMany({ where: { userId } });
      await server.prisma.character.deleteMany({ where: { id: charId } });
      await server.prisma.user.deleteMany({ where: { id: userId } });
    }
    if (server) await server.close();
  });

  it('lista o ciclo atual com unseenCount=1 e sem token dá 401', async () => {
    const bad = await server.inject({ method: 'GET', url: `/api/web/user/${publicId}/harem-messages?token=errado` });
    expect(bad.statusCode).toBe(401);
    const res = await server.inject({ method: 'GET', url: `/api/web/user/${publicId}/harem-messages?token=${token}` });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.unseenCount).toBe(1);
    expect(body.data.data[0].text).toContain('Te mantenho vivo');
    expect(body.data.data[0].characterName).toContain('HM Test Char');
  });

  it('public lista a mensagem só depois de marcada como pública', async () => {
    const before = await server.inject({ method: 'GET', url: '/api/web/harem-messages/public?publicId=' + publicId });
    expect(JSON.parse(before.body).data).toHaveLength(0);
    const pub = await server.inject({
      method: 'POST',
      url: '/api/web/user/' + publicId + '/harem-messages/' + messageId + '/public',
      payload: { token, isPublic: true },
    });
    expect(JSON.parse(pub.body).data.isPublic).toBe(true);
    const after = await server.inject({ method: 'GET', url: '/api/web/harem-messages/public?publicId=' + publicId });
    const data = JSON.parse(after.body).data;
    expect(data).toHaveLength(1);
    expect(data[0].text).toContain('Te mantenho vivo');
    const priv = await server.inject({
      method: 'POST',
      url: '/api/web/user/' + publicId + '/harem-messages/' + messageId + '/public',
      payload: { token, isPublic: false },
    });
    expect(JSON.parse(priv.body).data.isPublic).toBe(false);
  });

  it('reaction alterna LIKE -> null e seen zera o unseen', async () => {
    const like = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/harem-messages/${messageId}/reaction`,
      payload: { token, reaction: 'LIKE' },
    });
    expect(JSON.parse(like.body).data.reaction).toBe('LIKE');
    const again = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/harem-messages/${messageId}/reaction`,
      payload: { token, reaction: 'LIKE' },
    });
    expect(JSON.parse(again.body).data.reaction).toBeNull();
    const seen = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/harem-messages/${messageId}/seen`,
      payload: { token },
    });
    expect(seen.statusCode).toBe(200);
    const list = await server.inject({ method: 'GET', url: `/api/web/user/${publicId}/harem-messages?token=${token}` });
    expect(JSON.parse(list.body).data.unseenCount).toBe(0);
  });
});
