import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { Rarity } from '@prisma/client';
import { buildServer } from '../src/server.js';
import { WebSessionService } from '../src/services/WebSessionService.js';
import { DEFAULT_SHOP_ITEMS } from '../src/utils/shopCatalogSeed.js';
import { config } from '../src/config.js';

const getApiKey = () => config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');

describe('Égide do Paraíso (ADD_KEY, hidden, expiração 30d)', () => {
  let app: FastifyInstance;
  let userToken = '';

  const suffix = Date.now().toString(36);
  const testUserId = `test_egide_user_${suffix}`;
  const testGroupId = `test_egide_group_${suffix}`;
  const commonCharId = `test_egide_char_common_${suffix}`;
  const nineCharId = `test_egide_char_nine_${suffix}`;
  const soulmateCharId = `test_egide_char_soulmate_${suffix}`;
  const mythicCharId = `test_egide_char_mythic_${suffix}`;
  const outsiderCharId = `test_egide_char_outsider_${suffix}`;
  const eightCharId = `test_egide_char_eight_${suffix}`;
  const ninePrivCharId = `test_egide_char_nine_priv_${suffix}`;

  const authHeaders = () => ({ Authorization: `Bearer ${getApiKey()}` });

  const grant = (amount: number) =>
    app.inject({
      method: 'POST',
      url: `/api/private/users/${testUserId}/items/grant`,
      headers: authHeaders(),
      payload: { itemId: 'egide_do_paraiso', amount, source: 'natal_event', metadata: { test: true } },
    });

  const use = (characterId?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/web/user/inventory/use',
      payload: { token: userToken, itemId: 'egide_do_paraiso', ...(characterId ? { characterId } : {}) },
    });

  const inventoryRow = async () =>
    app.prisma.userInventory.findUnique({ where: { userId_itemId: { userId: testUserId, itemId: 'egide_do_paraiso' } } });

  // Espia chamadas a /api/market/notify-soulmate disparadas pela rota sob teste.
  const spySoulmateNotify = () => {
    const calls: any[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes('/api/market/notify-soulmate')) {
        calls.push(JSON.parse(init?.body || '{}'));
        return new Response(JSON.stringify({ success: true, notified: true }), { status: 200 });
      }
      return original(input, init);
    }) as typeof fetch;
    return {
      calls,
      restore: () => {
        globalThis.fetch = original;
      },
    };
  };

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();

    const webSession = new WebSessionService(app.redis, app.prisma);
    await app.prisma.user.create({ data: { id: testUserId, name: 'Jogador Teste Égide', kakera: 100_000 } });
    await app.prisma.group.create({ data: { id: testGroupId, name: 'Grupo Teste Égide' } });

    await app.prisma.character.createMany({
      data: [
        { id: commonCharId, name: 'Test Égide Comum', series: 'Test Series', baseRarity: Rarity.COMMON, imageUrls: ['/media/characters/default.jpg'] },
        { id: nineCharId, name: 'Test Égide Nove Chaves', series: 'Test Series', baseRarity: Rarity.RARE, imageUrls: ['/media/characters/default.jpg'] },
        { id: soulmateCharId, name: 'Test Égide Soulmate', series: 'Test Series', baseRarity: Rarity.RARE, imageUrls: ['/media/characters/default.jpg'] },
        { id: mythicCharId, name: 'Test Égide Mítico', series: 'Test Series', baseRarity: Rarity.RARE, isMythic: true, creatorUserId: testUserId, imageUrls: ['/media/characters/default.jpg'] },
        { id: outsiderCharId, name: 'Test Égide Fora do Harém', series: 'Test Series', baseRarity: Rarity.COMMON, imageUrls: ['/media/characters/default.jpg'] },
        { id: eightCharId, name: 'Test Égide Oito Chaves', series: 'Test Series', baseRarity: Rarity.RARE, imageUrls: ['/media/characters/default.jpg'] },
        { id: ninePrivCharId, name: 'Test Égide Nove Privada', series: 'Test Series', baseRarity: Rarity.RARE, imageUrls: ['/media/characters/default.jpg'] },
      ],
    });

    await app.prisma.haremEntry.createMany({
      data: [
        { userId: testUserId, characterId: commonCharId, claimedInGroup: testGroupId, keys: 1 },
        { userId: testUserId, characterId: nineCharId, claimedInGroup: testGroupId, keys: 9 },
        { userId: testUserId, characterId: soulmateCharId, claimedInGroup: testGroupId, keys: 10 },
        { userId: testUserId, characterId: mythicCharId, claimedInGroup: testGroupId, keys: 1 },
        { userId: testUserId, characterId: eightCharId, claimedInGroup: testGroupId, keys: 8 },
        { userId: testUserId, characterId: ninePrivCharId, claimedInGroup: testGroupId, keys: 9 },
      ],
    });
    await app.prisma.soulmate.create({ data: { userId: testUserId, characterId: soulmateCharId } });
    // Cotas próprias do personagem com 9 chaves: 100.000 investidos -> refund de 50.000 (50%).
    await app.prisma.characterInvestment.create({
      data: { characterId: nineCharId, userId: testUserId, shares: 4, totalZinthos: 100_000 },
    });

    const session = await webSession.createUserSession(testUserId);
    userToken = session.token;
  });

  afterAll(async () => {
    try {
      await app.prisma.shopItem.update({ where: { id: 'egide_do_paraiso' }, data: { isActive: false } }).catch(() => {});
      await app.prisma.userInventory.deleteMany({ where: { userId: testUserId } });
      await app.prisma.shopAuditEvent.deleteMany({ where: { userId: testUserId } });
      await app.prisma.kakeraTransaction.deleteMany({ where: { userId: testUserId } });
      await app.prisma.characterInvestment.deleteMany({ where: { userId: testUserId } });
      await app.prisma.soulmate.deleteMany({ where: { userId: testUserId } });
      await app.prisma.haremEntry.deleteMany({ where: { userId: testUserId } });
      await app.prisma.character.deleteMany({
        where: { id: { in: [commonCharId, nineCharId, soulmateCharId, mythicCharId, outsiderCharId, eightCharId, ninePrivCharId] } },
      });
      await app.prisma.user.deleteMany({ where: { id: testUserId } });
      await app.prisma.group.deleteMany({ where: { id: testGroupId } });
    } finally {
      await app.close();
    }
  });

  it('seed: oculto (hidden), fora da loja mesmo com isActive, efeito ADD_KEY e expiração de 30 dias', async () => {
    const seed = DEFAULT_SHOP_ITEMS.find((i) => i.id === 'egide_do_paraiso');
    expect(seed).toMatchObject({
      category: 'CONSUMABLE',
      isActive: false,
      config: { effect: 'ADD_KEY', expiresInDays: 30, hidden: true },
    });

    const shopRes = await app.inject({ method: 'GET', url: `/api/web/shop?token=${encodeURIComponent(userToken)}` });
    expect(shopRes.statusCode).toBe(200);
    expect(shopRes.json().data.items.map((i: any) => i.id)).not.toContain('egide_do_paraiso');

    // Prova do `hidden` isolado: ligando isActive, continua fora da listagem e a compra é recusada.
    await app.prisma.shopItem.update({ where: { id: 'egide_do_paraiso' }, data: { isActive: true } });
    try {
      const shopRes2 = await app.inject({ method: 'GET', url: `/api/web/shop?token=${encodeURIComponent(userToken)}` });
      expect(shopRes2.json().data.items.map((i: any) => i.id)).not.toContain('egide_do_paraiso');
      const buyRes = await app.inject({
        method: 'POST',
        url: '/api/web/shop/buy',
        payload: { token: userToken, itemId: 'egide_do_paraiso', quantity: 1 },
      });
      expect(buyRes.statusCode).toBe(403);
      expect(buyRes.json().error.code).toBe('SHOP_ITEM_HIDDEN');
    } finally {
      await app.prisma.shopItem.update({ where: { id: 'egide_do_paraiso' }, data: { isActive: false } });
    }
  });

  it('grant externo concede estoque com expiresAt ~ +30 dias e o inventário web expõe expiração', async () => {
    const before = Date.now();
    const res = await grant(2);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.granted).toBe(2);

    const row = await inventoryRow();
    expect(row?.quantity).toBe(2);
    expect(row?.expiresAt).not.toBeNull();
    const expected = before + 30 * 24 * 60 * 60 * 1000;
    expect(Math.abs((row!.expiresAt!.getTime() - expected))).toBeLessThan(120_000);

    const invRes = await app.inject({ method: 'GET', url: `/api/web/user/inventory?token=${encodeURIComponent(userToken)}` });
    expect(invRes.statusCode).toBe(200);
    const entry = invRes.json().data.items.find((i: any) => i.itemId === 'egide_do_paraiso');
    expect(entry.expiresAt).not.toBeNull();
    expect(entry.isExpired).toBe(false);
    expect(entry.availableCount).toBe(2);
  });

  it('uso exige personagem do harém, +1 chave e consome 1 unidade', async () => {
    expect((await use()).statusCode).toBe(400);
    expect((await use()).json().error.code).toBe('CHARACTER_REQUIRED');

    const outsider = await use(outsiderCharId);
    expect(outsider.statusCode).toBe(404);

    const ok = await use(commonCharId);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({ effect: 'ADD_KEY', toKeys: 2, becameSoulmate: false });

    const entry = await app.prisma.haremEntry.findFirst({ where: { userId: testUserId, characterId: commonCharId } });
    expect(entry?.keys).toBe(2);
    expect((await inventoryRow())?.quantity).toBe(1);
  });

  it('recusa mítico e soulmate sem consumir o item', async () => {
    expect((await use(mythicCharId)).statusCode).toBe(409);
    expect((await use(mythicCharId)).json().error.code).toBe('MYTHIC_NOT_ALLOWED');
    expect((await use(soulmateCharId)).statusCode).toBe(409);
    expect((await use(soulmateCharId)).json().error.code).toBe('ALREADY_SOULMATE');
    expect((await inventoryRow())?.quantity).toBe(1);
  });

  it('9 -> 10 chaves vira soulmate, reembolsa 50% das cotas próprias e notifica na web', async () => {
    const spy = spySoulmateNotify();
    let ok: any;
    try {
      ok = await use(nineCharId);
    } finally {
      spy.restore();
    }
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({
      toKeys: 10,
      becameSoulmate: true,
      refundedShares: 4,
      refundedZinthos: 50_000,
      character: { id: nineCharId, name: 'Test Égide Nove Chaves', series: 'Test Series', rarity: 'RARE' },
    });
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]).toMatchObject({
      userName: 'Jogador Teste Égide',
      character: { id: nineCharId, name: 'Test Égide Nove Chaves', series: 'Test Series', rarity: 'RARE' },
    });

    expect(await app.prisma.soulmate.findUnique({ where: { userId_characterId: { userId: testUserId, characterId: nineCharId } } })).not.toBeNull();
    expect(
      await app.prisma.characterInvestment.findUnique({ where: { characterId_userId: { characterId: nineCharId, userId: testUserId } } })
    ).toBeNull();
    expect((await app.prisma.user.findUnique({ where: { id: testUserId } }))?.kakera).toBe(150_000);
    expect((await inventoryRow())?.quantity).toBe(0);
  });

  it('8 -> 9 chaves não notifica soulmate', async () => {
    expect((await grant(1)).statusCode).toBe(200);
    const spy = spySoulmateNotify();
    let res: any;
    try {
      res = await use(eightCharId);
    } finally {
      spy.restore();
    }
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ toKeys: 9, becameSoulmate: false });
    expect(spy.calls).toHaveLength(0);
  });

  it('9 -> 10 chaves via rota privada (!mu-usar) notifica soulmate', async () => {
    expect((await grant(1)).statusCode).toBe(200);
    const spy = spySoulmateNotify();
    let res: any;
    try {
      res = await app.inject({
        method: 'POST',
        url: `/user/${testUserId}/inventory/use`,
        headers: authHeaders(),
        payload: { itemId: 'egide_do_paraiso', characterId: ninePrivCharId },
      });
    } finally {
      spy.restore();
    }
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      toKeys: 10,
      becameSoulmate: true,
      character: { id: ninePrivCharId, name: 'Test Égide Nove Privada', series: 'Test Series', rarity: 'RARE' },
    });
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]).toMatchObject({
      userName: 'Jogador Teste Égide',
      character: { id: ninePrivCharId, name: 'Test Égide Nove Privada', series: 'Test Series', rarity: 'RARE' },
    });
    expect(await app.prisma.soulmate.findUnique({ where: { userId_characterId: { userId: testUserId, characterId: ninePrivCharId } } })).not.toBeNull();
  });

  it('estoque expirado é recusado (ITEM_EXPIRED), zera o estoque e não concede chave', async () => {
    expect((await grant(1)).statusCode).toBe(200);
    await app.prisma.userInventory.update({
      where: { userId_itemId: { userId: testUserId, itemId: 'egide_do_paraiso' } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await use(commonCharId);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ITEM_EXPIRED');

    const entry = await app.prisma.haremEntry.findFirst({ where: { userId: testUserId, characterId: commonCharId } });
    expect(entry?.keys).toBe(2);
    expect((await inventoryRow())?.quantity).toBe(0);
  });

  it('novo grant externo substitui saldo expirado em vez de ressuscitar unidades vencidas', async () => {
    expect((await grant(3)).statusCode).toBe(200);
    await app.prisma.userInventory.update({
      where: { userId_itemId: { userId: testUserId, itemId: 'egide_do_paraiso' } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await grant(2);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.newQuantity).toBe(2);

    const row = await inventoryRow();
    expect(row?.quantity).toBe(2);
    expect(row?.expiresAt && row.expiresAt.getTime() > Date.now()).toBe(true);
  });
});
