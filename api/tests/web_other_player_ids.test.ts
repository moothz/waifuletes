import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'node:http';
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

type Player = { id: string; publicId: string; token: string };

describe('Respostas web não carregam o id interno de outro jogador', () => {
  let server: any;
  let ravena: http.Server;
  const suffix = `${Date.now()}`;
  const ids = { roller: `test_pii_roller_${suffix}`, owner: `test_pii_owner_${suffix}` };
  const groupId = `test_grp_pii_${suffix}@g.us`;
  const married = `test_pii_married_${suffix}`;
  const free = `test_pii_free_${suffix}`;
  const players = {} as Record<'roller' | 'owner', Player>;

  const base = (p: Player) => `/api/web/user/${encodeURIComponent(p.publicId)}`;
  const post = (url: string, p: Player, payload: Record<string, unknown> = {}) =>
    server.inject({ method: 'POST', url, payload: { token: p.token, ...payload } });
  const get = (url: string, p: Player) =>
    server.inject({ method: 'GET', url: `${url}?token=${encodeURIComponent(p.token)}` });
  const idsIn = (body: string) => Object.values(ids).filter((id) => body.includes(id));

  beforeAll(async () => {
    ravena = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/waifu/farm-bonus/reserve') {
        res.end(JSON.stringify({ success: true, data: { reserved: false, type: null, remainingRolls: 0, remainingTickets: 0 } }));
        return;
      }
      res.end(JSON.stringify({ success: true, data: {} }));
    });
    await new Promise<void>((resolve) => ravena.listen(0, '127.0.0.1', () => resolve()));
    const { config } = await import('../src/config.js');
    config.RAVENA_API_URL = `http://127.0.0.1:${(ravena.address() as any).port}`;

    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.group.create({ data: { id: groupId, name: 'Grupo PII', platform: 'WHATSAPP' } });
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const ws = new WebSessionService(server.redis, server.prisma);
    for (const key of ['roller', 'owner'] as const) {
      await server.prisma.user.create({
        data: { id: ids[key], name: `Jogador ${key}`, platform: 'WHATSAPP', kakera: 50_000_000 },
      });
      await server.prisma.userGroup.create({ data: { userId: ids[key], groupId } });
      const s = await ws.createUserSession(ids[key]);
      players[key] = { id: ids[key], publicId: s.publicId, token: s.token };
    }

    await server.prisma.character.create({
      data: { id: married, name: 'Casada PII', series: 'Série PII', baseRarity: 'COMMON', claimCount: 1 },
    });
    await server.prisma.character.create({
      data: { id: free, name: 'Livre PII', series: 'Série PII', baseRarity: 'COMMON' },
    });
    await server.prisma.haremEntry.create({ data: { userId: ids.owner, characterId: married, claimedInGroup: groupId } });
    await server.prisma.characterInvestment.create({
      data: { userId: ids.owner, characterId: married, shares: 1, totalZinthos: 10 },
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    try {
      if (server?.prisma) {
        const userIds = Object.values(ids);
        const charIds = [married, free];
        await server.prisma.marketListingNotification.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.marketListing.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.characterCovet.deleteMany({ where: { characterId: { in: charIds } } });
        await server.prisma.characterInvestment.deleteMany({ where: { characterId: { in: charIds } } });
        await server.prisma.wishlistEntry.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.soulmate.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.haremEntry.deleteMany({ where: { characterId: { in: charIds } } });
        await server.prisma.userNotification.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.kakeraTransaction.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.character.deleteMany({ where: { id: { in: charIds } } });
        await server.prisma.userGroup.deleteMany({ where: { userId: { in: userIds } } });
        await server.prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await server.prisma.group.deleteMany({ where: { id: groupId } });
      }
      if (server?.redis) {
        const keys: string[] = [];
        for (const p of Object.values(players)) {
          keys.push(
            `web:session:${p.token}`,
            `touch:active:web:${p.id}`,
            `rolls:${p.id}`,
            `waifinder:active_roll:${p.id}`,
            `waifinder:roll:lock:${p.id}`,
            `seen:${p.id}:WAIFINDER`,
            `seen:${p.id}:${groupId}`,
            `lock:char:waifinder:${p.id}:${married}`,
            `lock:char:waifinder:${p.id}:${free}`
          );
          for (const r of ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']) {
            keys.push(
              `cooldown:claim:${p.id}:${r}`,
              `cooldown:daily:marry:${p.id}:${r}`,
              `cooldown:daily:trade:${p.id}:${r}`,
              `cooldown:weekly:marry:${p.id}:${r}`
            );
          }
        }
        await server.redis.del(...keys);
      }
    } finally {
      if (server) await server.close();
      if (ravena) await new Promise<void>((resolve) => ravena.close(() => resolve()));
    }
  });

  it('o roll do Waifinder em personagem casado mostra o cônjuge só pelo nome', async () => {
    const { RollService } = await import('../src/services/RollService.js');
    const others = await server.prisma.character.findMany({
      where: { isActive: true, id: { not: married } },
      select: { id: true },
    });
    const realRoll = RollService.prototype.roll;
    const spy = vi.spyOn(RollService.prototype, 'roll').mockImplementation(function (this: any, options: any) {
      return realRoll.call(this, { ...options, excludeCharacterIds: others.map((c: { id: string }) => c.id) });
    });

    const { roller } = players;
    const res = await post(`${base(roller)}/waifinder/roll`, roller);
    spy.mockRestore();

    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.character.id).toBe(married);
    expect(data.owner).toEqual({ name: 'Jogador owner', publicId: null });
    expect(idsIn(res.body)).toEqual([]);
  });

  it('casar com personagem de outro jogador recusa sem o id do dono', async () => {
    const { roller } = players;
    const res = await post(`${base(roller)}/waifinder/marry`, roller, { characterId: married });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('CHARACTER_ALREADY_CLAIMED');
    expect(res.json().error.owner.name).toBe('Jogador owner');
    expect(idsIn(res.body)).toEqual([]);
  });

  it('a cotação mostra o dono e os investidores sem o id interno', async () => {
    const { roller } = players;
    const res = await get(`${base(roller)}/market/quote/${married}`, roller);
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.character.owner.name).toBe('Jogador owner');
    expect(data.investments).toEqual([{ userName: 'Jogador owner', shares: 1, totalZinthos: 10, percent: 25 }]);
    expect(idsIn(res.body)).toEqual([]);
  });

  it('comprar as 4 cotas devolve os concorrentes estornados sem o id deles', async () => {
    const { roller, owner } = players;
    await server.prisma.characterInvestment.create({
      data: { userId: owner.id, characterId: free, shares: 1, totalZinthos: 10 },
    });

    const res = await post(`${base(roller)}/market/invest`, roller, { characterId: free, shares: 4 });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.acquired).toBe(true);
    expect(data.refundedCompetitors).toEqual([expect.objectContaining({ name: 'Jogador owner', shares: 1 })]);
    expect(idsIn(res.body)).toEqual([]);
  });

  it('cobiçar mostra o dono sem id, e a lista de interessados do dono sai sem o id de quem cobiçou', async () => {
    const { roller, owner } = players;
    const covet = await post(`${base(roller)}/covet`, roller, { characterId: married });
    expect(covet.statusCode).toBe(200);
    expect(covet.json().data.owner.name).toBe('Jogador owner');
    expect(idsIn(covet.body)).toEqual([]);

    const list = await get(`${base(owner)}/harem/${married}/covets`, owner);
    expect(list.statusCode).toBe(200);
    expect(list.json().data).toEqual([
      expect.objectContaining({ userName: 'Jogador roller', userPublicId: roller.publicId, status: 'PENDING' }),
    ]);
    expect(idsIn(list.body)).toEqual([]);
  });

  it('classificados da wishlist e propostas (criar, recusar, cancelar) saem sem o id da outra parte', async () => {
    const { roller, owner } = players;
    await server.prisma.characterCovet.deleteMany({ where: { characterId: married } });
    await server.prisma.characterInvestment.deleteMany({ where: { characterId: married } });

    const listing = await post(`${base(owner)}/market/listings`, owner, { characterId: married, interest: 'aceito zinthos' });
    expect(listing.statusCode).toBe(200);
    const listingId = listing.json().data.id as string;
    await server.prisma.wishlistEntry.createMany({
      data: [{ userId: roller.id, characterId: married }],
      skipDuplicates: true,
    });

    const wish = await get(`${base(roller)}/market/wishlist-listings`, roller);
    expect(wish.statusCode).toBe(200);
    expect(wish.json().data.map((l: any) => l.id)).toContain(listingId);
    expect(idsIn(wish.body)).toEqual([]);

    const offer = await post(`${base(roller)}/market/offers`, roller, { listingId, offeredItems: { zinthos: 5 } });
    expect(offer.statusCode).toBe(200);
    expect(idsIn(offer.body)).toEqual([]);

    const rejected = await post(`${base(owner)}/market/offers/${offer.json().data.id}/reject`, owner);
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().data.status).toBe('REJECTED');
    expect(idsIn(rejected.body)).toEqual([]);

    const again = await post(`${base(roller)}/market/offers`, roller, { listingId, offeredItems: { zinthos: 6 } });
    expect(again.statusCode).toBe(200);
    const cancelled = await post(`${base(roller)}/market/offers/${again.json().data.id}/cancel`, roller);
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().data.status).toBe('CANCELLED');
    expect(idsIn(cancelled.body)).toEqual([]);
  });
});
