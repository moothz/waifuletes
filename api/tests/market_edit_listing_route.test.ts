import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.startsWith('redis://:')) {
  process.env.REDIS_URL = 'redis://default:' + process.env.REDIS_URL.slice('redis://:'.length);
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}

// Issue #289 (feedback #170): PATCH /api/web/user/:publicId/market/listings/:listingId
// edita o interest de anúncio ACTIVE próprio, sem cancelar nem tocar ofertas pendentes.
describe.skipIf(!process.env.DATABASE_URL)('PATCH edição de anúncio web (Issue #289)', () => {
  let server: any;
  const suffix = Date.now().toString(36);
  const userId = `test_edit_lst_${suffix}`;
  const otherUserId = `test_edit_lst_other_${suffix}`;
  const charId = `test_char_edit_${suffix}`;
  let publicId = '';
  let token = '';
  let listingId = '';
  let offerId = '';

  const patch = (id: string, interest: string, t: string = token, uid: string = publicId) =>
    server.inject({
      method: 'PATCH',
      url: `/api/web/user/${encodeURIComponent(uid)}/market/listings/${encodeURIComponent(id)}`,
      payload: { token: t, interest },
    });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    await server.prisma.user.create({ data: { id: userId, name: 'Edit Listing', platform: 'WHATSAPP' } });
    await server.prisma.user.create({ data: { id: otherUserId, name: 'Edit Listing Other', platform: 'WHATSAPP' } });
    const session = await ws.createUserSession(userId);
    publicId = session.publicId;
    token = session.token;

    await server.prisma.character.create({
      data: { id: charId, name: `Personagem Edit ${suffix}`, series: 'Teste', baseRarity: 'COMMON' },
    });
    await server.prisma.haremEntry.create({
      data: { userId, characterId: charId, claimedInGroup: 'test_group' },
    });
    const listing = await server.prisma.marketListing.create({
      data: { userId, characterId: charId, interest: 'Zinthos', status: 'ACTIVE' },
    });
    listingId = listing.id;
    const offer = await server.prisma.marketOffer.create({
      data: { listingId, buyerId: otherUserId, sellerId: userId, offeredItems: { zinthos: 100 }, status: 'PENDING' },
    });
    offerId = offer.id;
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.marketOffer.deleteMany({ where: { id: offerId } });
        await server.prisma.marketListing.deleteMany({ where: { id: listingId } });
        await server.prisma.haremEntry.deleteMany({ where: { userId } });
        await server.prisma.character.deleteMany({ where: { id: charId } });
        await server.prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
      }
    } finally {
      if (server) await server.close();
    }
  });

  it('dono edita o interest e a oferta pendente permanece PENDING', async () => {
    const res = await patch(listingId, '500 Zinthos');
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.interest).toBe('500 Zinthos');
    expect(body.data.status).toBe('ACTIVE');

    const stored = await server.prisma.marketListing.findUnique({ where: { id: listingId } });
    expect(stored?.interest).toBe('500 Zinthos');
    const offer = await server.prisma.marketOffer.findUnique({ where: { id: offerId } });
    expect(offer?.status).toBe('PENDING');
  });

  it('sessão de outro usuário recebe 403/UNAUTHORIZED', async () => {
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    const other = await ws.createUserSession(otherUserId);
    const res = await patch(listingId, 'texto do outro', other.token, other.publicId);
    expect([400, 403]).toContain(res.statusCode);
    const stored = await server.prisma.marketListing.findUnique({ where: { id: listingId } });
    expect(stored?.interest).toBe('500 Zinthos');
  });

  it('interest vazio recebe 400', async () => {
    const res = await patch(listingId, '   ');
    expect(res.statusCode).toBe(400);
  });

  it('sem token válido recebe 401', async () => {
    const res = await patch(listingId, 'Novo texto', 'token_invalido');
    expect(res.statusCode).toBe(401);
  });
});
