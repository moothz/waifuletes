import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { Rarity } from '@prisma/client';
import { buildServer } from '../src/server.js';
import { WebSessionService } from '../src/services/WebSessionService.js';
import { config } from '../src/config.js';

const getApiKey = () => config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');

const CROWN = 'border_don_crown'; // tier 3, doação
const TIER1 = 'border_don_gold_studs'; // tier 1, doação
const REGULAR = 'border_gold_double_animated_gradient_pulse'; // tier 0 (sem tier no config)

describe('Bordas em massa (equip-borders-bulk)', () => {
  let app: FastifyInstance;
  let webSession: WebSessionService;
  const suffix = Date.now().toString(36);
  const testUserId = `test_bulk_border_user_${suffix}`;
  const testGroupId = `test_bulk_border_group_${suffix}`;
  const legendaryId = `test_bulk_legendary_${suffix}`;
  const epicId = `test_bulk_epic_${suffix}`;
  const rareId = `test_bulk_rare_${suffix}`;
  const commonId = `test_bulk_common_${suffix}`;
  const mythicId = `test_bulk_mythic_${suffix}`;
  let collectionId = '';
  let userToken = '';

  const bulk = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/web/user/shop/equip-borders-bulk', payload });

  const borderOf = async (characterId: string) => {
    const entry = await app.prisma.haremEntry.findUnique({
      where: { userId_characterId: { userId: testUserId, characterId } },
      select: { equippedBorderId: true },
    });
    return entry?.equippedBorderId ?? null;
  };

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
    webSession = new WebSessionService(app.redis, app.prisma);

    await app.prisma.user.create({ data: { id: testUserId, name: 'Jogador Teste Bulk', kakera: 5_000_000 } });
    await app.prisma.group.create({ data: { id: testGroupId, name: 'Grupo Teste Bulk' } });

    await app.prisma.character.createMany({
      data: [
        { id: legendaryId, name: 'Bulk Legendary', series: 'Test Series', baseRarity: Rarity.LEGENDARY, imageUrls: ['/media/characters/default.jpg'] },
        { id: epicId, name: 'Bulk Epic', series: 'Test Series', baseRarity: Rarity.EPIC, imageUrls: ['/media/characters/default.jpg'] },
        { id: rareId, name: 'Bulk Rare', series: 'Test Series', baseRarity: Rarity.RARE, imageUrls: ['/media/characters/default.jpg'] },
        { id: commonId, name: 'Bulk Common', series: 'Test Series', baseRarity: Rarity.COMMON, imageUrls: ['/media/characters/default.jpg'] },
        { id: mythicId, name: 'Bulk Mythic', series: 'Test Series', baseRarity: Rarity.RARE, isMythic: true, creatorUserId: testUserId, imageUrls: ['/media/characters/default.jpg'] },
      ],
    });

    const collection = await app.prisma.userCollection.create({
      data: { userId: testUserId, name: `Bulk Col ${suffix}` },
    });
    collectionId = collection.id;

    // Lendário e Épico dentro da coleção; demais fora (collectionId null).
    await app.prisma.haremEntry.createMany({
      data: [
        { userId: testUserId, characterId: legendaryId, claimedInGroup: testGroupId, keys: 2, collectionId },
        { userId: testUserId, characterId: epicId, claimedInGroup: testGroupId, keys: 5, collectionId },
        { userId: testUserId, characterId: rareId, claimedInGroup: testGroupId, keys: 1 },
        { userId: testUserId, characterId: commonId, claimedInGroup: testGroupId, keys: 9 },
        { userId: testUserId, characterId: mythicId, claimedInGroup: testGroupId, keys: 1 },
      ],
    });

    // 1 cópia de cada borda (grant direto: bordas doadoras não são compráveis).
    await app.prisma.userInventory.createMany({
      data: [
        { userId: testUserId, itemId: CROWN, quantity: 1 },
        { userId: testUserId, itemId: TIER1, quantity: 1 },
        { userId: testUserId, itemId: REGULAR, quantity: 1 },
      ],
    });

    const session = await webSession.createUserSession(testUserId);
    userToken = session.token;
    expect(getApiKey().length).toBeGreaterThan(0);
  });

  afterAll(async () => {
    try {
      await app.prisma.haremEntry.deleteMany({ where: { userId: testUserId } });
      await app.prisma.userInventory.deleteMany({ where: { userId: testUserId } });
      await app.prisma.userCollection.deleteMany({ where: { userId: testUserId } });
      await app.prisma.character.deleteMany({
        where: { id: { in: [legendaryId, epicId, rareId, commonId, mythicId] } },
      });
      await app.prisma.user.deleteMany({ where: { id: testUserId } });
      await app.prisma.group.deleteMany({ where: { id: testGroupId } });
    } finally {
      await app.close();
    }
  });

  it('auto (dryRun): melhores personagens recebem as melhores bordas, mítico pulado, sem gravar', async () => {
    const res = await bulk({ token: userToken, mode: 'auto', scope: 'harem', dryRun: true });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.dryRun).toBe(true);
    expect(data.assignments).toEqual([
      expect.objectContaining({ characterId: legendaryId, itemId: CROWN }),
      expect.objectContaining({ characterId: epicId, itemId: TIER1 }),
      expect.objectContaining({ characterId: rareId, itemId: REGULAR }),
    ]);
    expect(data.skippedMythic).toEqual([mythicId]);
    expect(data.unassigned).toEqual([commonId]);
    expect(await borderOf(legendaryId)).toBeNull();
  });

  it('auto executa na transação e respeita cópias', async () => {
    const res = await bulk({ token: userToken, mode: 'auto', scope: 'harem' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.applied).toBe(3);
    expect(await borderOf(legendaryId)).toBe(CROWN);
    expect(await borderOf(epicId)).toBe(TIER1);
    expect(await borderOf(rareId)).toBe(REGULAR);
    expect(await borderOf(commonId)).toBeNull();
    expect(await borderOf(mythicId)).toBeNull();
  });

  it('clear em coleção só remove as bordas da coleção', async () => {
    const dry = await bulk({ token: userToken, mode: 'clear', scope: 'collection', collectionId, dryRun: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json().data.cleared).toBe(2);

    const res = await bulk({ token: userToken, mode: 'clear', scope: 'collection', collectionId });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.applied).toBe(2);
    expect(await borderOf(legendaryId)).toBeNull();
    expect(await borderOf(epicId)).toBeNull();
    expect(await borderOf(rareId)).toBe(REGULAR);
  });

  it('assign equipa uma borda nos marcados e pula mítico/inexistente', async () => {
    // Terceira cópia da borda regular: rare já usa 1, e common + epic vão usar mais 2.
    await app.prisma.userInventory.update({
      where: { userId_itemId: { userId: testUserId, itemId: REGULAR } },
      data: { quantity: 3 },
    });
    const res = await bulk({
      token: userToken,
      mode: 'assign',
      itemId: REGULAR,
      characterIds: [commonId, epicId, mythicId, `test_bulk_missing_${suffix}`],
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.applied).toBe(2);
    expect(data.skippedMythic).toEqual([mythicId]);
    expect(data.skippedNotFound).toEqual([`test_bulk_missing_${suffix}`]);
    expect(await borderOf(commonId)).toBe(REGULAR);
    expect(await borderOf(epicId)).toBe(REGULAR);
    expect(await borderOf(mythicId)).toBeNull();
  });

  it('assign respeita cópias: exceder devolve 409 e não grava', async () => {
    // Coroa: 1 cópia, 0 usos. Equipa no lendário, depois tenta de novo no comum (sozinho ou junto com quem já usa).
    const ok = await bulk({ token: userToken, mode: 'assign', itemId: CROWN, characterIds: [legendaryId] });
    expect(ok.statusCode).toBe(200);
    const err = await bulk({ token: userToken, mode: 'assign', itemId: CROWN, characterIds: [commonId] });
    expect(err.statusCode).toBe(409);
    expect(err.json().error.code).toBe('BORDER_ALL_COPIES_EQUIPPED');
    const errWithExisting = await bulk({
      token: userToken,
      mode: 'assign',
      itemId: CROWN,
      characterIds: [legendaryId, commonId],
    });
    expect(errWithExisting.statusCode).toBe(409);
    expect(errWithExisting.json().error.code).toBe('BORDER_ALL_COPIES_EQUIPPED');
    expect(await borderOf(commonId)).toBe(REGULAR);
    expect(await borderOf(legendaryId)).toBe(CROWN);
  });

  it('auto em coleção desconta cópias equipadas fora do escopo', async () => {
    const res = await bulk({ token: userToken, mode: 'auto', scope: 'collection', collectionId, dryRun: true });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    // REGULAR tem 3 cópias, 2 fora da coleção (rare/common) -> só 1 vaga; Coroa e Nv.1 livres.
    expect(data.assignments).toEqual([
      expect.objectContaining({ characterId: legendaryId, itemId: CROWN }),
      expect.objectContaining({ characterId: epicId, itemId: TIER1 }),
    ]);
    expect(data.unassigned).toEqual([]);
  });

  it('rejeita coleção alheia e modo assign sem personagem', async () => {
    const badCol = await bulk({ token: userToken, mode: 'clear', scope: 'collection', collectionId: 'nao-existe' });
    expect(badCol.statusCode).toBe(404);
    expect(badCol.json().error.code).toBe('COLLECTION_NOT_FOUND');

    const empty = await bulk({ token: userToken, mode: 'assign', itemId: REGULAR, characterIds: [] });
    expect(empty.statusCode).toBe(400);
  });
});
