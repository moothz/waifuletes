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

const API_KEY = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');

/**
 * POST /kakera/daily: bônus atrelado à última taxa de hospedagem paga, por dia de sequência
 * (DAILY_HOSTING_BONUS_PERCENTS no .env). Taxa de inativo não conta.
 */
describe('Daily: bônus de hospedagem por sequência', () => {
  let server: any;
  let cycle: { previousCycleStart: Date; currentCycleStart: Date };
  const suffix = `${Date.now()}`;
  const ids = {
    streak7: `test_dailyhost_s7_${suffix}`,
    streak1: `test_dailyhost_s1_${suffix}`,
    inactive: `test_dailyhost_inact_${suffix}`,
    noFee: `test_dailyhost_nofee_${suffix}`,
  };
  const allIds = Object.values(ids);

  const seedUser = async (id: string, opts: { prevStreak?: number; fee?: number; inactive?: boolean }) => {
    await server.prisma.user.create({ data: { id, name: 'Daily Host Tester', kakera: 0 } });
    if (opts.prevStreak) {
      await server.prisma.kakeraTransaction.create({
        data: {
          userId: id,
          amount: 300,
          reason: 'DAILY_REWARD',
          metadata: { streak: opts.prevStreak },
          createdAt: new Date(cycle.previousCycleStart.getTime() + 60 * 60 * 1000),
        },
      });
    }
    if (opts.fee) {
      await server.prisma.kakeraTransaction.create({
        data: {
          userId: id,
          amount: -opts.fee,
          reason: 'HOSTING_FEE',
          metadata: { totalFee: opts.fee, isInactive: Boolean(opts.inactive) },
          createdAt: new Date(cycle.currentCycleStart.getTime() + 60 * 1000),
        },
      });
    }
  };

  const claim = (userId: string) =>
    server.inject({
      method: 'POST',
      url: '/kakera/daily',
      headers: { authorization: `Bearer ${API_KEY}` },
      payload: { userId },
    });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();
    const { CooldownService } = await import('../src/services/CooldownService.js');
    cycle = new CooldownService(server.redis).getDailyCycleInfo();

    await seedUser(ids.streak7, { prevStreak: 6, fee: 10000 });
    await seedUser(ids.streak1, { fee: 10000 });
    await seedUser(ids.inactive, { prevStreak: 6, fee: 70000, inactive: true });
    await seedUser(ids.noFee, { prevStreak: 6 });
  });

  afterAll(async () => {
    try {
      if (server?.prisma) {
        await server.prisma.kakeraTransaction.deleteMany({ where: { userId: { in: allIds } } });
        await server.prisma.user.deleteMany({ where: { id: { in: allIds } } });
      }
      if (server?.redis) await server.redis.del(...allIds.map((id) => `cooldown:daily:${id}`));
    } finally {
      if (server) await server.close();
    }
  });

  const lastDailyMeta = async (userId: string) => {
    const tx = await server.prisma.kakeraTransaction.findFirst({
      where: { userId, reason: 'DAILY_REWARD' },
      orderBy: { createdAt: 'desc' },
    });
    return { amount: tx.amount, meta: tx.metadata as any };
  };

  it('dia 7 devolve o % configurado da última taxa de hospedagem, somado ao total sem aparecer para o jogador', async () => {
    const { DAILY_HOSTING_BONUS_PERCENT } = await import('../src/services/KakeraService.js');
    const pct7 = DAILY_HOSTING_BONUS_PERCENT[7];
    const bonus7 = Math.round((10000 * pct7) / 100);
    const res = await claim(ids.streak7);
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.streak.current).toBe(7);
    // O jogador vê só o total
    expect(data.hosting).toBeUndefined();
    expect(data.message).not.toMatch(/hospedagem/i);
    expect(data.amount).toBe(data.baseAmount + data.streak.bonusAmount + data.wishlist.bonusAmount + bonus7);

    const { amount, meta } = await lastDailyMeta(ids.streak7);
    expect(amount).toBe(data.amount);
    expect(meta.hostingFeePaid).toBe(10000);
    expect(meta.hostingBonusPercent).toBe(pct7);
    expect(meta.hostingBonusAmount).toBe(bonus7);
  });

  it('dia 1 não dá bônus de hospedagem', async () => {
    const data = (await claim(ids.streak1)).json().data;
    expect(data.streak.current).toBe(1);
    expect((await lastDailyMeta(ids.streak1)).meta.hostingBonusAmount).toBe(0);
  });

  it('taxa cobrada como inativo não entra no bônus', async () => {
    const data = (await claim(ids.inactive)).json().data;
    expect(data.streak.current).toBe(7);
    const { meta } = await lastDailyMeta(ids.inactive);
    expect(meta.hostingFeePaid).toBe(0);
    expect(meta.hostingBonusAmount).toBe(0);
  });

  it('sem taxa de hospedagem recente, bônus zero', async () => {
    await claim(ids.noFee);
    expect((await lastDailyMeta(ids.noFee)).meta.hostingBonusAmount).toBe(0);
  });
});
