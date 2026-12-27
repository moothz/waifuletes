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

/**
 * Histórico diário de Zinthos coletados (feedback #156):
 * `GET /api/web/user/:publicId/zinthos-history` agrega `kakera_transactions`
 * por dia em BRT com zero-fill, allowlist de ganhos elegíveis (mesma do
 * ranking de ganhos), teto de 90 dias e filtro de fonte server-side.
 */
describe('Histórico de Zinthos coletados (feedback #156)', () => {
  let server: any;
  const stamp = Date.now();
  const userId = `test_zinthos_hist_${stamp}`;
  let publicId = '';
  let token = '';

  const brtDate = (d: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.user.create({
      data: { id: userId, name: `ZinthosHist${stamp}`, kakera: 100 },
    });

    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    const session = await new WebSessionService(server.redis, server.prisma).createUserSession(userId);
    publicId = session.publicId;
    token = session.token;

    await server.prisma.kakeraTransaction.createMany({
      data: [
        // Hoje: elegíveis 1000 + 250; MARKET_TRADE e saque de banco fora do padrão
        { userId, amount: 1000, reason: 'DAILY_REWARD', createdAt: daysAgo(0) },
        { userId, amount: 250, reason: 'ROLL_CRYSTAL', createdAt: daysAgo(0) },
        { userId, amount: 950, reason: 'MARKET_TRADE', createdAt: daysAgo(0) },
        { userId, amount: 30000, reason: 'ADMIN_GRANT', metadata: { reason: 'bank_withdraw_zinthos' }, createdAt: daysAgo(0) },
        { userId, amount: -500, reason: 'MARKET_BUY', createdAt: daysAgo(0) },
        // 1 dia atrás: elegíveis 500 + 400 (slots_prize) + 150 (fishing_prize)
        { userId, amount: 500, reason: 'DIVORCE', createdAt: daysAgo(1) },
        { userId, amount: 400, reason: 'ADMIN_GRANT', metadata: { source: 'SLOTS_PRIZE' }, createdAt: daysAgo(1) },
        { userId, amount: 150, reason: 'ADMIN_GRANT', metadata: { source: 'FISHING_PRIZE' }, createdAt: daysAgo(1) },
        // 6 dias atrás: dentro de 7d
        { userId, amount: 300, reason: 'EVENT_REWARD', createdAt: daysAgo(6) },
        // 8 dias atrás: fora de 7d, dentro de 30d
        { userId, amount: 9999, reason: 'DAILY_REWARD', createdAt: daysAgo(8) },
      ],
    });
  });

  afterAll(async () => {
    try {
      if (server?.redis && token) await server.redis.del(`web:session:${token}`);
      if (server?.prisma) {
        await server.prisma.kakeraTransaction.deleteMany({ where: { userId } });
        await server.prisma.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      if (server) await server.close();
    }
  });

  const getHistory = (qs: string) =>
    server.inject({ method: 'GET', url: `/api/web/user/${encodeURIComponent(publicId)}/zinthos-history?${qs}` });

  it('7d: zero-fill, allowlist elegível e total/média/pico', async () => {
    const res = await getHistory(`token=${encodeURIComponent(token)}&range=7d`);
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.success).toBe(true);
    expect(json.data.range).toBe('7d');
    expect(json.data.source).toBe('all');
    expect(json.data.days).toHaveLength(7);
    expect(json.data.days[6].date).toBe(brtDate(new Date()));
    expect(json.data.days.map((d: any) => d.date)).toEqual([...json.data.days.map((d: any) => d.date)].sort());

    const byDate = new Map(json.data.days.map((d: any) => [d.date, d.total]));
    expect(byDate.get(brtDate(daysAgo(0)))).toBe(1250);
    expect(byDate.get(brtDate(daysAgo(1)))).toBe(1050);
    expect(byDate.get(brtDate(daysAgo(6)))).toBe(300);
    expect(json.data.days.filter((d: any) => d.total === 0)).toHaveLength(4);

    expect(json.data.total).toBe(2600);
    expect(json.data.averagePerDay).toBe(371.43);
    expect(json.data.peak).toEqual({ date: brtDate(daysAgo(0)), total: 1250 });
  });

  it('30d inclui transação de 8 dias atrás', async () => {
    const res = await getHistory(`token=${encodeURIComponent(token)}&range=30d`);
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.data.days).toHaveLength(30);
    expect(json.data.total).toBe(12599);
  });

  it('source=daily soma só o diário; source=grant inclui slots_prize e fishing_prize; source=sale soma só MARKET_TRADE positivo', async () => {
    const daily = await getHistory(`token=${encodeURIComponent(token)}&range=7d&source=daily`);
    expect(daily.json().data.total).toBe(1000);

    const grant = await getHistory(`token=${encodeURIComponent(token)}&range=7d&source=grant`);
    expect(grant.json().data.total).toBe(550);

    const sale = await getHistory(`token=${encodeURIComponent(token)}&range=7d&source=sale`);
    const saleJson = sale.json();
    expect(saleJson.data.total).toBe(950);
    expect(saleJson.data.days.filter((d: any) => d.total > 0)).toHaveLength(1);
  });

  it('401 sem sessão e 400 com range/source inválidos', async () => {
    // token ausente falha no schema (400, como no /summary); token inválido cai no handler (401)
    expect((await getHistory('range=7d')).statusCode).toBe(400);
    expect((await getHistory(`token=token-invalido&range=7d`)).statusCode).toBe(401);
    expect((await getHistory(`token=${encodeURIComponent(token)}&range=15d`)).statusCode).toBe(400);
    expect((await getHistory(`token=${encodeURIComponent(token)}&range=7d&source=foo`)).statusCode).toBe(400);
  });
});
