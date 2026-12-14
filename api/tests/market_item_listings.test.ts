import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { ListingStatus, OfferStatus, ShopItemCategory } from '@prisma/client';
import { buildServer } from '../src/server.js';
import { config } from '../src/config.js';
import { MarketService } from '../src/services/MarketService.js';

const getApiKey = () => config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');

/**
 * Feedback #63 (revisado pelo operador): bordas e planos de fundo NÃO são anunciados
 * nos classificados; viram moeda de troca em ofertas sobre personagens anunciados.
 */
describe('🤝 Classificados: itens estéticos como moeda de troca (feedback #63)', () => {
  let app: FastifyInstance;
  let market: MarketService;

  const suffix = Date.now().toString(36);
  const sellerId = `test_mkt_item_seller_${suffix}`;
  const buyerId = `test_mkt_item_buyer_${suffix}`;
  const characterId = `test_mkt_item_char_${suffix}`;
  const borderItemId = `test_mkt_border_${suffix}`;
  const bgItemId = `test_mkt_bg_${suffix}`;
  const consItemId = `test_mkt_cons_${suffix}`;

  const apiKey = getApiKey();
  const authHeaders = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  const borderName = 'Borda Teste Troca';
  const bgName = 'Fundo Teste Troca';

  async function freshListing(interest = 'Troco por waifus ou zinthos') {
    // Garante um único anúncio ativo do personagem por vez
    await app.prisma.marketListing.updateMany({
      where: { characterId, status: ListingStatus.ACTIVE },
      data: { status: ListingStatus.CANCELLED },
    });
    const listing = await market.createListing(sellerId, characterId, interest);
    return listing.id as string;
  }

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
    market = new MarketService(app.prisma);

    await app.prisma.user.createMany({
      data: [
        { id: sellerId, name: 'Teste Item Vendedor', kakera: 10_000 },
        { id: buyerId, name: 'Teste Item Comprador', kakera: 10_000 },
      ],
    });

    await app.prisma.character.create({
      data: { id: characterId, name: 'Personagem Teste Troca Item', series: 'Testes', baseRarity: 'COMMON' } as any,
    });
    await app.prisma.haremEntry.create({
      data: { userId: sellerId, characterId, claimedInGroup: 'test_group_mkt_item' },
    });

    await app.prisma.shopItem.createMany({
      data: [
        {
          id: borderItemId,
          name: borderName,
          category: ShopItemCategory.BORDER,
          price: 15_000,
          config: { borderStyle: 'solid', colorMode: 'solid', glowMode: 'none', borderColor: '#eab308' },
        },
        {
          id: bgItemId,
          name: bgName,
          category: ShopItemCategory.BACKGROUND,
          price: 100_000,
          config: { cssClass: 'shop-bg-solid-sakura', backgroundType: 'solid' },
        },
        {
          id: consItemId,
          name: 'Consumível Teste Troca',
          category: ShopItemCategory.CONSUMABLE,
          price: 5_000,
          config: { effect: 'ADD_ROLLS', rollsAmount: 5 },
        },
      ],
    });

    await app.prisma.userInventory.createMany({
      data: [
        { userId: buyerId, itemId: borderItemId, quantity: 3 },
        { userId: buyerId, itemId: bgItemId, quantity: 1 },
        { userId: sellerId, itemId: borderItemId, quantity: 1 },
      ],
    });
  });

  afterAll(async () => {
    // Tolerância zero a sujeira de teste: remove ofertas, anúncios, inventário, itens,
    // personagem, transações, notificações e usuários.
    await app.prisma.marketOffer.deleteMany({
      where: { OR: [{ sellerId }, { buyerId }] },
    });
    await app.prisma.marketListing.deleteMany({
      where: { OR: [{ userId: sellerId }, { userId: buyerId }] },
    });
    await app.prisma.userInventory.deleteMany({
      where: { userId: { in: [sellerId, buyerId] } },
    });
    await app.prisma.shopItem.deleteMany({
      where: { id: { in: [borderItemId, bgItemId, consItemId] } },
    });
    await app.prisma.haremEntry.deleteMany({ where: { characterId } });
    await app.prisma.kakeraTransaction.deleteMany({
      where: { userId: { in: [sellerId, buyerId] } },
    });
    await app.prisma.userNotification.deleteMany({
      where: { userId: { in: [sellerId, buyerId] } },
    }).catch(() => {});
    await app.prisma.character.deleteMany({ where: { id: characterId } });
    await app.prisma.user.deleteMany({
      where: { id: { in: [sellerId, buyerId] } },
    });
    await app.close();
  });

  it('rota do bot rejeita itemId no anúncio (itens não são mais anunciáveis)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/market/listing',
      headers: authHeaders,
      payload: { userId: sellerId, itemId: borderItemId, interest: 'Troco por qualquer coisa' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().success).toBe(false);
  });

  it('rota web de anúncio rejeita itemId no corpo', async () => {
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const webSession = new WebSessionService(app.redis, app.prisma);
    const session = await webSession.createUserSession(sellerId, null);

    const res = await app.inject({
      method: 'POST',
      url: '/api/web/user/token-session/market/listings',
      payload: { token: session.token, itemId: borderItemId, interest: 'Anúncio web de teste' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().success).toBe(false);
  });

  it('oferta com item estético é aceita e registra os itens no payload', async () => {
    const listingId = await freshListing();

    const offer = await market.createOffer(buyerId, listingId, {
      offeredItems: {
        isFree: false,
        zinthos: 0,
        shopItems: [{ itemId: borderItemId, name: borderName, amount: 2 }],
      },
    });

    expect(offer.id).toBeTruthy();
    const offered = offer.offeredItems as any;
    expect(Array.isArray(offered.shopItems)).toBe(true);
    expect(offered.shopItems).toHaveLength(1);
    expect(offered.shopItems[0].itemId).toBe(borderItemId);
    expect(offered.shopItems[0].amount).toBe(2);
  });

  it('consumível não pode ser ofertado como moeda de troca', async () => {
    const listingId = await freshListing();

    await expect(
      market.createOffer(buyerId, listingId, {
        offeredItems: {
          isFree: false,
          zinthos: 0,
          shopItems: [{ itemId: consItemId, name: 'Consumível Teste Troca', amount: 1 }],
        },
      })
    ).rejects.toMatchObject({ code: 'CONSUMABLE_NOT_OFFERABLE' });
  });

  it('item com quantidade insuficiente no inventário é rejeitado', async () => {
    const listingId = await freshListing();

    // O comprador tem apenas 1 fundo, tenta ofertar 2
    await expect(
      market.createOffer(buyerId, listingId, {
        offeredItems: {
          isFree: false,
          zinthos: 0,
          shopItems: [{ itemId: bgItemId, name: bgName, amount: 2 }],
        },
      })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_SHOP_ITEMS' });
  });

  it('inventário do modal de oferta expõe bordas e fundos (sem consumíveis)', async () => {
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const webSession = new WebSessionService(app.redis, app.prisma);
    const session = await webSession.createUserSession(buyerId, null);

    const res = await app.inject({
      method: 'GET',
      url: `/api/web/user/token-session/market/my-inventory?token=${encodeURIComponent(session.token)}`,
    });

    if (res.statusCode === 503) {
      // Ravena indisponível no ambiente de teste: o endpoint responde com erro controlado
      expect(res.json().success).toBe(false);
      return;
    }

    expect(res.statusCode).toBe(200);
    const shopItems = res.json().data.shopItems;
    expect(Array.isArray(shopItems)).toBe(true);

    const border = shopItems.find((it: any) => it.itemId === borderItemId);
    expect(border).toBeDefined();
    expect(border.category).toBe('BORDER');
    expect(border.availableCount).toBe(3);

    const bg = shopItems.find((it: any) => it.itemId === bgItemId);
    expect(bg).toBeDefined();
    expect(bg.category).toBe('BACKGROUND');

    expect(shopItems.find((it: any) => it.itemId === consItemId)).toBeUndefined();
  });

  it('aceite transfere os itens estéticos do comprador para o vendedor', async () => {
    const listingId = await freshListing();

    const offer = await market.createOffer(buyerId, listingId, {
      offeredItems: {
        isFree: false,
        zinthos: 1000,
        shopItems: [{ itemId: borderItemId, name: borderName, amount: 2 }],
      },
    });

    const result = await market.acceptOffer(sellerId, offer.id);
    expect(result.success).toBe(true);

    const buyerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: buyerId, itemId: borderItemId } },
    });
    const sellerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: sellerId, itemId: borderItemId } },
    });
    // Comprador ofertou 2 de 3; vendedor tinha 1 e recebeu 2
    expect(buyerInv?.quantity).toBe(1);
    expect(sellerInv?.quantity).toBe(3);

    const owner = await app.prisma.haremEntry.findUnique({ where: { characterId } });
    expect(owner?.userId).toBe(buyerId);

    const listing = await app.prisma.marketListing.findUnique({ where: { id: listingId } });
    expect(listing?.status).toBe(ListingStatus.COMPLETED);
  });

  it('reversão administrativa devolve os itens estéticos ao comprador', async () => {
    const offer = await app.prisma.marketOffer.findFirst({
      where: { sellerId, buyerId, status: OfferStatus.ACCEPTED },
      orderBy: { updatedAt: 'desc' },
    });
    expect(offer).not.toBeNull();

    const result = await market.revertOffer(offer!.id);
    expect(result.success).toBe(true);

    const buyerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: buyerId, itemId: borderItemId } },
    });
    const sellerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: sellerId, itemId: borderItemId } },
    });
    expect(buyerInv?.quantity).toBe(3);
    expect(sellerInv?.quantity).toBe(1);

    const owner = await app.prisma.haremEntry.findUnique({ where: { characterId } });
    expect(owner?.userId).toBe(sellerId);

    const listing = await app.prisma.marketListing.findFirst({
      where: { characterId, status: ListingStatus.ACTIVE },
    });
    expect(listing).not.toBeNull();
  });

  it('aceite cancela a oferta quando o comprador perdeu os itens ofertados', async () => {
    const listingId = await freshListing();

    const offer = await market.createOffer(buyerId, listingId, {
      offeredItems: {
        isFree: false,
        zinthos: 0,
        shopItems: [{ itemId: borderItemId, name: borderName, amount: 2 }],
      },
    });

    // O comprador gasta/troca os itens antes do aceite
    await app.prisma.userInventory.deleteMany({
      where: { userId: buyerId, itemId: borderItemId },
    });

    const result = await market.acceptOffer(sellerId, offer.id);
    expect(result.success).toBe(false);
    expect((result as any).cancelled).toBe(true);

    const stored = await app.prisma.marketOffer.findUnique({ where: { id: offer.id } });
    expect(stored?.status).toBe(OfferStatus.CANCELLED);
    expect(stored?.cancelReason).toContain('itens estéticos');
  });
});