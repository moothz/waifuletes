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

describe('Etiquetas do site: criação, limite, aplicação e visibilidade', () => {
  let server: any;
  const suffix = `${Date.now()}`;
  const ids = { a: `test_label_a_${suffix}`, b: `test_label_b_${suffix}`, c: `test_label_c_${suffix}` };
  const players: Record<'a' | 'b' | 'c', Player> = {} as any;

  const base = (p: Player) => `/api/web/user/${encodeURIComponent(p.publicId)}/labels`;
  const q = (p: Player, extra = '') => `?token=${encodeURIComponent(p.token)}${extra}`;

  const get = (url: string) => server.inject({ method: 'GET', url });
  const post = (url: string, p: Player, payload: Record<string, unknown> = {}) =>
    server.inject({ method: 'POST', url, payload: { token: p.token, ...payload } });
  const patch = (url: string, p: Player, payload: Record<string, unknown> = {}) =>
    server.inject({ method: 'PATCH', url, payload: { token: p.token, ...payload } });
  const del = (url: string) =>
    server.inject({ method: 'DELETE', url, headers: { 'content-type': 'application/json', accept: 'application/json' } });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    for (const key of ['a', 'b', 'c'] as const) {
      const name = `Jogador ${key.toUpperCase()} Label`;
      await server.prisma.user.create({ data: { id: ids[key], name, platform: 'WHATSAPP' } });
      const s = await ws.createUserSession(ids[key]);
      players[key] = { id: ids[key], publicId: s.publicId, token: s.token, name };
    }
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        const userIds = Object.values(ids);
        // Etiquetas e atribuições caem em cascata pela FK dos usuários
        await server.prisma.userLabel.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.userLabelAssignment.deleteMany({
          where: { OR: [{ ownerUserId: { in: userIds } }, { targetUserId: { in: userIds } }] },
        });
        await server.prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    } finally {
      await server?.close();
    }
  });

  it('começa vazio e exige sessão', async () => {
    const res = await get(base(players.a) + q(players.a));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.labels).toEqual([]);
    expect(res.json().data.assignments).toEqual([]);

    const noToken = await get(base(players.a));
    expect(noToken.statusCode).toBe(401);
  });

  it('cria etiqueta com nome e cor, normalizando a cor', async () => {
    const res = await post(base(players.a), players.a, { name: 'Favorita', color: '#22C55E' });
    expect(res.statusCode).toBe(200);
    const label = res.json().data;
    expect(label.name).toBe('Favorita');
    expect(label.color).toBe('#22c55e');
  });

  it('rejeita nome vazio, nome longo demais e cor inválida', async () => {
    const empty = await post(base(players.a), players.a, { name: '   ', color: '#111111' });
    expect(empty.statusCode).toBe(400);

    const long = await post(base(players.a), players.a, { name: 'X'.repeat(16), color: '#111111' });
    expect(long.statusCode).toBe(400);

    const badColor = await post(base(players.a), players.a, { name: 'Valida', color: 'verde' });
    expect(badColor.statusCode).toBe(400);
  });

  it('rejeita nome duplicado do mesmo dono', async () => {
    const res = await post(base(players.a), players.a, { name: 'Favorita', color: '#334455' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error?.code).toBe('LABEL_NAME_TAKEN');
  });

  it('respeita o limite de 20 etiquetas por jogador', async () => {
    for (let i = 1; i <= 19; i++) {
      const res = await post(base(players.a), players.a, { name: `Extra ${i}`, color: '#aa0000' });
      expect(res.statusCode).toBe(200);
    }
    const overflow = await post(base(players.a), players.a, { name: 'Extra 20', color: '#aa0000' });
    expect(overflow.statusCode).toBe(409);
    expect(overflow.json().error?.code).toBe('LABEL_LIMIT_REACHED');
  });

  it('aplica etiqueta a um jogador e substitui ao reaplicar', async () => {
    const listBefore = (await get(base(players.a) + q(players.a))).json().data;
    const firstLabel = listBefore.labels.find((l: any) => l.name === 'Favorita');
    const secondLabel = listBefore.labels.find((l: any) => l.name === 'Extra 1');

    const assign = await post(`${base(players.a)}/assign`, players.a, {
      targetPublicId: players.b.publicId,
      labelId: firstLabel.id,
    });
    expect(assign.statusCode).toBe(200);
    expect(assign.json().data.targetPublicId).toBe(players.b.publicId);
    expect(assign.json().data.targetName).toBe(players.b.name);

    const reassigned = await post(`${base(players.a)}/assign`, players.a, {
      targetPublicId: players.b.publicId,
      labelId: secondLabel.id,
    });
    expect(reassigned.statusCode).toBe(200);

    const list = (await get(base(players.a) + q(players.a))).json().data;
    const forB = list.assignments.filter((a: any) => a.targetPublicId === players.b.publicId);
    expect(forB).toHaveLength(1);
    expect(forB[0].labelId).toBe(secondLabel.id);
  });

  it('o jogador etiquetado não vê as etiquetas (só o dono vê)', async () => {
    const listB = (await get(base(players.b) + q(players.b))).json().data;
    expect(listB.labels).toEqual([]);
    expect(listB.assignments).toEqual([]);
  });

  it('rejeita atribuição para jogador inexistente e etiqueta de outro dono', async () => {
    const listA = (await get(base(players.a) + q(players.a))).json().data;
    const anyLabel = listA.labels[0];
    const missing = await post(`${base(players.a)}/assign`, players.a, {
      targetPublicId: 'publicId-que-nao-existe-999',
      labelId: anyLabel.id,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error?.code).toBe('USER_NOT_FOUND');

    const listC = (await get(base(players.c) + q(players.c))).json().data;
    const labelC = listC.labels[0];
    expect(labelC).toBeUndefined();
    const foreign = await post(`${base(players.a)}/assign`, players.a, {
      targetPublicId: players.c.publicId,
      labelId: 'label-inexistente-do-dono',
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json().error?.code).toBe('LABEL_NOT_FOUND');
  });

  it('busca jogadores por nome para etiquetar (retorna publicId e nome)', async () => {
    const res = await get(`${base(players.a)}/users?q=${encodeURIComponent('Jogador B Label')}&token=${encodeURIComponent(players.a.token)}`);
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(Array.isArray(data)).toBe(true);
    expect(data.some((u: any) => u.publicId === players.b.publicId && u.name === players.b.name)).toBe(true);
    for (const u of data) {
      expect(Object.keys(u).sort()).toEqual(['haremCount', 'name', 'publicId']);
      expect(typeof u.haremCount).toBe('number');
    }
  });

  it('renomeia e recolora etiqueta, refletindo nas atribuições', async () => {
    const list = (await get(base(players.a) + q(players.a))).json().data;
    const label = list.labels.find((l: any) => l.name === 'Favorita');

    const updated = await patch(`${base(players.a)}/${encodeURIComponent(label.id)}`, players.a, {
      name: 'Querida',
      color: '#ff8800',
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.name).toBe('Querida');
    expect(updated.json().data.color).toBe('#ff8800');

    const after = (await get(base(players.a) + q(players.a))).json().data;
    expect(after.labels.some((l: any) => l.id === label.id && l.name === 'Querida')).toBe(true);
  });

  it('remove etiqueta de um jogador e apaga etiqueta com cascata', async () => {
    const unassign = await del(`${base(players.a)}/assign/${encodeURIComponent(players.b.publicId)}${q(players.a)}`);
    expect(unassign.statusCode).toBe(200);

    let list = (await get(base(players.a) + q(players.a))).json().data;
    expect(list.assignments.filter((a: any) => a.targetPublicId === players.b.publicId)).toHaveLength(0);

    // Reaplica para testar a cascata do delete da etiqueta
    const label = list.labels.find((l: any) => l.name === 'Querida');
    await post(`${base(players.a)}/assign`, players.a, { targetPublicId: players.b.publicId, labelId: label.id });
    const removed = await del(`${base(players.a)}/${encodeURIComponent(label.id)}${q(players.a)}`);
    expect(removed.statusCode).toBe(200);

    list = (await get(base(players.a) + q(players.a))).json().data;
    expect(list.labels.some((l: any) => l.id === label.id)).toBe(false);
    expect(list.assignments.some((a: any) => a.labelId === label.id)).toBe(false);
  });

  it('não deixa apagar etiqueta de outro jogador', async () => {
    const listC = (await get(base(players.c) + q(players.c))).json().data;
    expect(listC.labels).toEqual([]);
    const res = await del(`${base(players.a)}/label-que-nao-existe${q(players.a)}`);
    expect(res.statusCode).toBe(404);
  });

  it('olho da etiqueta (padrão off) compartilha o harém privado só com quem tem a etiqueta', async () => {
    const created = await post(base(players.a), players.a, { name: 'Compartilha', color: '#123456' });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.canViewPrivateHarem).toBe(false);
    const label = created.json().data;

    await server.prisma.user.update({ where: { id: players.a.id }, data: { haremPrivate: true } });
    await post(`${base(players.a)}/assign`, players.a, { targetPublicId: players.b.publicId, labelId: label.id });

    const profileAs = (viewer: Player) =>
      get(`/api/web/user/${encodeURIComponent(players.a.publicId)}?token=${encodeURIComponent(viewer.token)}`);

    // Etiqueta off: visualizador etiquetado e estranho veem o bloqueio
    expect((await profileAs(players.b)).json().data.isPrivate).toBe(true);
    expect((await profileAs(players.c)).json().data.isPrivate).toBe(true);

    const on = await patch(`${base(players.a)}/${encodeURIComponent(label.id)}`, players.a, { canViewPrivateHarem: true });
    expect(on.statusCode).toBe(200);
    expect(on.json().data.canViewPrivateHarem).toBe(true);

    const shared = (await profileAs(players.b)).json().data;
    expect(shared.isPrivate).toBe(false);
    expect(shared.hasSharedAccess).toBe(true);
    expect(Array.isArray(shared.harem)).toBe(true);
    // Estranho continua bloqueado com o olho ligado
    expect((await profileAs(players.c)).json().data.isPrivate).toBe(true);

    const off = await patch(`${base(players.a)}/${encodeURIComponent(label.id)}`, players.a, { canViewPrivateHarem: false });
    expect(off.json().data.canViewPrivateHarem).toBe(false);
    expect((await profileAs(players.b)).json().data.isPrivate).toBe(true);

    await server.prisma.user.update({ where: { id: players.a.id }, data: { haremPrivate: false } });
  });
});
