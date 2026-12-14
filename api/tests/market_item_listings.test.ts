import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { ListingStatus, OfferStatus, ShopItemCategory } from '@prisma/client';
import { buildServer } from '../src/server.js';
import { config } from '../src/config.js';

const getApiKey = () => config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');

describe('📢 Classificados: anúncio de bordas e planos de fundo (feedback #63)', () => {
  let app: FastifyInstance;

  const suffix = Date.now().toString(36);
  const sellerId = `test_mkt_item_seller_${suffix}`;
  const buyerId = `test_mkt_item_buyer_${suffix}`;
  const borderItemId = `test_mkt_border_${suffix}`;
  const bgItemId = `test_mkt_bg_${suffix}`;
  const consItemId = `test_mkt_cons_${suffix}`;

  const apiKey = getApiKey();
  const authHeaders = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();

    await app.prisma.user.createMany({
      data: [
        { id: sellerId, name: 'Teste Item Vendedor', kakera: 10_000 },
        { id: buyerId, name: 'Teste Item Comprador', kakera: 10_000 },
      ],
    });

    await app.prisma.shopItem.createMany({
      data: [
        {
          id: borderItemId,
          name: 'Borda Teste Classificados',
          category: ShopItemCategory.BORDER,
          price: 15_000,
          config: { borderStyle: 'solid', colorMode: 'solid', glowMode: 'none', borderColor: '#eab308' },
        },
        {
          id: bgItemId,
          name: 'Fundo Teste Classificados',
          category: ShopItemCategory.BACKGROUND,
          price: 100_000,
          config: { cssClass: 'shop-bg-solid-sakura', backgroundType: 'solid' },
        },
        {
          id: consItemId,
          name: 'Consumível Teste Classificados',
          category: ShopItemCategory.CONSUMABLE,
          price: 5_000,
          config: { effect: 'ADD_ROLLS', rollsAmount: 5 },
        },
      ],
    });

    await app.prisma.userInventory.createMany({
      data: [
        { userId: sellerId, itemId: borderItemId, quantity: 2 },
        { userId: sellerId, itemId: bgItemId, quantity: 1 },
        { userId: sellerId, itemId: consItemId, quantity: 1 },
      ],
    });
  });

  afterAll(async () => {
    // Tolerância zero a sujeira de teste: remove anúncios, ofertas, inventário, itens e usuários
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
    await app.prisma.user.deleteMany({
      where: { id: { in: [sellerId, buyerId] } },
    });
    await app.close();
  });

  it('rejeita anúncio de consumível (apenas bordas e planos de fundo)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/market/listing',
      headers: authHeaders,
      payload: { userId: sellerId, itemId: consItemId, interest: 'Troco por qualquer coisa' },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('CONSUMABLE_NOT_LISTABLE');
  });

  it('rejeita anúncio de item que o usuário não possui no inventário', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/market/listing',
      headers: authHeaders,
      payload: { userId: buyerId, itemId: borderItemId, interest: 'Quero comprar' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('NOT_IN_INVENTORY');
  });

  it('cria anúncio de borda com sucesso (sem personagem, com item)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/market/listing',
      headers: authHeaders,
      payload: { userId: sellerId, itemId: borderItemId, interest: 'Valor mínimo: 15.000z' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.characterId).toBeNull();
    expect(body.data.itemId).toBe(borderItemId);
    expect(body.data.item.name).toBe('Borda Teste Classificados');
    expect(body.data.item.category).toBe('BORDER');
  });

  it('rejeita segundo anúncio ativo do mesmo item pelo mesmo usuário', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/market/listing',
      headers: authHeaders,
      payload: { userId: sellerId, itemId: borderItemId, interest: 'Duplicado' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('ALREADY_LISTED');
  });

  it('anúncio de item aparece na listagem global e é encontrado pela busca do nome', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/market/listings?search=Borda%20Teste%20Classificados',
      headers: authHeaders,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    const found = body.data.listings.find((l: any) => l.itemId === borderItemId);
    expect(found).toBeDefined();
    expect(found.character).toBeNull();
    expect(found.item.name).toBe('Borda Teste Classificados');
  });

  it('aceita oferta em Zinthos e transfere 1 unidade do inventário do vendedor para o comprador', async () => {
    const listing = await app.prisma.marketListing.findFirst({
      where: { userId: sellerId, itemId: borderItemId, status: ListingStatus.ACTIVE },
    });
    expect(listing).not.toBeNull();

    const offer = await app.prisma.marketOffer.create({
      data: {
        listingId: listing!.id,
        buyerId,
        sellerId,
        message: 'Oferta de teste',
        offeredItems: { zinthos: 1000, waifuIds: [], fishes: [], fishingBuffs: [], fishingBuffIds: [], farmItems: [], isFree: false } as any,
        status: OfferStatus.PENDING,
      },
    });

    const { MarketService } = await import('../src/services/MarketService.js');
    const market = new MarketService(app.prisma);
    const result = await market.acceptOffer(sellerId, offer.id);
    expect(result.success).toBe(true);

    const sellerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: sellerId, itemId: borderItemId } },
    });
    const buyerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: buyerId, itemId: borderItemId } },
    });
    expect(sellerInv?.quantity).toBe(1);
    expect(buyerInv?.quantity).toBe(1);

    const completed = await app.prisma.marketListing.findUnique({ where: { id: listing!.id } });
    expect(completed?.status).toBe(ListingStatus.COMPLETED);
  });

  it('transferência de fundo desequipa o item do vendedor (harém e coleções)', async () => {
    await app.prisma.user.update({
      where: { id: sellerId },
      data: { equippedBackgroundId: bgItemId },
    });

    const listRes = await app.inject({
      method: 'POST',
      url: '/market/listing',
      headers: authHeaders,
      payload: { userId: sellerId, itemId: bgItemId, interest: 'Troco por waifus' },
    });
    expect(listRes.statusCode).toBe(200);

    const listing = await app.prisma.marketListing.findFirst({
      where: { userId: sellerId, itemId: bgItemId, status: ListingStatus.ACTIVE },
    });
    expect(listing).not.toBeNull();

    await app.prisma.marketOffer.create({
      data: {
        listingId: listing!.id,
        buyerId,
        sellerId,
        offeredItems: { zinthos: 500, waifuIds: [], fishes: [], fishingBuffs: [], fishingBuffIds: [], farmItems: [], isFree: false } as any,
        status: OfferStatus.PENDING,
      },
    });
    const pending = await app.prisma.marketOffer.findFirst({
      where: { listingId: listing!.id, status: OfferStatus.PENDING },
      orderBy: { createdAt: 'desc' },
    });

    const { MarketService } = await import('../src/services/MarketService.js');
    const market = new MarketService(app.prisma);
    const result = await market.acceptOffer(sellerId, pending!.id);
    expect(result.success).toBe(true);

    const sellerUser = await app.prisma.user.findUnique({ where: { id: sellerId } });
    expect(sellerUser?.equippedBackgroundId).toBeNull();

    const buyerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: buyerId, itemId: bgItemId } },
    });
    expect(buyerInv?.quantity).toBe(1);
    const sellerInv = await app.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId: sellerId, itemId: bgItemId } },
    });
    expect(sellerInv?.quantity).toBe(0);
  });

  it('rota web de listagem cria anúncio de item via token de sessão', async () => {
    // O vendedor ainda tem 1 borda; anuncia pela rota web com publicId
    const seller = await app.prisma.user.findUnique({ where: { id: sellerId } });
    expect(seller).not.toBeNull();

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const webSession = new WebSessionService(app.redis, app.prisma);
    const session = await webSession.createUserSession(sellerId, null);

    const res = await app.inject({
      method: 'POST',
      url: `/api/web/user/token-session/market/listings`,
      payload: { token: session.token, itemId: borderItemId, interest: 'Anúncio web de teste' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.itemId).toBe(borderItemId);

    // Cancela para não deixar resíduo
    const cancelRes = await app.inject({
      method: 'DELETE',
      url: `/api/web/user/token-session/market/listings/${body.data.id}?token=${encodeURIComponent(session.token)}`,
    });
    expect(cancelRes.statusCode).toBe(200);
  });
});