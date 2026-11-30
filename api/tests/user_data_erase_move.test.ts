import { describe, it, expect, beforeAll, afterAll } from 'vitest';

process.env.API_KEYS = 'chave-de-teste-ravena';

type Row = { id: string; kakera: number; platform: string; harem: Array<{ characterId: string }> };

function fakePrisma(initial: Row[], admins: Array<{ userId: string; groupId: string }> = []) {
  const users = new Map(initial.map((u) => [u.id, { ...u, harem: [...u.harem] }]));
  const groupAdmins = admins.map((a) => ({ ...a }));
  const claimDecrements: string[][] = [];
  const tx = {
    user: {
      findUnique: async ({ where }: any) => users.get(where.id) ?? null,
      delete: async ({ where }: any) => {
        users.delete(where.id);
        return {};
      },
      update: async ({ where, data }: any) => {
        const row = users.get(where.id)!;
        users.delete(where.id);
        users.set(data.id, { ...row, id: data.id, platform: data.platform });
        return {};
      },
    },
    groupAdmin: {
      deleteMany: async ({ where }: any) => {
        for (let i = groupAdmins.length - 1; i >= 0; i--) if (groupAdmins[i].userId === where.userId) groupAdmins.splice(i, 1);
        return {};
      },
      updateMany: async ({ where, data }: any) => {
        for (const a of groupAdmins) if (a.userId === where.userId) a.userId = data.userId;
        return {};
      },
    },
    $executeRaw: async (_strings: TemplateStringsArray, ids: string[]) => {
      claimDecrements.push(ids);
      return ids.length;
    },
  };
  return {
    users,
    groupAdmins,
    claimDecrements,
    prisma: { ...tx, $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as any,
  };
}

const WA = '5511999990001';
const TG = '700000001';

describe('UserDataService', () => {
  it('erase apaga o usuário e devolve os casados ao estado solteiro', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    const db = fakePrisma(
      [{ id: WA, kakera: 500, platform: 'WHATSAPP', harem: [{ characterId: 'c1' }, { characterId: 'c2' }] }],
      [{ userId: WA, groupId: 'g1' }]
    );
    const result = await new UserDataService(db.prisma).erase(WA);
    expect(result).toEqual({ erased: true, freedMarriages: 2, kakera: 500 });
    expect(db.users.has(WA)).toBe(false);
    expect(db.claimDecrements).toEqual([['c1', 'c2']]);
    expect(db.groupAdmins).toEqual([]);
  });

  it('erase de quem não existe não falha', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    const db = fakePrisma([]);
    expect(await new UserDataService(db.prisma).erase(WA)).toEqual({ erased: false, freedMarriages: 0, kakera: 0 });
  });

  it('move apaga o destino antes e passa tudo da origem para ele', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    const db = fakePrisma(
      [
        { id: TG, kakera: 900, platform: 'TELEGRAM', harem: [{ characterId: 'c9' }] },
        { id: WA, kakera: 100, platform: 'WHATSAPP', harem: [{ characterId: 'c1' }] },
      ],
      [{ userId: TG, groupId: 'g1' }]
    );
    const result = await new UserDataService(db.prisma).move(TG, WA);
    expect(result).toEqual({ moved: true, replaced: true, freedMarriages: 1, kakeraRemoved: 100 });
    expect(db.users.has(TG)).toBe(false);
    expect(db.users.get(WA)).toMatchObject({ kakera: 900, platform: 'WHATSAPP', harem: [{ characterId: 'c9' }] });
    expect(db.claimDecrements).toEqual([['c1']]);
    expect(db.groupAdmins).toEqual([{ userId: WA, groupId: 'g1' }]);
  });

  it('move sem origem não mexe no destino', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    const db = fakePrisma([{ id: WA, kakera: 100, platform: 'WHATSAPP', harem: [{ characterId: 'c1' }] }]);
    expect(await new UserDataService(db.prisma).move(TG, WA)).toMatchObject({ moved: false });
    expect(db.users.get(WA)?.kakera).toBe(100);
    expect(db.claimDecrements).toEqual([]);
  });

  it('move para o mesmo id é recusado', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    await expect(new UserDataService(fakePrisma([]).prisma).move(WA, WA)).rejects.toMatchObject({ code: 'INVALID_MOVE' });
  });
});

describe('rotas /api/private/users/:userId/erase e /move', () => {
  let app: any;
  let db: ReturnType<typeof fakePrisma>;
  const auth = { authorization: 'Bearer chave-de-teste-ravena' };

  beforeAll(async () => {
    const Fastify = (await import('fastify')).default;
    const { privateUserDataRoutes } = await import('../src/routes/private/userData.js');
    db = fakePrisma([
      { id: TG, kakera: 900, platform: 'TELEGRAM', harem: [] },
      { id: WA, kakera: 100, platform: 'WHATSAPP', harem: [] },
      { id: '5511999990009', kakera: 1, platform: 'WHATSAPP', harem: [{ characterId: 'c5' }] },
    ]);
    app = Fastify();
    app.decorate('prisma', db.prisma);
    app.setErrorHandler((err: any, _req: any, reply: any) =>
      reply.status(err.statusCode || 500).send({ success: false, error: { code: err.code, message: err.message } })
    );
    await app.register(privateUserDataRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('sem chave recusa', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/private/users/${WA}/erase` });
    expect(res.statusCode).toBe(401);
  });

  it('erase sem corpo funciona (como o fetch da ravena manda)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/private/users/5511999990009/erase', headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ erased: true, freedMarriages: 1, kakera: 1 });
  });

  it('move exige "to"', async () => {
    const missing = await app.inject({ method: 'POST', url: `/api/private/users/${TG}/move`, headers: auth, payload: {} });
    expect(missing.statusCode).toBe(400);
  });

  it('move passa a origem para o destino e ignora campos a mais', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/private/users/${TG}/move`,
      headers: auth,
      payload: { to: WA, kakera: 999999 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ moved: true, replaced: true });
    expect(db.users.get(WA)?.kakera).toBe(900);
  });
});
