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

type Player = { id: string; publicId: string; token: string };

describe('Moderação do chat: denúncia, fila no admin, bloqueio com tempo e botão do Telegram', () => {
  let server: any;
  let adminToken = '';
  const suffix = `${Date.now()}`;
  const ids = { a: `test_mod_a_${suffix}`, b: `test_mod_b_${suffix}`, c: `test_mod_c_${suffix}` };
  const players: Record<'a' | 'b' | 'c', Player> = {} as any;

  const base = (p: Player) => `/api/web/user/${encodeURIComponent(p.publicId)}/chats`;
  const q = (p: Player, extra = '') => `?token=${encodeURIComponent(p.token)}${extra}`;
  const post = (url: string, p: Player, payload: Record<string, unknown> = {}) =>
    server.inject({ method: 'POST', url, payload: { token: p.token, ...payload } });
  const adminGet = (url: string) =>
    server.inject({ method: 'GET', url, headers: { authorization: `Bearer ${adminToken}` } });
  const adminPost = (url: string, payload: Record<string, unknown>) =>
    server.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${adminToken}` } });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    // A senha do admin vem do config (que lê o .env se existir); sem .env vale o default.
    const { config } = await import('../src/config.js');
    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: config.ADMIN_PASSWORD },
    });
    adminToken = loginRes.json()?.data?.token || '';
    expect(loginRes.statusCode).toBe(200);

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    for (const key of ['a', 'b', 'c'] as const) {
      await server.prisma.user.create({ data: { id: ids[key], name: `Mod ${key.toUpperCase()}`, platform: 'WHATSAPP' } });
      const s = await ws.createUserSession(ids[key]);
      players[key] = { id: ids[key], publicId: s.publicId, token: s.token };
    }
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        const userIds = Object.values(ids);
        await server.prisma.chatReport.deleteMany({
          where: { OR: [{ reporterId: { in: userIds } }, { authorId: { in: userIds } }] },
        });
        await server.prisma.chatMessage.deleteMany({ where: { authorId: { in: userIds } } });
        await server.prisma.chatThread.deleteMany({
          where: { OR: [{ userLowId: { in: userIds } }, { userHighId: { in: userIds } }] },
        });
        await server.prisma.userNotification.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      if (server?.redis) {
        const keys: string[] = [];
        for (const p of Object.values(players)) {
          keys.push(`web:session:${p.token}`, `chat:block:${p.id}`, `chat:block:${p.publicId}`);
          for (const kind of ['dm', 'request', 'public', 'report']) keys.push(`chat:rl:${kind}:${p.id}`);
        }
        await server.redis.del(...keys);
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('denuncia entra na fila, nao duplica para o mesmo jogador e soma outro denunciante', async () => {
    const { a, b, c } = players;
    const sent = await post(`${base(a)}/public/messages`, a, { text: 'palavra chave da denuncia' });
    expect(sent.statusCode).toBe(200);
    const messageId = sent.json().data.messageId as string;

    const first = await post(`${base(b)}/messages/${messageId}/report`, b, { reason: 'SPAM' });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.duplicated).toBe(false);

    const again = await post(`${base(b)}/messages/${messageId}/report`, b, { reason: 'SCAM' });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.duplicated).toBe(true);
    expect(again.json().data.reportId).toBe(first.json().data.reportId);

    const second = await post(`${base(c)}/messages/${messageId}/report`, c, { reason: 'HARASSMENT' });
    expect(second.statusCode).toBe(200);

    const rows = await server.prisma.chatReport.count({ where: { messageId } });
    expect(rows).toBe(2);

    const list = await adminGet('/api/admin/chat/reports');
    expect(list.statusCode).toBe(200);
    const group = list.json().data.reports.find((r: any) => r.messageId === messageId);
    expect(group).toMatchObject({ reportCount: 2, inPublicRoom: true });
    expect(group.reasons.sort()).toEqual(['HARASSMENT', 'SCAM']);
    expect(group.author.publicId).toBe(a.publicId);
  });

  it('nega denuncia da propria mensagem, motivo invalido e fila sem token de admin', async () => {
    const { a, b } = players;
    const sent = await post(`${base(a)}/public/messages`, a, { text: 'outra mensagem' });
    const messageId = sent.json().data.messageId as string;

    const self = await post(`${base(a)}/messages/${messageId}/report`, a, { reason: 'SPAM' });
    expect(self.statusCode).toBe(400);
    expect(self.json().error.code).toBe('CHAT_REPORT_SELF');

    const badReason = await post(`${base(b)}/messages/${messageId}/report`, b, { reason: 'NADA' });
    expect(badReason.statusCode).toBe(400);

    const noAuth = await server.inject({ method: 'GET', url: '/api/admin/chat/reports' });
    expect(noAuth.statusCode).toBe(401);
  });

  it('bloquear por 24h impede enviar na sala publica e no privado, e desbloquear libera', async () => {
    const { a, b } = players;
    const sent = await post(`${base(b)}/public/messages`, b, { text: 'mensagem para bloquear' });
    const messageId = sent.json().data.messageId as string;
    const report = await post(`${base(a)}/messages/${messageId}/report`, a, { reason: 'SPAM' });
    const reportId = report.json().data.reportId as string;

    const blocked = await adminPost(`/api/admin/chat/reports/${reportId}/resolve`, { action: 'block', duration: '24h' });
    expect(blocked.statusCode).toBe(200);
    expect(blocked.json().data.resolved).toBe('block');
    expect(blocked.json().data.blockedUntil).toBeTruthy();

    const tryPublic = await post(`${base(b)}/public/messages`, b, { text: 'de novo' });
    expect(tryPublic.statusCode).toBe(403);
    expect(tryPublic.json().error.code).toBe('CHAT_MODERATION_BLOCKED');

    const tryPrivate = await post(`${base(b)}/with/${encodeURIComponent(a.publicId)}/messages`, b, { text: 'privado' });
    expect(tryPrivate.statusCode).toBe(403);
    expect(tryPrivate.json().error.code).toBe('CHAT_MODERATION_BLOCKED');

    const stillOpen = await adminGet('/api/admin/chat/reports');
    expect(stillOpen.json().data.reports.some((r: any) => r.messageId === messageId)).toBe(false);
    const closed = await server.prisma.chatReport.findFirst({ where: { id: reportId } });
    expect(closed).toMatchObject({ status: 'BLOCKED', resolvedBy: 'admin:web' });

    const unblocked = await adminPost(`/api/admin/chat/users/${encodeURIComponent(b.publicId)}/unblock`, {});
    expect(unblocked.statusCode).toBe(200);
    const afterUnblock = await post(`${base(b)}/public/messages`, b, { text: 'liberado' });
    expect(afterUnblock.statusCode).toBe(200);
  });

  it('descartar fecha a denuncia sem apagar a mensagem', async () => {
    const { a, b } = players;
    const sent = await post(`${base(a)}/public/messages`, a, { text: 'denuncia descartada' });
    const messageId = sent.json().data.messageId as string;
    const report = await post(`${base(b)}/messages/${messageId}/report`, b, { reason: 'OTHER' });
    const reportId = report.json().data.reportId as string;

    const dismissed = await adminPost(`/api/admin/chat/reports/${reportId}/resolve`, { action: 'dismiss' });
    expect(dismissed.statusCode).toBe(200);
    expect(dismissed.json().data.closedReports).toBe(1);

    const room = await getRoom(a);
    expect(room.some((m: any) => m.id === messageId)).toBe(true);
    const row = await server.prisma.chatReport.findFirst({ where: { id: reportId } });
    expect(row).toMatchObject({ status: 'DISMISSED' });
  });

  it('apagar a mensagem pela denuncia remove a mensagem e fecha as denuncias dela', async () => {
    const { a, b, c } = players;
    const sent = await post(`${base(a)}/public/messages`, a, { text: 'apagar via denuncia' });
    const messageId = sent.json().data.messageId as string;
    const r1 = await post(`${base(b)}/messages/${messageId}/report`, b, { reason: 'SPAM' });
    await post(`${base(c)}/messages/${messageId}/report`, c, { reason: 'SCAM' });

    const deleted = await adminPost(`/api/admin/chat/reports/${r1.json().data.reportId}/resolve`, { action: 'delete' });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().data.resolved).toBe('deleted');
    expect(deleted.json().data.closedReports).toBe(2);

    const room = await getRoom(b);
    expect(room.some((m: any) => m.id === messageId)).toBe(false);
    expect(await server.prisma.chatMessage.count({ where: { id: messageId } })).toBe(0);
    const rows = await server.prisma.chatReport.findMany({ where: { originalMessageId: messageId } });
    expect(rows.map((r: any) => r.status)).toEqual(['DELETED', 'DELETED']);
    expect(rows.every((r: any) => r.messageId === null && r.messageBody === 'apagar via denuncia')).toBe(true);
  });

  it('bloquear o autor depois de denunciar apaga a conversa, mas a denuncia fica na fila e ainda se resolve', async () => {
    const { a, b } = players;
    const sent = await post(`${base(b)}/with/${encodeURIComponent(a.publicId)}/messages`, b, {
      text: 'privada denunciada antes do bloqueio',
    });
    expect(sent.statusCode).toBe(200);
    const messageId = sent.json().data.messageId as string;
    const report = await post(`${base(a)}/messages/${messageId}/report`, a, { reason: 'HARASSMENT' });
    expect(report.statusCode).toBe(200);
    const reportId = report.json().data.reportId as string;

    const blocked = await post(`${base(a)}/with/${encodeURIComponent(b.publicId)}/block`, a);
    expect(blocked.statusCode).toBe(200);
    expect(await server.prisma.chatMessage.count({ where: { id: messageId } })).toBe(0);

    const list = await adminGet('/api/admin/chat/reports');
    expect(list.statusCode).toBe(200);
    const group = list.json().data.reports.find((r: any) => r.messageId === messageId);
    expect(group).toMatchObject({
      body: 'privada denunciada antes do bloqueio',
      kind: 'TEXT',
      inPublicRoom: false,
      messageGone: true,
      reportCount: 1,
      reportIds: [reportId],
    });
    expect(group.author.publicId).toBe(b.publicId);

    const resolved = await adminPost(`/api/admin/chat/reports/${reportId}/resolve`, { action: 'block', duration: '24h' });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().data).toMatchObject({ resolved: 'block', closedReports: 1 });
    const row = await server.prisma.chatReport.findUnique({ where: { id: reportId } });
    expect(row).toMatchObject({ status: 'BLOCKED', resolvedBy: 'admin:web' });

    const blockedSend = await post(`${base(b)}/public/messages`, b, { text: 'bloqueado pela denuncia' });
    expect(blockedSend.statusCode).toBe(403);

    await adminPost(`/api/admin/chat/users/${encodeURIComponent(b.publicId)}/unblock`, {});
    await server.inject({ method: 'DELETE', url: `${base(a)}/with/${encodeURIComponent(b.publicId)}/block${q(a)}` });
  });

  it('o autor cancelar a conversa nao apaga a denuncia, e o botao do Telegram ainda decide', async () => {
    const { a, c } = players;
    const sent = await post(`${base(c)}/with/${encodeURIComponent(a.publicId)}/messages`, c, {
      text: 'privada cancelada pelo autor',
    });
    const messageId = sent.json().data.messageId as string;
    const report = await post(`${base(a)}/messages/${messageId}/report`, a, { reason: 'SCAM' });
    const reportId = report.json().data.reportId as string;

    const closed = await server.inject({
      method: 'DELETE',
      url: `${base(c)}/with/${encodeURIComponent(a.publicId)}${q(c)}`,
    });
    expect(closed.statusCode).toBe(200);
    expect(await server.prisma.chatMessage.count({ where: { id: messageId } })).toBe(0);

    const { telegram, answered, updated } = await fakeTelegram();
    await telegram.handleCallback(
      { id: 'q3', data: `chr_dis:${reportId}`, message: { chat: { id: 1 }, message_id: 3 } },
      null,
      await newChatService()
    );

    expect(answered).toEqual(['✔️ Denúncia descartada.']);
    expect(updated.join('')).toContain('DENÚNCIA DESCARTADA');
    const row = await server.prisma.chatReport.findUnique({ where: { id: reportId } });
    expect(row).toMatchObject({ status: 'DISMISSED', messageId: null, messageBody: 'privada cancelada pelo autor' });
  });

  it('o botao do Telegram bloqueia e apaga, sem sair do chat do admin', async () => {
    const { a, b } = players;
    const sent = await post(`${base(b)}/public/messages`, b, { text: 'decisao pelo telegram' });
    const messageId = sent.json().data.messageId as string;
    const report = await post(`${base(a)}/messages/${messageId}/report`, a, { reason: 'HARASSMENT' });
    const reportId = report.json().data.reportId as string;

    const { telegram, answered, updated } = await fakeTelegram();
    const chatService = await newChatService();
    const callback = { id: 'q1', data: `chr_blk:${reportId}:7d`, message: { chat: { id: 1 }, message_id: 1 } };
    await telegram.handleCallback(callback, null, chatService);

    expect(answered.length).toBe(1);
    expect(updated.join('')).toContain('AUTOR BLOQUEADO (7d)');
    const row = await server.prisma.chatReport.findFirst({ where: { id: reportId } });
    expect(row?.status).toBe('BLOCKED');
    expect(row?.resolvedBy).toBe('telegram:Moderador Telegram');

    const blockedSend = await post(`${base(b)}/public/messages`, b, { text: 'ainda bloqueado' });
    expect(blockedSend.statusCode).toBe(403);

    // Remove o bloqueio para o próximo caso não herdar o estado.
    await adminPost(`/api/admin/chat/users/${encodeURIComponent(b.publicId)}/unblock`, {});

    const other = await post(`${base(b)}/public/messages`, b, { text: 'apagar pelo telegram' });
    const otherId = other.json().data.messageId as string;
    const otherReport = await post(`${base(a)}/messages/${otherId}/report`, a, { reason: 'SPAM' });
    await telegram.handleCallback(
      { id: 'q2', data: `chr_del:${otherReport.json().data.reportId}`, message: { chat: { id: 1 }, message_id: 2 } },
      null,
      chatService
    );
    expect(await server.prisma.chatMessage.count({ where: { id: otherId } })).toBe(0);
    expect(updated.join('')).toContain('MENSAGEM APAGADA');
  });

  it('recusa duracao de bloqueio que nao esta na lista previa', async () => {
    const { a, b } = players;
    const sent = await post(`${base(b)}/public/messages`, b, { text: 'duracao invalida' });
    const messageId = sent.json().data.messageId as string;
    const report = await post(`${base(a)}/messages/${messageId}/report`, a, { reason: 'SPAM' });

    const bad = await adminPost(`/api/admin/chat/reports/${report.json().data.reportId}/resolve`, {
      action: 'block',
      duration: '12h',
    });
    expect(bad.statusCode).toBe(400);

    const row = await server.prisma.chatReport.findFirst({ where: { id: report.json().data.reportId } });
    expect(row?.status).toBe('OPEN');
  });

  async function fakeTelegram() {
    const { TelegramNotificationService } = await import('../src/services/TelegramNotificationService.js');
    const telegram = new TelegramNotificationService(server.redis);
    (telegram as any).botToken = 'token-de-teste';
    const answered: string[] = [];
    const updated: string[] = [];
    (telegram as any).answerCallback = async (_q: string, text: string) => {
      answered.push(text);
    };
    (telegram as any).updateTelegramMessage = async (_c: any, _m: any, _msg: any, appendText: string) => {
      updated.push(appendText);
    };
    return { telegram, answered, updated };
  }

  async function newChatService() {
    const { ChatService } = await import('../src/services/ChatService.js');
    const { CharacterService } = await import('../src/services/CharacterService.js');
    return new ChatService(server.prisma, server.redis, new CharacterService(server.prisma, server.redis));
  }

  async function getRoom(p: Player) {
    const res = await server.inject({ method: 'GET', url: `${base(p)}/public${q(p)}` });
    expect(res.statusCode).toBe(200);
    return res.json().data.messages as any[];
  }
});
