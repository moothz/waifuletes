import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { ShopItemCategory } from '@prisma/client';
import { buildServer } from '../src/server.js';
import { WebSessionService } from '../src/services/WebSessionService.js';
import { MarketService } from '../src/services/MarketService.js';
import {
  DEFAULT_SHOP_ITEMS,
  isDonationOnlyConfig,
  DONOR_BORDER_PALETTES,
  SHOP_DONOR_REFERENCE_PRICES,
} from '../src/utils/shopCatalogSeed.js';
import { config } from '../src/config.js';

const getApiKey = () => config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');

/**
 * #179 — Itens exclusivos de doação (Recompensa Doação):
 * 8 backgrounds texturados + 12 bordas com lados personalizados, em 3 níveis.
 * Regras: aparecem na Lojinha com botão desabilitado "Recompensa Doação",
 * não são compráveis, não são moeda de troca nos classificados e só são
 * concedidos por admin ou via endpoint externo (Ravena-AI).
 */
describe('🎁 Itens de doação: backgrounds texturados e bordas por lado (#179)', () => {
  let app: FastifyInstance;
  let market: MarketService;
  let webSession: WebSessionService;

  const suffix = Date.now().toString(36);
  const donorUserId = `test_don_user_${suffix}`;
  const sellerId = `test_don_seller_${suffix}`;
  const characterId = `test_don_char_${suffix}`;
  const sellerCharId = `test_don_char_seller_${suffix}`;
  const groupId = `test_don_group_${suffix}`;

  const apiKey = getApiKey();
  const authHeaders = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  let userToken = '';
  let adminToken = '';
  let sellerToken = '';

  const donationBgs = DEFAULT_SHOP_ITEMS.filter(
    (i) => i.category === ShopItemCategory.BACKGROUND && isDonationOnlyConfig(i.config)
  );
  const donationBorders = DEFAULT_SHOP_ITEMS.filter(
    (i) => i.category === ShopItemCategory.BORDER && isDonationOnlyConfig(i.config)
  );
  const firstDonationBg = donationBgs[0];
  const firstDonationBorder = donationBorders[0];

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
    market = new MarketService(app.prisma);
    webSession = new WebSessionService(app.redis, app.prisma);

    await app.prisma.user.create({
      data: { id: donorUserId, name: 'Jogador Doador Teste', kakera: 5_000_000 },
    });
    await app.prisma.user.create({
      data: { id: sellerId, name: 'Vendedor Teste Doação', kakera: 10_000 },
    });
    await app.prisma.group.create({
      data: { id: groupId, name: 'Grupo Teste Doação' },
    });
    await app.prisma.character.create({
      data: {
        id: characterId,
        name: 'Personagem Teste Doação',
        series: 'Testes',
        baseRarity: 'COMMON',
        imageUrls: ['/media/characters/default.jpg'],
      } as any,
    });
    await app.prisma.character.create({
      data: {
        id: sellerCharId,
        name: 'Personagem Teste Vendedor Doação',
        series: 'Testes',
        baseRarity: 'COMMON',
        imageUrls: ['/media/characters/default.jpg'],
      } as any,
    });
    await app.prisma.haremEntry.create({
      data: { userId: donorUserId, characterId, claimedInGroup: groupId, keys: 1 },
    });
    // O vendedor anuncia o PRÓPRIO personagem (haremEntry é único por personagem)
    await app.prisma.haremEntry.create({
      data: { userId: sellerId, characterId: sellerCharId, claimedInGroup: groupId, keys: 1 },
    });

    const session = await webSession.createUserSession(donorUserId);
    userToken = session.token;
    const adminSess = await webSession.createAdminSession();
    adminToken = adminSess.token;
    const sellerSess = await webSession.createUserSession(sellerId, null);
    sellerToken = sellerSess.token;
  });

  afterAll(async () => {
    try {
      await app.prisma.marketOffer.deleteMany({
        where: { OR: [{ sellerId }, { buyerId: donorUserId }] },
      });
      await app.prisma.marketListing.deleteMany({
        where: { OR: [{ userId: sellerId }, { userId: donorUserId }] },
      });
      await app.prisma.userInventory.deleteMany({
        where: { userId: { in: [donorUserId, sellerId] } },
      });
      await app.prisma.shopAuditEvent.deleteMany({
        where: { userId: { in: [donorUserId, sellerId] } },
      }).catch(() => {});
      await app.prisma.haremEntry.deleteMany({ where: { userId: { in: [donorUserId, sellerId] } } });
      await app.prisma.character.deleteMany({ where: { id: { in: [characterId, sellerCharId] } } });
      await app.prisma.user.deleteMany({ where: { id: { in: [donorUserId, sellerId] } } });
      await app.prisma.group.deleteMany({ where: { id: groupId } });
    } finally {
      await app.close();
    }
  });

  // ==================== FORMA DO CATÁLOGO ====================

  it('catálogo traz 8 backgrounds de doação, todos texturados, em 3 níveis', () => {
    expect(donationBgs).toHaveLength(8);
    for (const bg of donationBgs) {
      const cfg = bg.config as any;
      expect(cfg.bgType).toBe('textured');
      expect(cfg.cssClass).toMatch(/^harem-bg-don-/);
      expect([1, 2, 3]).toContain(cfg.tier);
      expect(cfg.previewLight).toBeTruthy();
      expect(cfg.previewDark).toBeTruthy();
      expect(bg.maxOwned).toBe(1);
      expect(bg.isActive).toBe(true);
    }
    const tiers = new Set(donationBgs.map((bg) => (bg.config as any).tier));
    expect(tiers).toEqual(new Set([1, 2, 3]));
  });

  it('catálogo traz 12 bordas de doação, com lados personalizados e enfeites, em 3 níveis', () => {
    expect(donationBorders).toHaveLength(12);
    const validSides = new Set(['solid', 'dashed', 'dotted', 'double', 'groove']);
    const validOrnaments = new Set(['studs', 'gems', 'sparkles', 'coins', 'filigree']);
    for (const bd of donationBorders) {
      const cfg = bd.config as any;
      expect(cfg.perSide).toBe(true);
      expect(cfg.sides).toBeTruthy();
      for (const side of ['top', 'right', 'bottom', 'left']) {
        expect(validSides.has(cfg.sides[side])).toBe(true);
      }
      expect(validOrnaments.has(cfg.ornament)).toBe(true);
      expect([1, 2, 3]).toContain(cfg.tier);
      expect(DONOR_BORDER_PALETTES[cfg.palette as keyof typeof DONOR_BORDER_PALETTES]).toBeTruthy();
      expect(cfg.borderColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(bd.maxOwned).toBeNull();
      expect(bd.isActive).toBe(true);
    }
    const tiers = new Set(donationBorders.map((bd) => (bd.config as any).tier));
    expect(tiers).toEqual(new Set([1, 2, 3]));
    // Pelo menos uma borda de doação tem os quatro lados com estilos diferentes
    const hasMixed = donationBorders.some((bd) => {
      const s = (bd.config as any).sides;
      return new Set(Object.values(s)).size > 1;
    });
    expect(hasMixed).toBe(true);
  });

  it('preços de referência dos itens de doação seguem a escala por nível', () => {
    expect(SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER1).toBe(1_000_000);
    expect(SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER3).toBe(1_000_000);
    for (const bg of donationBgs) {
      const tier = (bg.config as any).tier;
      expect(bg.price).toBe(
        tier === 1
          ? SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER1
          : tier === 2
            ? SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER2
            : SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER3
      );
    }
    for (const bd of donationBorders) {
      const tier = (bd.config as any).tier;
      expect(bd.price).toBe(
        tier === 1
          ? SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER1
          : tier === 2
            ? SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER2
            : SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER3
      );
    }
  });

  // ==================== LOJINHA ====================

  it('itens de doação aparecem na Lojinha (listagem web)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/web/shop?token=${encodeURIComponent(userToken)}`,
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items;
    for (const bg of donationBgs) {
      const found = items.find((it: any) => it.id === bg.id);
      expect(found, `background ${bg.id} ausente da loja`).toBeTruthy();
      expect(found.config.donationOnly).toBe(true);
    }
    for (const bd of donationBorders) {
      const found = items.find((it: any) => it.id === bd.id);
      expect(found, `borda ${bd.id} ausente da loja`).toBeTruthy();
      expect(found.config.donationOnly).toBe(true);
    }
  });

  it('compra de item de doação é bloqueada (DONATION_ONLY_ITEM) e não debita Zinthos', async () => {
    const before = await app.prisma.user.findUnique({ where: { id: donorUserId } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/web/shop/buy',
      payload: { token: userToken, itemId: firstDonationBg.id, quantity: 1 },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('DONATION_ONLY_ITEM');
    const after = await app.prisma.user.findUnique({ where: { id: donorUserId } });
    expect(after?.kakera).toBe(before?.kakera);
  });

  // ==================== CONCESSÃO (ADMIN + ENDPOINT EXTERNO) ====================

  it('endpoint externo (Ravena-AI) concede item de doação e o item pode ser equipado', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/user/${donorUserId}/items/grant`,
      headers: authHeaders,
      payload: {
        itemId: firstDonationBorder.id,
        amount: 1,
        source: 'ravena_donation',
        metadata: { donationId: `don_${suffix}`, channel: 'pix' },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
    expect(res.json().data.granted).toBe(1);

    const inv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: donorUserId, itemId: firstDonationBorder.id } },
    });
    expect(inv?.quantity).toBe(1);

    // Equipa a borda de doação no personagem do harém
    const equipRes = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/equip-border',
      payload: { token: userToken, characterId, itemId: firstDonationBorder.id },
    });
    expect(equipRes.statusCode).toBe(200);

    // Concede e equipa o fundo de doação
    const bgRes = await app.inject({
      method: 'POST',
      url: `/api/private/users/${donorUserId}/items/grant`,
      headers: authHeaders,
      payload: { itemId: firstDonationBg.id, amount: 1, source: 'ravena_donation' },
    });
    expect(bgRes.statusCode).toBe(200);
    const equipBgRes = await app.inject({
      method: 'POST',
      url: '/api/web/user/shop/equip-background',
      payload: { token: userToken, itemId: firstDonationBg.id },
    });
    expect(equipBgRes.statusCode).toBe(200);
  });

  it('rota admin concede item de doação para outro jogador', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/admin/users/${sellerId}/shop/grant`,
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { itemId: firstDonationBorder.id, amount: 1, reason: 'Doação PIX R$ 50' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
    const inv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: sellerId, itemId: firstDonationBorder.id } },
    });
    expect(inv?.quantity).toBe(1);
  });

  // ==================== CLASSIFICADOS ====================

  it('oferta com item de doação é rejeitada (DONATION_ITEM_NOT_OFFERABLE)', async () => {
    await app.prisma.marketListing.updateMany({
      where: { characterId: sellerCharId, status: 'ACTIVE' },
      data: { status: 'CANCELLED' },
    });
    const listing = await market.createListing(sellerId, sellerCharId, 'Troco por waifus ou zinthos');

    await expect(
      market.createOffer(donorUserId, listing.id, {
        offeredItems: {
          isFree: false,
          zinthos: 0,
          shopItems: [{ itemId: firstDonationBorder.id, name: firstDonationBorder.name, amount: 1 }],
        },
      })
    ).rejects.toMatchObject({ code: 'DONATION_ITEM_NOT_OFFERABLE' });
  });

  it('inventário do modal de oferta oculta itens de doação', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/web/user/token-session/market/my-inventory?token=${encodeURIComponent(userToken)}`,
    });

    if (res.statusCode === 503) {
      // Ravena indisponível no ambiente de teste: o endpoint responde com erro controlado
      expect(res.json().success).toBe(false);
      return;
    }

    expect(res.statusCode).toBe(200);
    const shopItems = res.json().data.shopItems;
    expect(Array.isArray(shopItems)).toBe(true);
    expect(shopItems.find((it: any) => it.itemId === firstDonationBorder.id)).toBeUndefined();
    expect(shopItems.find((it: any) => it.itemId === firstDonationBg.id)).toBeUndefined();
  });
});