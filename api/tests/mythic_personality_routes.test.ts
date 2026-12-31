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

describe('Mítico — personalidade nas rotas web (issue #322)', () => {
  let server: any;
  let publicId: string;
  let token: string;
  let mythicId: string;
  const stamp = Date.now();
  const userId = `test_mythic_pers_${stamp}`;
  const PERS_1 = 'Teatral e caótica; fala em exclamações e usa gírias de marujo.';
  const PERS_2 = 'Calma, seca e protetora; responde em frases curtas.';

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    const user = await server.prisma.user.create({
      data: { id: userId, name: `Mythic Pers Test ${stamp}`, platform: 'WHATSAPP', mythicSlots: 1 },
    });
    publicId = user.publicId;
    const session = await ws.createUserSession(userId);
    token = session.token;
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.haremEntry.deleteMany({ where: { userId } });
      await server.prisma.character.deleteMany({ where: { creatorUserId: userId } });
      await server.prisma.user.deleteMany({ where: { id: userId } });
    }
    if (server) await server.close();
  });

  it('POST cria com personalidade, GET lista e PUT atualiza/mantém/limpa', async () => {
    const created = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/mythics`,
      payload: {
        token,
        name: `Lenda Teste ${stamp}`,
        series: 'Série Teste',
        description: 'Lenda de teste de personalidade.',
        personality: PERS_1,
        gender: 'FEMALE',
      },
    });
    expect(created.statusCode).toBe(200);
    const createdBody = JSON.parse(created.body);
    expect(createdBody.success).toBe(true);
    expect(createdBody.data.personality).toBe(PERS_1);
    mythicId = createdBody.data.id;

    const list = await server.inject({
      method: 'GET',
      url: `/api/web/user/${publicId}/mythics?token=${token}`,
    });
    expect(list.statusCode).toBe(200);
    const listed = JSON.parse(list.body).data.mythics.find((m: any) => m.id === mythicId);
    expect(listed?.personality).toBe(PERS_1);

    const updated = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/mythics/${mythicId}`,
      payload: { token, personality: PERS_2 },
    });
    expect(updated.statusCode).toBe(200);
    expect(JSON.parse(updated.body).data.personality).toBe(PERS_2);

    // Sem o campo no PUT, a personalidade atual é preservada
    const keep = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/mythics/${mythicId}`,
      payload: { token, series: 'Série Teste 2' },
    });
    expect(keep.statusCode).toBe(200);
    expect(JSON.parse(keep.body).data.personality).toBe(PERS_2);

    // Campo vazio limpa para null
    const cleared = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/mythics/${mythicId}`,
      payload: { token, personality: '' },
    });
    expect(cleared.statusCode).toBe(200);
    expect(JSON.parse(cleared.body).data.personality).toBeNull();
  });

  it('personality acima de 360 caracteres é rejeitada', async () => {
    const res = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/mythics/${mythicId}`,
      payload: { token, personality: 'x'.repeat(361) },
    });
    expect(res.statusCode).toBe(400);
  });
});
