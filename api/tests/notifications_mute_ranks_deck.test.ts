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

/**
 * Rotas HTTP reais (fastify.inject) de:
 * - mutar/desmutar tipos de notificação (mutada nasce lida: sem +1 e sem alerta no dispositivo)
 * - edição de rank Waifuletes e rank Mudae no admin
 * - cooldowns de casamento no deck do Waifinder (tela "Pronto para os rolls!")
 */
describe('Notificações mutadas, ranks no admin e cooldowns no deck', () => {
  let server: any;
  const suffix = `${Date.now()}`;
  const userId = `test_notifmute_${suffix}`;
  const characterId = `test_char_rank_${suffix}`;
  let token = '';
  let publicId = '';
  let adminToken = '';
  const sessionKeys: string[] = [];

  beforeAll(async () => {
    process.env.RAVENA_API_URL = 'http://127.0.0.1:9'; // Ravena fora: o deck segue sem bônus
    const { config } = await import('../src/config.js');
    config.RAVENA_API_URL = process.env.RAVENA_API_URL;

    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.user.create({
      data: { id: userId, name: 'Notif Mute Tester', platform: 'WHATSAPP', kakera: 0 },
    });
    await server.prisma.character.create({
      data: { id: characterId, name: 'Rank Tester', series: 'Test Series', baseRarity: 'COMMON', rank: 5000, waifuRank: 9999 },
    });

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    const s = await ws.createUserSession(userId);
    token = s.token;
    publicId = s.publicId;
    const admin = await ws.createAdminSession();
    adminToken = admin.token;
    sessionKeys.push(`web:session:${token}`, `admin:session:${adminToken}`);
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.userNotification.deleteMany({ where: { userId } });
        await server.prisma.user.deleteMany({ where: { id: userId } });
        await server.prisma.character.deleteMany({ where: { id: characterId } });
      }
      if (server?.redis) {
        const keys = [...sessionKeys, `rolls:${userId}`];
        for (const r of ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']) keys.push(`cooldown:claim:${userId}:${r}`);
        await server.redis.del(...keys);
      }
    } finally {
      if (server) await server.close();
    }
  });

  const getNotifications = async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/web/user/${publicId}/notifications?token=${encodeURIComponent(token)}`,
    });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  };

  const setMute = (type: string, muted: boolean, extra: Record<string, unknown> = {}) =>
    server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/notifications/mute`,
      payload: { token, type, muted, ...extra },
    });

  it('muta um tipo: não lidas daquele tipo viram lidas e novas já chegam lidas', async () => {
    const { NotificationService } = await import('../src/services/NotificationService.js');
    const ns = new NotificationService(server.prisma);

    await ns.createNotification({ userId, type: 'COVET_RECEIVED', title: 'Cobiça 1', message: 'x' });
    await ns.createNotification({ userId, type: 'CHAT_REQUEST', title: 'Chat 1', message: 'x' });

    let data = await getNotifications();
    expect(data.unreadCount).toBe(2);
    expect(data.mutedTypes).toEqual([]);

    const res = await setMute('COVET_RECEIVED', true);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.mutedTypes).toEqual(['COVET_RECEIVED']);

    data = await getNotifications();
    expect(data.mutedTypes).toEqual(['COVET_RECEIVED']);
    expect(data.unreadCount).toBe(1); // só o CHAT_REQUEST segue como novo

    await ns.createNotification({ userId, type: 'COVET_RECEIVED', title: 'Cobiça 2', message: 'x' });
    data = await getNotifications();
    expect(data.unreadCount).toBe(1);
    const covet2 = data.notifications.find((n: any) => n.title === 'Cobiça 2');
    expect(covet2).toBeTruthy();
    expect(covet2.isRead).toBe(true); // continua na lista, mas sem +1

    // Polling de alerta do dispositivo usa unreadOnly: a mutada não aparece
    const unreadRes = await server.inject({
      method: 'GET',
      url: `/api/web/user/${publicId}/notifications?token=${encodeURIComponent(token)}&unreadOnly=true`,
    });
    const unreadTitles = unreadRes.json().data.notifications.map((n: any) => n.title);
    expect(unreadTitles).toEqual(['Chat 1']);
  });

  it('createMany (personagem atualizado) respeita o mute de cada usuário', async () => {
    await setMute('CHARACTER_UPDATED', true);
    await server.prisma.wishlistEntry.create({ data: { userId, characterId } });
    try {
      const { NotificationService } = await import('../src/services/NotificationService.js');
      await new NotificationService(server.prisma).notifyCharacterModification(characterId, ['Nome']);
      const created = await server.prisma.userNotification.findFirst({
        where: { userId, type: 'CHARACTER_UPDATED' },
      });
      expect(created?.isRead).toBe(true);
    } finally {
      await server.prisma.wishlistEntry.deleteMany({ where: { userId, characterId } });
    }
  });

  it('force ignora o mute (aviso de confisco)', async () => {
    await setMute('SYSTEM', true);
    const { NotificationService } = await import('../src/services/NotificationService.js');
    const n = await new NotificationService(server.prisma).createNotification({
      userId, type: 'SYSTEM', title: 'Confisco', message: 'x', force: true,
    });
    expect(n.isRead).toBe(false);
  });

  it('desmuta: novas voltam a contar como não lidas', async () => {
    const res = await setMute('COVET_RECEIVED', false);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.mutedTypes).not.toContain('COVET_RECEIVED');

    const { NotificationService } = await import('../src/services/NotificationService.js');
    const n = await new NotificationService(server.prisma).createNotification({
      userId, type: 'COVET_RECEIVED', title: 'Cobiça 3', message: 'x',
    });
    expect(n.isRead).toBe(false);
  });

  it('rejeita tipo inválido e sessão inválida; ignora campos extras', async () => {
    expect((await setMute('NAO_EXISTE', true)).statusCode).toBe(400);
    // Campo extra é descartado pelo Ajv (removeAdditional): vale só para o dono da sessão
    const extra = await setMute('CHAT_REQUEST', false, { userId: 'outro' });
    expect(extra.statusCode).toBe(200);
    expect(extra.json().data.mutedTypes).not.toContain('CHAT_REQUEST');
    const res = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/notifications/mute`,
      payload: { token: 'token-invalido', type: 'CHAT_REQUEST', muted: true },
    });
    expect(res.statusCode).toBe(401);
  });

  it('admin edita rank Waifuletes e rank Mudae; vazio limpa e inválido recusa', async () => {
    const put = (payload: Record<string, unknown>) =>
      server.inject({
        method: 'PUT',
        url: `/api/admin/characters/${characterId}`,
        headers: { Authorization: `Bearer ${adminToken}` },
        payload,
      });

    let res = await put({ waifuRank: '123', rank: '45' });
    expect(res.statusCode).toBe(200);
    let row = await server.prisma.character.findUnique({ where: { id: characterId } });
    expect(row.waifuRank).toBe(123);
    expect(row.rank).toBe(45);

    res = await put({ waifuRank: '', rank: '' });
    expect(res.statusCode).toBe(200);
    row = await server.prisma.character.findUnique({ where: { id: characterId } });
    expect(row.waifuRank).toBeNull();
    expect(row.rank).toBeNull();

    res = await put({ rank: '-3' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');

    // Sem os campos de rank, não mexe neles
    await put({ rank: '77' });
    res = await put({ name: 'Rank Tester' });
    expect(res.statusCode).toBe(200);
    row = await server.prisma.character.findUnique({ where: { id: characterId } });
    expect(row.rank).toBe(77);
  });

  it('deck do Waifinder devolve os cooldowns de casamento por raridade', async () => {
    await server.redis.set(`cooldown:claim:${userId}:RARE`, '1', 'EX', 1200);
    const res = await server.inject({
      method: 'GET',
      url: `/api/web/waifinder/deck?token=${encodeURIComponent(token)}&publicId=${encodeURIComponent(publicId)}`,
    });
    expect(res.statusCode).toBe(200);
    const cds = res.json().data.user.rolls.claimCooldowns;
    expect(cds).toBeTruthy();
    expect(cds.RARE).toBeGreaterThan(1100);
    expect(cds.COMMON).toBe(0);
    expect(Object.keys(cds).sort()).toEqual(['COMMON', 'EPIC', 'LEGENDARY', 'RARE', 'UNCOMMON']);
  });
});
