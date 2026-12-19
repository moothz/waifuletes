import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { Rarity } from '@prisma/client';
import { buildServer } from '../src/server.js';
import { WebSessionService } from '../src/services/WebSessionService.js';
import { CooldownService } from '../src/services/CooldownService.js';
import { resolveNextRarity } from '../src/services/MudaeRankSyncService.js';
import { DEFAULT_SHOP_ITEMS } from '../src/utils/shopCatalogSeed.js';
import { config } from '../src/config.js';

const getApiKey = () => config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');

describe('Loja (Shopping -> Lojinha), Estéticos, Consumíveis & API Externa', () => {
  let app: FastifyInstance;
  let webSession: WebSessionService;
  let cooldownService: CooldownService;

  const suffix = Date.now().toString(36);
  const testUserId = `test_shop_user_${suffix}`;
  const testGroupId = `test_shop_group_${suffix}`;
  const commonCharId = `test_shop_char_common_${suffix}`;
  const soulmateCharId = `test_shop_char_soulmate_${suffix}`;
  const mythicCharId = `test_shop_char_mythic_${suffix}`;

  let userToken = '';
  let userPublicId = '';
  let adminToken = '';

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();

    webSession = new WebSessionService(app.redis, app.prisma);
    cooldownService = new CooldownService(app.redis);

    // Garante usuário de teste com saldo alto
    const user = await app.prisma.user.create({
      data: {
        id: testUserId,
        name: 'Jogador Teste Loja',
        kakera: 5_000_000,
      },
    });
    userPublicId = user.publicId;

    await app.prisma.group.create({
      data: { id: testGroupId, name: 'Grupo Teste Loja' },
    });

    // Personagens de teste: 1 Comum (rank #1 para validar reset anti-exploit), 1 Soulmate (10 chaves), 1 Mítico
    await app.prisma.character.createMany({
      data: [
        {
          id: commonCharId,
          name: 'Test Common Waifu',
          series: 'Test Series',
          baseRarity: Rarity.COMMON,
          rarityRank: 1,
          imageUrls: ['/media/characters/default.jpg'],
        },
        {
          id: soulmateCharId,
          name: 'Test Soulmate Waifu',
          series: 'Test Series',
          baseRarity: Rarity.RARE,
          imageUrls: ['/media/characters/default.jpg'],
        },
        {
          id: mythicCharId,
          name: 'Test Mythic Waifu',
          series: 'Test Series',
          baseRarity: Rarity.RARE,
          isMythic: true,
          creatorUserId: testUserId,
          imageUrls: ['/media/characters/default.jpg'],
        },
      ],
    });

    await app.prisma.haremEntry.createMany({
      data: [
        { userId: testUserId, characterId: commonCharId, claimedInGroup: testGroupId, keys: 1 },
        { userId: testUserId, characterId: soulmateCharId, claimedInGroup: testGroupId, keys: 10 },
        { userId: testUserId, characterId: mythicCharId, claimedInGroup: testGroupId, keys: 1 },
      ],
    });

    const session = await webSession.createUserSession(testUserId);
    userToken = session.token;

    // Cria token admin de teste direto no Redis (mesmo formato do WebSessionService)
    const adminSess = await webSession.createAdminSession();
    adminToken = adminSess.token;
  });

  afterAll(async () => {
    try {
      await app.prisma.shopItem.update({
        where: { id: 'dice_pack' },
        data: { cooldownSeconds: null },
      }).catch(() => {});

      await app.prisma.haremEntry.deleteMany({ where: { userId: testUserId } });
      await app.prisma.character.deleteMany({
        where: { id: { in: [commonCharId, soulmateCharId, mythicCharId] } },
      });
      await app.prisma.user.deleteMany({ where: { id: testUserId } });
      await app.prisma.group.deleteMany({ where: { id: testGroupId } });

      await cooldownService.resetCooldown(testUserId, 'all').catch(() => {});
    } finally {
      await app.close();
    }
  });

  it('seed padrão possui 28 backgrounds (20 + 8 doação), 237 bordas (225 + 12 doação) e 6 consumíveis', async () => {
    expect(DEFAULT_SHOP_ITEMS.filter((i) => i.category === 'BACKGROUND')).toHaveLength(28);
    expect(DEFAULT_SHOP_ITEMS.filter((i) => i.category === 'BORDER')).toHaveLength(237);
    expect(DEFAULT_SHOP_ITEMS.filter((i) => i.category === 'CONSUMABLE')).toHaveLength(6);

    const res = await app.inject({
      method: 'GET',
      url: `/api/web/shop?token=${encodeURIComponent(userToken)}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.items.length).toBeGreaterThanOrEqual(251);
    expect(body.data.userKakera).toBe(5_000_000);
  });

  it('compra concorrente respeita limite semanal (Areias do Tempo = 2) e maxOwned (Background = 1)', async () => {
    // 5 requisições simultâneas de Areias do Tempo (limite semanal = 2, 500k cada)
    const sandsCalls = Array.from({ length: 5 }, () =>
      app.inject({
        method: 'POST',
        url: '/api/web/shop/buy',
        payload: { token: userToken, itemId: 'sands_of_time', quantity: 1 },
      })
    );
    const sandsResults = await Promise.all(sandsCalls);
    const sandsOk = sandsResults.filter((r) => r.statusCode === 200);
    const sandsBlocked = sandsResults.filter((r) => r.statusCode === 409);
    expect(sandsOk).toHaveLength(2);
    expect(sandsBlocked).toHaveLength(3);

    // 4 requisições simultâneas do mesmo Background (maxOwned = 1, 100k)
    const bgCalls = Array.from({ length: 4 }, () =>
      app.inject({
        method: 'POST',
        url: '/api/web/shop/buy',
        payload: { token: userToken, itemId: 'bg_solid_sakura', quantity: 1 },
      })
    );
    const bgResults = await Promise.all(bgCalls);
    expect(bgResults.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(bgResults.filter((r) => r.statusCode === 409)).toHaveLength(3);

    const userAfter = await app.prisma.user.findUnique({ where: { id: testUserId } });
    // 5.000.000 - (2 * 500.000) - 100.000 = 3.900.000
    expect(userAfter?.kakera).toBe(3_900_000);
  });

  it('Areias do Tempo recusa uso sem cooldown ativo e limpa apenas timers de claim quando ativo', async () => {
    await cooldownService.resetCooldown(testUserId, 'all');

    // Sem cooldown ativo -> 409 e não consome
    const failRes = await app.inject({
      method: 'POST',
      url: '/api/web/user/inventory/use',
      payload: { token: userToken, itemId: 'sands_of_time' },
    });
    expect(failRes.statusCode).toBe(409);
    expect(failRes.json().error.code).toBe('NO_ACTIVE_COOLDOWNS');

    // Ativa cooldown de claim e incrementa contador diário de casamento
    await cooldownService.setClaimCooldown(testUserId, Rarity.LEGENDARY, 3600);
    await cooldownService.incrementDailyMarry(testUserId, Rarity.LEGENDARY, 1);

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/web/user/inventory/use',
      payload: { token: userToken, itemId: 'sands_of_time' },
    });
    expect(okRes.statusCode).toBe(200);

    // Timer de claim zerado, MAS limite diário preservado (anti-exploit!)
    const claimCd = await cooldownService.getClaimCooldown(testUserId, Rarity.LEGENDARY);
    const dailyCount = await cooldownService.getDailyMarryCount(testUserId, Rarity.LEGENDARY);
    expect(claimCd.active).toBe(false);
    expect(dailyCount).toBeGreaterThanOrEqual(1);
  });

  it('Jogo de Dados adiciona +9 rolls e respeita cooldown configurado pelo Admin', async () => {
    // Admin configura cooldown de 60s no dice_pack
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/admin/shop/items/dice_pack',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { cooldownSeconds: 60 },
    });
    expect(patchRes.statusCode).toBe(200);

    const buy1 = await app.inject({
      method: 'POST',
      url: '/api/web/shop/buy',
      payload: { token: userToken, itemId: 'dice_pack', quantity: 1 },
    });
    expect(buy1.statusCode).toBe(200);

    // Segunda compra imediata deve bater no cooldown
    const buy2 = await app.inject({
      method: 'POST',
      url: '/api/web/shop/buy',
      payload: { token: userToken, itemId: 'dice_pack', quantity: 1 },
    });
    expect(buy2.statusCode).toBe(429);
    expect(buy2.json().error.code).toBe('SHOP_COOLDOWN_ACTIVE');

    // Remove cooldown para o restante
    await app.inject({
      method: 'PATCH',
      url: '/api/admin/shop/items/dice_pack',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { cooldownSeconds: null },
    });

    const useRes = await app.inject({
      method: 'POST',
      url: '/api/web/user/inventory/use',
      payload: { token: userToken, itemId: 'dice_pack' },
    });
    expect(useRes.statusCode).toBe(200);
    expect(useRes.json().data.addedRolls).toBe(9);
  });

  it('Medalha de Bronze promove COMMON -> UNCOMMON, zera rarityRank e trava downgrade no MudaeSync', async () => {
    const buyRes = await app.inject({
      method: 'POST',
      url: '/api/web/shop/buy',
      payload: { token: userToken, itemId: 'medal_bronze', quantity: 1 },
    });
    expect(buyRes.statusCode).toBe(200);

    // Rejeita usar em Mítico
    const mythicErr = await app.inject({
      method: 'POST',
      url: '/api/web/user/inventory/use',
      payload: { token: userToken, itemId: 'medal_bronze', characterId: mythicCharId },
    });
    expect(mythicErr.statusCode).toBe(409);

    // Promove personagem Comum
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/web/user/inventory/use',
      payload: { token: userToken, itemId: 'medal_bronze', characterId: commonCharId },
    });
    expect(okRes.statusCode).toBe(200);

    const updatedChar = await app.prisma.character.findUnique({ where: { id: commonCharId } });
    expect(updatedChar?.baseRarity).toBe(Rarity.UNCOMMON);
    expect(updatedChar?.promotedRarityFloor).toBe(Rarity.UNCOMMON);
    expect(updatedChar?.rarityRank).toBeNull();

    // Mesmo com allowDowngrade=true e rank Mudae 99999 (faixa COMMON), não pode rebaixar abaixo do floor
    expect(resolveNextRarity(Rarity.UNCOMMON, 99999, true, updatedChar?.promotedRarityFloor)).toBeNull();
  });

  it('Background e Bordas: equipar em normal e Soulmate, bloquear Mítico e respeitar cópias 1:1', async () => {
    const eqBg = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/equip-background',
      payload: { token: userToken, itemId: 'bg_solid_sakura' },
    });
    expect(eqBg.statusCode).toBe(200);

    // Compra 1 unidade de borda
    const borderId = 'border_gold_double_animated_gradient_pulse';
    const buyBorder = await app.inject({
      method: 'POST',
      url: '/api/web/shop/buy',
      payload: { token: userToken, itemId: borderId, quantity: 1 },
    });
    expect(buyBorder.statusCode).toBe(200);
    expect(buyBorder.json().data.totalCost).toBe(125_000);

    // Bloqueia em Mítico
    const errMythic = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/equip-border',
      payload: { token: userToken, characterId: mythicCharId, itemId: borderId },
    });
    expect(errMythic.statusCode).toBe(409);
    expect(errMythic.json().error.code).toBe('MYTHIC_BORDER_NOT_ALLOWED');

    // Equipa em Soulmate (permitido!)
    const okSoulmate = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/equip-border',
      payload: { token: userToken, characterId: soulmateCharId, itemId: borderId },
    });
    expect(okSoulmate.statusCode).toBe(200);

    // Tentar equipar a MESMA cópia única em outro personagem deve falhar (1:1)
    const errBusy = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/equip-border',
      payload: { token: userToken, characterId: commonCharId, itemId: borderId },
    });
    expect(errBusy.statusCode).toBe(409);
    expect(errBusy.json().error.code).toBe('BORDER_ALL_COPIES_EQUIPPED');

    // Perfil público devolve fundo e borda equipados sem vazar PII
    const pubRes = await app.inject({
      method: 'GET',
      url: `/api/web/user/${userPublicId}`,
    });
    expect(pubRes.statusCode).toBe(200);
    const pubData = pubRes.json().data;
    expect(pubData.equippedBackgroundId).toBe('bg_solid_sakura');
    const smEntry = pubData.harem.find((e: any) => e.character.id === soulmateCharId);
    expect(smEntry?.equippedBorderId).toBe(borderId);
  });

  it('Toggle de enfeite: oculta/restaura bolinhas da borda equipada e valida sem borda', async () => {
    // Soulmate já tem borda equipada no teste anterior.
    const hide = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/border-ornament',
      payload: { token: userToken, characterId: soulmateCharId, hide: true },
    });
    expect(hide.statusCode).toBe(200);
    expect(hide.json().data.borderOrnamentOff).toBe(true);
    const entry = await app.prisma.haremEntry.findFirst({
      where: { userId: testUserId, characterId: soulmateCharId },
    });
    expect(entry?.borderOrnamentOff).toBe(true);

    const pubRes = await app.inject({ method: 'GET', url: `/api/web/user/${userPublicId}` });
    const smEntry = pubRes.json().data.harem.find((e: any) => e.character.id === soulmateCharId);
    expect(smEntry?.borderOrnamentOff).toBe(true);

    const show = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/border-ornament',
      payload: { token: userToken, characterId: soulmateCharId, hide: false },
    });
    expect(show.statusCode).toBe(200);
    expect(show.json().data.borderOrnamentOff).toBe(false);

    // Sem borda equipada -> 409
    const noBorder = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/border-ornament',
      payload: { token: userToken, characterId: commonCharId, hide: true },
    });
    expect(noBorder.statusCode).toBe(409);
    expect(noBorder.json().error.code).toBe('NO_BORDER_EQUIPPED');

    // Personagem fora do harém -> 404
    const unknown = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/border-ornament',
      payload: { token: userToken, characterId: `test_shop_missing_${suffix}`, hide: true },
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('API externa concede itens e Auditoria Admin lista BUY, USE e GRANT', async () => {
    const grantRes = await app.inject({
      method: 'POST',
      url: `/api/private/users/${testUserId}/items/grant`,
      headers: { Authorization: `Bearer ${getApiKey()}` },
      payload: { itemId: 'dice_pack', amount: 2, source: 'ravena_fishing', metadata: { fish: 'Dourado' } },
    });
    expect(grantRes.statusCode).toBe(200);
    expect(grantRes.json().data.granted).toBe(2);

    const catalogRes = await app.inject({
      method: 'GET',
      url: '/api/private/shop/items?category=CONSUMABLE',
      headers: { Authorization: `Bearer ${getApiKey()}` },
    });
    expect(catalogRes.statusCode).toBe(200);
    expect(catalogRes.json().data.items.length).toBeGreaterThanOrEqual(6);

    const auditRes = await app.inject({
      method: 'GET',
      url: `/api/admin/users/${testUserId}/audit?type=SHOP&days=7`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(auditRes.statusCode).toBe(200);
    const auditData = auditRes.json().data;
    expect(auditData.summary.shopEventsCount).toBeGreaterThanOrEqual(6);
    const labels = auditData.items.map((it: any) => it.badge?.label);
    expect(labels).toContain('Compra na Loja');
    expect(labels).toContain('Uso de Item');
    expect(labels).toContain('Item Recebido');
  });

  it('Rotas privadas do bot listam consumíveis, compram, consultam inventário e usam item', async () => {
    const authHeaders = { Authorization: `Bearer ${getApiKey()}` };

    // 1. Listar apenas consumíveis da loja com estado do usuário
    const shopRes = await app.inject({
      method: 'GET',
      url: `/user/${testUserId}/shop?category=CONSUMABLE`,
      headers: authHeaders,
    });
    expect(shopRes.statusCode).toBe(200);
    const shopData = shopRes.json().data;
    expect(shopData.items.length).toBeGreaterThanOrEqual(6);
    expect(shopData.items.every((i: any) => i.category === 'CONSUMABLE')).toBe(true);
    expect(typeof shopData.userKakera).toBe('number');

    // 2. Comprar 1 Jogo de Dados via rota privada
    const buyRes = await app.inject({
      method: 'POST',
      url: `/user/${testUserId}/shop/buy`,
      headers: authHeaders,
      payload: { itemId: 'dice_pack', quantity: 1 },
    });
    expect(buyRes.statusCode).toBe(200);
    expect(buyRes.json().data.item.id).toBe('dice_pack');

    // 3. Consultar inventário filtrado por consumíveis
    const invRes = await app.inject({
      method: 'GET',
      url: `/user/${testUserId}/inventory?category=CONSUMABLE`,
      headers: authHeaders,
    });
    expect(invRes.statusCode).toBe(200);
    const invItems = invRes.json().data.items;
    expect(invItems.every((i: any) => i.item.category === 'CONSUMABLE')).toBe(true);
    expect(invItems.some((i: any) => i.itemId === 'dice_pack' && i.quantity >= 1)).toBe(true);

    // 4. Usar 1 Jogo de Dados via rota privada
    const useRes = await app.inject({
      method: 'POST',
      url: `/user/${testUserId}/inventory/use`,
      headers: authHeaders,
      payload: { itemId: 'dice_pack' },
    });
    expect(useRes.statusCode).toBe(200);
    expect(useRes.json().data.addedRolls).toBe(9);
  });

  it('Background exclusivo por coleção: equipa, bloqueia não possuído, expõe no privado/público e remove', async () => {
    const col = await app.prisma.userCollection.create({
      data: { userId: testUserId, name: 'Coleção Fundo Teste' },
    });

    try {
      // Tentar equipar background não possuído deve falhar com 403
      const errNotOwned = await app.inject({
        method: 'POST',
        url: `/api/web/user/collections/${col.id}/background`,
        payload: { token: userToken, itemId: 'bg_anim_nebula' },
      });
      expect(errNotOwned.statusCode).toBe(403);
      expect(errNotOwned.json().error.code).toBe('ITEM_NOT_OWNED');

      // Equipar background possuído (bg_solid_sakura já comprado nos testes anteriores)
      const okEquip = await app.inject({
        method: 'POST',
        url: `/api/web/user/collections/${col.id}/background`,
        payload: { token: userToken, itemId: 'bg_solid_sakura' },
      });
      expect(okEquip.statusCode).toBe(200);
      expect(okEquip.json().data.equippedBackgroundId).toBe('bg_solid_sakura');

      // Perfil público e sessão do dono devem devolver equippedBackground na coleção
      const [pubRes, ownerRes] = await Promise.all([
        app.inject({ method: 'GET', url: `/api/web/user/${userPublicId}` }),
        app.inject({ method: 'GET', url: `/api/web/user/${userPublicId}?token=${userToken}` }),
      ]);
      expect(pubRes.statusCode).toBe(200);
      expect(ownerRes.statusCode).toBe(200);

      const pubCol = pubRes.json().data.collections.find((c: any) => c.id === col.id);
      const ownerCol = ownerRes.json().data.collections.find((c: any) => c.id === col.id);
      expect(pubCol?.equippedBackgroundId).toBe('bg_solid_sakura');
      expect(pubCol?.equippedBackground?.config?.cssClass).toBe('harem-bg-solid-sakura');
      expect(ownerCol?.equippedBackgroundId).toBe('bg_solid_sakura');

      // Remover background da coleção
      const okRemove = await app.inject({
        method: 'POST',
        url: `/api/web/user/collections/${col.id}/background`,
        payload: { token: userToken, itemId: null },
      });
      expect(okRemove.statusCode).toBe(200);
      expect(okRemove.json().data.equippedBackgroundId).toBeNull();
    } finally {
      await app.prisma.userCollection.delete({ where: { id: col.id } }).catch(() => {});
    }
  });

  it('Limite de inventário bloqueia compra, converte excedente de drop externo em 50% Zinthos e aparece no Admin Loja/Negociações', async () => {
    const authHeaders = { Authorization: `Bearer ${getApiKey()}` };

    // Verifica limites padrão no seed
    const [diceItem, sandsItem] = await Promise.all([
      app.prisma.shopItem.findUnique({ where: { id: 'dice_pack' } }),
      app.prisma.shopItem.findUnique({ where: { id: 'sands_of_time' } }),
    ]);
    expect(diceItem?.maxOwned).toBe(50);
    expect(sandsItem?.maxOwned).toBe(10);

    // Preenche o inventário de dice_pack até o teto (50) — ainda tem cota semanal livre
    await app.prisma.userInventory.upsert({
      where: { userId_itemId: { userId: testUserId, itemId: 'dice_pack' } },
      create: { userId: testUserId, itemId: 'dice_pack', quantity: 50 },
      update: { quantity: 50 },
    });

    // Tentativa de compra deve ser bloqueada por SHOP_MAX_OWNED_REACHED
    const blockedBuy = await app.inject({
      method: 'POST',
      url: `/user/${testUserId}/shop/buy`,
      headers: authHeaders,
      payload: { itemId: 'dice_pack', quantity: 1 },
    });
    expect(blockedBuy.statusCode).toBe(409);
    expect(blockedBuy.json().error.code).toBe('SHOP_MAX_OWNED_REACHED');

    // Preenche o inventário de sands_of_time até o teto (10)
    await app.prisma.userInventory.upsert({
      where: { userId_itemId: { userId: testUserId, itemId: 'sands_of_time' } },
      create: { userId: testUserId, itemId: 'sands_of_time', quantity: 10 },
      update: { quantity: 10 },
    });

    // Drop externo com convertOverflowToZinthos=true converte em 50% do preço oficial (250.000 Zinthos)
    const beforeUser = await app.prisma.user.findUnique({ where: { id: testUserId }, select: { kakera: true } });
    const overflowGrant = await app.inject({
      method: 'POST',
      url: `/api/private/users/${testUserId}/items/grant`,
      headers: authHeaders,
      payload: {
        itemId: 'sands_of_time',
        amount: 1,
        source: 'slots_jackpot',
        convertOverflowToZinthos: true,
      },
    });
    expect(overflowGrant.statusCode).toBe(200);
    const grantData = overflowGrant.json().data;
    expect(grantData.granted).toBe(0);
    expect(grantData.overflow).toBe(1);
    expect(grantData.convertedZinthos).toBe(250_000);

    const afterUser = await app.prisma.user.findUnique({ where: { id: testUserId }, select: { kakera: true } });
    expect((afterUser?.kakera ?? 0) - (beforeUser?.kakera ?? 0)).toBe(250_000);

    // Admin Loja retorna totalPurchased
    const adminShopRes = await app.inject({
      method: 'GET',
      url: '/api/admin/shop/items?category=CONSUMABLE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminShopRes.statusCode).toBe(200);
    const adminDice = adminShopRes.json().data.items.find((i: any) => i.id === 'dice_pack');
    expect(adminDice?.totalPurchased).toBeGreaterThanOrEqual(1);

    // Admin Negociações inclui compras da Lojinha com type === 'SHOP'
    const adminTradesRes = await app.inject({
      method: 'GET',
      url: '/api/admin/market/trades?type=SHOP',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminTradesRes.statusCode).toBe(200);
    const trades = adminTradesRes.json().data.trades;
    expect(trades.length).toBeGreaterThanOrEqual(1);
    expect(trades.every((t: any) => t.type === 'SHOP')).toBe(true);
  });
});
