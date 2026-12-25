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

describe('Admin grant de item (aba Usuários: +Item)', () => {
  let server: any;
  let adminToken: string;
  const stamp = Date.now();
  const userId = `test_grant_${stamp}`;
  const hiddenItemId = `test_grant_hidden_${stamp}`;
  const plainItemId = `test_grant_plain_${stamp}`;

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: process.env.ADMIN_PASSWORD || 'waifupass123' },
    });
    adminToken = JSON.parse(loginRes.body).data?.token || '';
    expect(adminToken).toBeTruthy();

    await server.prisma.user.create({
      data: { id: userId, name: `Grant Test ${stamp}`, platform: 'WHATSAPP' },
    });
    // Item oculto/inativo com expiração própria (análogo ao egide_do_paraiso).
    await server.prisma.shopItem.create({
      data: {
        id: hiddenItemId,
        name: `Égide Teste ${stamp}`,
        category: 'CONSUMABLE',
        price: 0,
        isActive: false,
        config: { effect: 'ADD_KEY', expiresInDays: 30, hidden: true },
      },
    });
    // Item sem expiração no config.
    await server.prisma.shopItem.create({
      data: {
        id: plainItemId,
        name: `Item Simples ${stamp}`,
        category: 'BORDER',
        price: 10,
        isActive: true,
        config: { tier: 0 },
      },
    });
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.shopAuditEvent.deleteMany({ where: { userId } });
      await server.prisma.userInventory.deleteMany({ where: { userId } });
      await server.prisma.shopItem.deleteMany({ where: { id: { in: [hiddenItemId, plainItemId] } } });
      await server.prisma.user.deleteMany({ where: { id: userId } });
    }
    if (server) await server.close();
  });

  const adminHeaders = () => ({ Authorization: `Bearer ${adminToken}` });

  it('catálogo admin lista itens ocultos/inativos com ownedQuantity do usuário', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/shop/items?userId=${userId}`,
      headers: adminHeaders(),
    });
    expect(res.statusCode).toBe(200);
    const items = JSON.parse(res.body).data.items;
    const found = items.find((i: any) => i.id === hiddenItemId);
    expect(found).toBeTruthy();
    expect(found.isActive).toBe(false);
    expect(found.config.hidden).toBe(true);
    expect(found.ownedQuantity).toBe(0);
  });

  it('grant com expiresInDays override vence o expiresInDays do config', async () => {
    const before = Date.now();
    const res = await server.inject({
      method: 'POST',
      url: `/api/admin/users/${userId}/shop/grant`,
      headers: adminHeaders(),
      payload: { itemId: hiddenItemId, amount: 2, expiresInDays: 5 },
    });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body).data;
    expect(data.granted).toBe(2);
    expect(data.expiresInDays).toBe(5);
    expect(data.expiresAt).toBeTruthy();

    const inv = await server.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId, itemId: hiddenItemId } },
    });
    expect(inv?.quantity).toBe(2);
    expect(inv?.expiresAt).toBeTruthy();
    const days = ((inv!.expiresAt!.getTime() - before) / 86_400_000).toFixed(2);
    expect(Number(days)).toBeGreaterThanOrEqual(4.99);
    expect(Number(days)).toBeLessThan(5.01);
  });

  it('grant sem override usa o expiresInDays do config (30d)', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/api/admin/users/${userId}/shop/grant`,
      headers: adminHeaders(),
      payload: { itemId: hiddenItemId, amount: 1 },
    });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body).data;
    expect(data.expiresInDays).toBeNull();
    // Novo recebimento sem override usa o config (+30d) e mantém a expiração mais recente.
    const inv = await server.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId, itemId: hiddenItemId } },
    });
    expect(inv?.quantity).toBe(3);
    expect(inv?.expiresAt).toBeTruthy();
    const days = (inv!.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it('grant com expiresInDays 0 não expira', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/api/admin/users/${userId}/shop/grant`,
      headers: adminHeaders(),
      payload: { itemId: plainItemId, amount: 1, expiresInDays: 0 },
    });
    expect(res.statusCode).toBe(200);
    const inv = await server.prisma.userInventory.findUnique({
      where: { userId_itemId: { userId, itemId: plainItemId } },
    });
    expect(inv?.quantity).toBe(1);
    expect(inv?.expiresAt).toBeNull();
  });

  it('grant do admin aparece na auditoria do usuário como Concessão do Admin', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/users/${userId}/audit?type=SHOP&limit=50`,
      headers: adminHeaders(),
    });
    expect(res.statusCode).toBe(200);
    const items = JSON.parse(res.body).data.items;
    const adminGrants = items.filter(
      (i: any) => i.badge?.label === 'Concessão do Admin' && i.category === 'SHOP'
    );
    expect(adminGrants.length).toBeGreaterThanOrEqual(3);
    expect(adminGrants.some((i: any) => i.details.includes('expira em 5 dia(s)'))).toBe(true);
    expect(adminGrants.some((i: any) => i.details.includes('sem expiração'))).toBe(true);
  });

  it('rejeita expiresInDays negativo', async () => {
    const res = await server.inject({
      method: 'POST',
      url: `/api/admin/users/${userId}/shop/grant`,
      headers: adminHeaders(),
      payload: { itemId: plainItemId, amount: 1, expiresInDays: -1 },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });
});
