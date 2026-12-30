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
const USER_ID = `test_colhl_${SUFFIX}`;
const API_KEY = (process.env.API_KEYS || process.env.API_KEY || '').split(',')[0].trim();
const CHAR_A = `test_colhl_a_${SUFFIX}`;
const CHAR_B = `test_colhl_b_${SUFFIX}`;
const CHAR_C = `test_colhl_c_${SUFFIX}`;
const CHAR_OUT = `test_colhl_out_${SUFFIX}`;

describe.skipIf(!process.env.DATABASE_URL || !API_KEY)('Destaque por pasta + ordenação (feedback #187)', () => {
  let server: any;
  let collectionId = '';
  let publicId = '';
  let token = '';

  const authHeaders = () => ({ Authorization: `Bearer ${API_KEY}` });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.user.create({ data: { id: USER_ID, name: 'Destaque Teste', platform: 'WHATSAPP', kakera: 0 } });

    for (const [id, name] of [[CHAR_A, 'Destaque A'], [CHAR_B, 'Destaque B'], [CHAR_C, 'Destaque C'], [CHAR_OUT, 'Destaque Fora']] as const) {
      await server.prisma.character.create({
        data: { id, name, series: 'Serie Destaque Teste', baseRarity: 'COMMON', gender: 'FEMALE', isActive: true },
      });
      await server.prisma.haremEntry.create({
        data: { userId: USER_ID, characterId: id, claimedInGroup: 'test_group' },
      });
    }

    const createRes = await server.inject({
      method: 'POST',
      url: `/user/${USER_ID}/collections`,
      headers: authHeaders(),
      payload: { name: 'Pasta Destaque Teste' },
    });
    expect(createRes.statusCode).toBe(200);
    collectionId = JSON.parse(createRes.body).data.id;
    expect(collectionId).toBeTruthy();

    for (const charId of [CHAR_A, CHAR_B, CHAR_C]) {
      const addRes = await server.inject({
        method: 'POST',
        url: `/user/${USER_ID}/collections/${collectionId}/characters`,
        headers: authHeaders(),
        payload: { characterId: charId },
      });
      expect(addRes.statusCode).toBe(200);
    }

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    const session = await ws.createUserSession(USER_ID);
    publicId = session.publicId;
    token = session.token;
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.haremEntry.deleteMany({ where: { userId: USER_ID } });
        await server.prisma.userCollection.deleteMany({ where: { userId: USER_ID } });
        await server.prisma.character.deleteMany({ where: { id: { in: [CHAR_A, CHAR_B, CHAR_C, CHAR_OUT] } } });
        await server.prisma.user.deleteMany({ where: { id: USER_ID } });
      }
      await server?.close();
    } catch (_) {}
  });

  it('toggle liga/desliga o destaque e aceita valor explícito idempotente', async () => {
    const on = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_A },
    });
    expect(on.statusCode).toBe(200);
    expect(JSON.parse(on.body).data.isHighlighted).toBe(true);

    const again = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_A, isHighlighted: true },
    });
    expect(JSON.parse(again.body).data.isHighlighted).toBe(true);

    const off = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_A },
    });
    expect(JSON.parse(off.body).data.isHighlighted).toBe(false);

    const entry = await server.prisma.haremEntry.findUnique({ where: { userId_characterId: { userId: USER_ID, characterId: CHAR_A } } });
    expect(entry.isHighlighted).toBe(false);
    // Favorito global não é afetado pelo destaque da pasta
    expect(entry.isFavorite).toBe(false);
  });

  it('rejeita destaque de personagem fora da pasta e sem sessão', async () => {
    const outside = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_OUT },
    });
    expect(outside.statusCode).toBe(400);
    expect(JSON.parse(outside.body).error.code).toBe('NOT_IN_COLLECTION');

    const noToken = await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token: 'invalido', characterId: CHAR_A },
    });
    expect(noToken.statusCode).toBe(401);
  });

  it('reorder persiste a ordem e listUserCollections põe destaques primeiro', async () => {
    // C em destaque, ordem manual: C, A, B (B destaca depois, mas fica atrás de C)
    await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_C, isHighlighted: true },
    });
    await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_B, isHighlighted: true },
    });

    const orderRes = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/collections/${collectionId}/order`,
      payload: { token, characterIds: [CHAR_C, CHAR_A, CHAR_B] },
    });
    expect(orderRes.statusCode).toBe(200);
    expect(JSON.parse(orderRes.body).data.count).toBe(3);

    const entries = await server.prisma.haremEntry.findMany({
      where: { userId: USER_ID, collectionId },
      select: { characterId: true, collectionOrder: true, isHighlighted: true },
    });
    const byChar = Object.fromEntries(entries.map((e: any) => [e.characterId, e]));
    expect(byChar[CHAR_C].collectionOrder).toBe(1);
    expect(byChar[CHAR_A].collectionOrder).toBe(2);
    expect(byChar[CHAR_B].collectionOrder).toBe(3);

    const { CollectionService } = await import('../src/services/CollectionService.js');
    const { CharacterService } = await import('../src/services/CharacterService.js');
    const svc = new CollectionService(server.prisma, new CharacterService(server.prisma));
    const cols = await svc.listUserCollections(USER_ID);
    const col = cols.find((c: any) => c.id === collectionId);
    // Destaques primeiro respeitando a ordem manual (C antes de B); não-destaque por último
    expect(col.characters.map((c: any) => c.id)).toEqual([CHAR_C, CHAR_B, CHAR_A]);
    expect(col.characters[0].isHighlighted).toBe(true);
    expect(col.characters[2].isHighlighted).toBe(false);
  });

  it('reorder rejeita conjunto incompleto, duplicado e sem sessão', async () => {
    const incomplete = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/collections/${collectionId}/order`,
      payload: { token, characterIds: [CHAR_A, CHAR_B] },
    });
    expect(incomplete.statusCode).toBe(400);

    const dup = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/collections/${collectionId}/order`,
      payload: { token, characterIds: [CHAR_A, CHAR_A, CHAR_B] },
    });
    expect(dup.statusCode).toBe(400);

    const noToken = await server.inject({
      method: 'PUT',
      url: `/api/web/user/${publicId}/collections/${collectionId}/order`,
      payload: { token: 'invalido', characterIds: [CHAR_A, CHAR_B, CHAR_C] },
    });
    expect(noToken.statusCode).toBe(401);
  });

  it('remover da pasta reseta destaque e ordem', async () => {
    const removeRes = await server.inject({
      method: 'DELETE',
      url: `/api/web/user/${publicId}/collections/characters/${CHAR_C}`,
      query: { token },
    });
    expect(removeRes.statusCode).toBe(200);

    const entry = await server.prisma.haremEntry.findUnique({ where: { userId_characterId: { userId: USER_ID, characterId: CHAR_C } } });
    expect(entry.collectionId).toBeNull();
    expect(entry.isHighlighted).toBe(false);
    expect(entry.collectionOrder).toBe(0);
  });

  it('excluir a pasta reseta destaque e ordem dos personagens que estavam nela', async () => {
    await server.inject({
      method: 'POST',
      url: `/api/web/user/${publicId}/collections/${collectionId}/highlight`,
      payload: { token, characterId: CHAR_B, isHighlighted: true },
    });

    const delRes = await server.inject({
      method: 'DELETE',
      url: `/user/${USER_ID}/collections/${collectionId}`,
      headers: authHeaders(),
    });
    expect(delRes.statusCode).toBe(200);

    const entryB = await server.prisma.haremEntry.findUnique({ where: { userId_characterId: { userId: USER_ID, characterId: CHAR_B } } });
    const entryA = await server.prisma.haremEntry.findUnique({ where: { userId_characterId: { userId: USER_ID, characterId: CHAR_A } } });
    expect(entryB.collectionId).toBeNull();
    expect(entryB.isHighlighted).toBe(false);
    expect(entryB.collectionOrder).toBe(0);
    expect(entryA.collectionId).toBeNull();
    expect(entryA.isHighlighted).toBe(false);
    expect(entryA.collectionOrder).toBe(0);
  });
});
