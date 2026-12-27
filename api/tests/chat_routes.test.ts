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

type Player = { id: string; publicId: string; token: string; name: string };

describe('Chat do site: privados, solicitações, bloqueio e sala pública', () => {
  let server: any;
  const suffix = `${Date.now()}`;
  const tag = `Chatteste${suffix}`;
  const ids = { a: `test_chat_a_${suffix}`, b: `test_chat_b_${suffix}`, c: `test_chat_c_${suffix}` };
  const charIds = [1, 2, 3, 4].map((n) => `test_chat_char_${n}_${suffix}`);
  const numericIds: Record<string, number> = {};
  const players: Record<'a' | 'b' | 'c', Player> = {} as any;
  let listingId = '';

  const base = (p: Player) => `/api/web/user/${encodeURIComponent(p.publicId)}/chats`;
  const withPeer = (p: Player, peer: Player) => `${base(p)}/with/${encodeURIComponent(peer.publicId)}`;
  const q = (p: Player, extra = '') => `?token=${encodeURIComponent(p.token)}${extra}`;

  const get = (url: string) => server.inject({ method: 'GET', url });
  const post = (url: string, p: Player, payload: Record<string, unknown> = {}) =>
    server.inject({ method: 'POST', url, payload: { token: p.token, ...payload } });
  const del = (url: string) =>
    server.inject({ method: 'DELETE', url, headers: { 'content-type': 'application/json', accept: 'application/json' } });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    for (const key of ['a', 'b', 'c'] as const) {
      const name = `Jogador ${key.toUpperCase()} Chat`;
      await server.prisma.user.create({ data: { id: ids[key], name, platform: 'WHATSAPP' } });
      const s = await ws.createUserSession(ids[key]);
      players[key] = { id: ids[key], publicId: s.publicId, token: s.token, name };
    }

    for (const [i, id] of charIds.entries()) {
      const c = await server.prisma.character.create({
        data: { id, name: `${tag} ${['Alfa', 'Beta', 'Gama', 'Delta'][i]}`, series: 'Série Teste Chat', claimCount: 10 - i },
      });
      numericIds[id] = c.numericId;
    }
    await server.prisma.haremEntry.create({ data: { userId: ids.a, characterId: charIds[0], claimedInGroup: 'test_grp_chat' } });
    await server.prisma.haremEntry.create({ data: { userId: ids.b, characterId: charIds[1], claimedInGroup: 'test_grp_chat' } });
    const hidden = await server.prisma.userCollection.create({ data: { userId: ids.b, name: 'Secreta', isPrivate: true } });
    await server.prisma.haremEntry.create({
      data: { userId: ids.b, characterId: charIds[2], claimedInGroup: 'test_grp_chat', collectionId: hidden.id },
    });
    const listing = await server.prisma.marketListing.create({
      data: { userId: ids.b, characterId: charIds[1], interest: 'Troco por lendária' },
    });
    listingId = listing.id;
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        const userIds = Object.values(ids);
        await server.prisma.chatMessage.deleteMany({ where: { authorId: { in: userIds } } });
        await server.prisma.chatThread.deleteMany({
          where: { OR: [{ userLowId: { in: userIds } }, { userHighId: { in: userIds } }] },
        });
        await server.prisma.chatBlock.deleteMany({
          where: { OR: [{ blockerId: { in: userIds } }, { blockedId: { in: userIds } }] },
        });
        await server.prisma.userNotification.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.marketListing.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.haremEntry.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.userCollection.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.character.deleteMany({ where: { id: { in: charIds } } });
        await server.prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      if (server?.redis) {
        const keys = Object.values(players).map((p) => `web:session:${p.token}`);
        for (const id of Object.values(ids)) {
          for (const kind of ['dm', 'request', 'public']) keys.push(`chat:rl:${kind}:${id}`);
        }
        await server.redis.del(...keys);
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('a primeira mensagem vira solicitação, notifica o destinatário e bloqueia novas mensagens até o aceite', async () => {
    const { a, b } = players;
    const before = await get(withPeer(a, b) + q(a));
    expect(before.statusCode).toBe(200);
    expect(before.json().data).toMatchObject({ state: 'none', canSend: true, messages: [] });

    const sent = await post(`${withPeer(a, b)}/messages`, a, {
      text: `Oi! Olha a [[c:${numericIds[charIds[0]]}]] <img src=x onerror=alert(1)>`,
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().data.state).toBe('pending_out');

    const again = await post(`${withPeer(a, b)}/messages`, a, { text: 'Responde aí' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('CHAT_REQUEST_PENDING');

    const notif = await server.prisma.userNotification.findFirst({ where: { userId: b.id, type: 'CHAT_REQUEST' } });
    expect(notif?.metadata).toMatchObject({ actorPublicId: a.publicId, actorName: a.name });

    const list = await get(base(b) + q(b));
    expect(list.json().data).toMatchObject({ requests: 1, unreadTotal: 1 });
    expect(list.json().data.threads[0]).toMatchObject({ state: 'pending_in', unread: 1, peer: { publicId: a.publicId } });

    const replyBeforeAccept = await post(`${withPeer(b, a)}/messages`, b, { text: 'Oi' });
    expect(replyBeforeAccept.statusCode).toBe(409);
    expect(replyBeforeAccept.json().error.code).toBe('CHAT_ACCEPT_FIRST');
  });

  it('quem recebe lê a solicitação como texto puro, com a marcação do personagem resolvida, e a leitura zera as não lidas', async () => {
    const { a, b } = players;
    const res = await get(withPeer(b, a) + q(b));
    const data = res.json().data;
    expect(data.state).toBe('pending_in');
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0]).toMatchObject({ mine: false, kind: 'TEXT' });
    expect(data.messages[0].body).toContain('<img src=x onerror=alert(1)>');
    expect(data.characters[numericIds[charIds[0]]]).toMatchObject({ id: charIds[0], ownerPublicId: a.publicId });

    const list = await get(base(b) + q(b));
    expect(list.json().data.unreadTotal).toBe(0);
  });

  it('outro jogador não lê a conversa alheia, nem com token próprio nem sem token', async () => {
    const { a, b, c } = players;
    const own = await get(withPeer(c, a) + q(c));
    expect(own.statusCode).toBe(200);
    expect(own.json().data).toMatchObject({ state: 'none', messages: [] });

    const spoofed = await get(withPeer(a, b) + q(c));
    expect(spoofed.statusCode).toBe(401);

    const anonymous = await get(withPeer(a, b));
    expect(anonymous.statusCode).toBeGreaterThanOrEqual(400);
    expect(anonymous.json().success).toBe(false);

    const listAsOther = await server.inject({ method: 'GET', url: `${base(a)}?token=${encodeURIComponent(c.token)}` });
    expect(listAsOther.statusCode).toBe(401);
  });

  it('depois do aceite os dois conversam e o classificado chega com os dados para a proposta', async () => {
    const { a, b } = players;
    const accepted = await post(`${withPeer(b, a)}/accept`, b);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().data.state).toBe('active');

    const acceptTwice = await post(`${withPeer(b, a)}/accept`, b);
    expect(acceptTwice.statusCode).toBe(409);

    expect((await post(`${withPeer(b, a)}/messages`, b, { text: 'Oi, tudo bem?' })).statusCode).toBe(200);
    expect((await post(`${withPeer(b, a)}/messages`, b, { listingId })).statusCode).toBe(200);

    const notMine = await post(`${withPeer(a, b)}/messages`, a, { listingId });
    expect(notMine.statusCode).toBe(400);
    expect(notMine.json().error.code).toBe('CHAT_LISTING_INVALID');

    const view = (await get(withPeer(a, b) + q(a))).json().data;
    expect(view.state).toBe('active');
    expect(view.messages.map((m: any) => m.kind)).toEqual(['TEXT', 'TEXT', 'LISTING']);
    expect(view.listings[listingId]).toMatchObject({
      status: 'ACTIVE',
      interest: 'Troco por lendária',
      sellerPublicId: b.publicId,
      character: { id: charIds[1] },
    });

    const latest = view.messages[view.messages.length - 1];
    const since = (await get(withPeer(a, b) + q(a, `&since=${encodeURIComponent(latest.createdAt)}`))).json().data;
    expect(since.messages.map((m: any) => m.id)).toContain(latest.id);
  });

  it('cancelar o chat apaga a conversa dos dois lados e a próxima mensagem volta a ser solicitação', async () => {
    const { a, b } = players;
    const cancelled = await del(withPeer(a, b) + q(a));
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().data.state).toBe('none');

    expect((await get(withPeer(b, a) + q(b))).json().data).toMatchObject({ state: 'none', messages: [] });
    expect((await del(withPeer(a, b) + q(a))).statusCode).toBe(200);

    const restart = await post(`${withPeer(a, b)}/messages`, a, { text: 'Vamos conversar de novo?' });
    expect(restart.json().data.state).toBe('pending_out');
  });

  it('bloqueio encerra a conversa e impede envio nos dois sentidos até desbloquear', async () => {
    const { a, b } = players;
    const blocked = await post(`${withPeer(b, a)}/block`, b);
    expect(blocked.statusCode).toBe(200);

    const fromBlocked = await post(`${withPeer(a, b)}/messages`, a, { text: 'Oi?' });
    expect(fromBlocked.statusCode).toBe(403);
    expect(fromBlocked.json().error.code).toBe('CHAT_BLOCKED');

    const fromBlocker = await post(`${withPeer(b, a)}/messages`, b, { text: 'Oi?' });
    expect(fromBlocker.statusCode).toBe(403);

    const blockerView = (await get(withPeer(b, a) + q(b))).json().data;
    expect(blockerView).toMatchObject({ state: 'none', blockedByMe: true, canSend: false });
    expect((await get(withPeer(a, b) + q(a))).json().data).toMatchObject({ canSend: false, blockedByMe: false });

    const list = (await get(base(b) + q(b))).json().data;
    expect(list.threads).toHaveLength(0);
    expect(list.blocked).toEqual([{ publicId: a.publicId, name: a.name }]);

    const unblocked = await del(`${withPeer(b, a)}/block` + q(b));
    expect(unblocked.statusCode).toBe(200);
    expect((await get(base(b) + q(b))).json().data.blocked).toHaveLength(0);
    expect((await post(`${withPeer(a, b)}/messages`, a, { text: 'Oi de novo' })).json().data.state).toBe('pending_out');
  });

  it('valida texto: tira caracteres de controle, limita tamanho e quantidade de marcações e recusa conversa consigo mesmo', async () => {
    const { a, c } = players;
    const selfChat = await post(`${withPeer(a, a)}/messages`, a, { text: 'eu' });
    expect(selfChat.json().error.code).toBe('CHAT_SELF');

    const tooLong = await post(`${withPeer(a, c)}/messages`, a, { text: 'x'.repeat(501) });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error.code).toBe('CHAT_MESSAGE_TOO_LONG');

    const mentions = Array.from({ length: 6 }, () => `[[c:${numericIds[charIds[0]]}]]`).join(' ');
    const tooMany = await post(`${withPeer(a, c)}/messages`, a, { text: mentions });
    expect(tooMany.json().error.code).toBe('CHAT_TOO_MANY_MENTIONS');

    const blank = await post(`${withPeer(a, c)}/messages`, a, { text: '‮​  ' });
    expect(blank.json().error.code).toBe('CHAT_EMPTY_MESSAGE');

    await post(`${withPeer(a, c)}/messages`, a, { text: 'olá‮\u0007 mundo' });
    const view = (await get(withPeer(c, a) + q(c))).json().data;
    expect(view.messages[0].body).toBe('olá mundo');
  });

  it('sala pública: todos leem, o autor apaga só a própria mensagem, bloqueado some para quem bloqueou e há limite de envio', async () => {
    const { a, b, c } = players;
    const sent = await post(`${base(a)}/public/messages`, a, { text: `Bom dia, sala! [[c:${numericIds[charIds[1]]}]]` });
    expect(sent.statusCode).toBe(200);
    const messageId = sent.json().data.messageId;

    const room = (await get(`${base(b)}/public` + q(b))).json().data;
    const msg = room.messages.find((m: any) => m.id === messageId);
    expect(msg).toMatchObject({ mine: false, author: { publicId: a.publicId, name: a.name } });
    expect(room.characters[numericIds[charIds[1]]].ownerPublicId).toBe(b.publicId);

    await post(`${withPeer(c, a)}/block`, c);
    const roomForBlocker = (await get(`${base(c)}/public` + q(c))).json().data;
    expect(roomForBlocker.messages.some((m: any) => m.id === messageId)).toBe(false);
    await del(`${withPeer(c, a)}/block` + q(c));

    const othersDelete = await del(`${base(b)}/public/messages/${messageId}` + q(b));
    expect(othersDelete.statusCode).toBe(404);
    const ownDelete = await del(`${base(a)}/public/messages/${messageId}` + q(a));
    expect(ownDelete.statusCode).toBe(200);
    expect((await get(`${base(b)}/public` + q(b))).json().data.messages.some((m: any) => m.id === messageId)).toBe(false);

    const anonymous = await get(`${base(a)}/public`);
    expect(anonymous.json().success).toBe(false);

    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await post(`${base(b)}/public/messages`, b, { text: `msg ${i}` })).statusCode);
    expect(codes.slice(0, 6).every((code) => code === 200)).toBe(true);
    expect(codes[6]).toBe(429);
  });

  it('@personagem sugere primeiro o seu harém, depois o do outro (sem coleção privada) e por fim o catálogo', async () => {
    const { a, b } = players;
    const res = await get(`${base(a)}/mentions` + q(a, `&q=${encodeURIComponent(tag)}&peer=${encodeURIComponent(b.publicId)}`));
    const results = res.json().data;
    expect(results.length).toBeLessThanOrEqual(5);
    expect(results[0]).toMatchObject({ id: charIds[0], ownerPublicId: a.publicId });
    expect(results[1]).toMatchObject({ id: charIds[1], ownerPublicId: b.publicId });
    expect(results.slice(2).map((r: any) => r.id)).toEqual([charIds[2], charIds[3]]);

    const short = await get(`${base(a)}/mentions` + q(a, '&q=C'));
    expect(short.json().data).toEqual([]);
  });

  it('historico: `before` devolve o lote anterior em ordem ascendente, sem duplicar a borda, e `hasMore` fecha no inicio', async () => {
    const { a, c } = players;
    const low = a.id < c.id ? a.id : c.id;
    const high = a.id < c.id ? c.id : a.id;
    const thread = await server.prisma.chatThread.upsert({
      where: { userLowId_userHighId: { userLowId: low, userHighId: high } },
      update: {},
      create: { userLowId: low, userHighId: high, requesterId: a.id, status: 'ACTIVE' },
    });
    const baseMs = Date.now() + 60_000;
    const created: any[] = [];
    for (let i = 0; i < 55; i++) {
      created.push(
        await server.prisma.chatMessage.create({
          data: { threadId: thread.id, authorId: i % 2 ? c.id : a.id, body: `hist-${suffix}-${i}`, createdAt: new Date(baseMs + i * 1000) },
        })
      );
    }
    const first = (await get(withPeer(a, c) + q(a))).json().data;
    expect(first.messages).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(first.oldest).toEqual({ createdAt: created[5].createdAt.toISOString(), id: created[5].id });
    expect(first.messages[0].id).toBe(created[5].id);
    expect(first.messages[49].id).toBe(created[54].id);

    const older = (await get(withPeer(a, c) + q(a, `&before=${encodeURIComponent(first.oldest.createdAt)}&beforeId=${encodeURIComponent(first.oldest.id)}`))).json().data;
    expect(older.messages.slice(0, 5).map((m: any) => m.id)).toEqual(created.slice(0, 5).map((m: any) => m.id));
    expect(older.messages.map((m: any) => m.id)).not.toContain(created[5].id);
    expect(older.hasMore).toBe(false);
    const stamps = older.messages.map((m: any) => new Date(m.createdAt).getTime());
    expect(stamps).toEqual([...stamps].sort((x, y) => x - y));
  });

  it('sala publica: `before` traz o lote anterior sem repetir a borda do primeiro lote', async () => {
    const { a, b } = players;
    const baseMs = Date.now() + 120_000;
    const created: any[] = [];
    for (let i = 0; i < 55; i++) {
      created.push(
        await server.prisma.chatMessage.create({
          data: { threadId: null, authorId: a.id, body: `pub-${suffix}-${i}`, createdAt: new Date(baseMs + i * 1000) },
        })
      );
    }
    const first = (await get(`${base(b)}/public` + q(b))).json().data;
    expect(first.messages).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(first.oldest.id).toBe(created[5].id);
    const older = (await get(`${base(b)}/public` + q(b, `&before=${encodeURIComponent(first.oldest.createdAt)}&beforeId=${encodeURIComponent(first.oldest.id)}`))).json().data;
    const olderIds = older.messages.map((m: any) => m.id);
    const mine = created.slice(0, 5).map((m: any) => m.id);
    // As 5 mais antigas deste lote aparecem em ordem, entre mensagens de testes anteriores (mais antigas ainda).
    expect(mine.map((id: string) => olderIds.indexOf(id))).toEqual(mine.map((_: string, i: number) => olderIds.indexOf(mine[0]) + i));
    expect(olderIds).not.toContain(created[5].id);
    expect(olderIds).not.toContain(first.messages[0].id);
    const stamps = older.messages.map((m: any) => new Date(m.createdAt).getTime());
    expect(stamps).toEqual([...stamps].sort((x, y) => x - y));
  });

  it('nenhuma resposta do chat expõe o identificador interno (telefone/JID) dos jogadores', async () => {
    const { a, b } = players;
    const bodies = [
      (await get(base(b) + q(b))).body,
      (await get(withPeer(b, a) + q(b))).body,
      (await get(`${base(a)}/public` + q(a))).body,
      (await get(`${base(a)}/mentions` + q(a, `&q=${encodeURIComponent(tag)}&peer=${encodeURIComponent(b.publicId)}`))).body,
    ];
    for (const body of bodies) {
      for (const id of Object.values(ids)) expect(body).not.toContain(id);
    }
  });
});
