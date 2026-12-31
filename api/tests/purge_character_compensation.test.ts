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

const SUFFIX = Date.now().toString(36);
const OWNER_ID = `test_purge_owner_${SUFFIX}`;
const INVESTOR_ID = `test_purge_investor_${SUFFIX}`;
const CHAR_OWNED = `test_purge_owned_${SUFFIX}`;
const CHAR_FREE = `test_purge_free_${SUFFIX}`;

describe.skipIf(!process.env.DATABASE_URL)('POST /admin/characters/purge-character — compensação + confirmação', () => {
  let server: any;
  let refundRate: number;

  const purge = (characterId: string, confirm?: boolean) =>
    server.inject({
      method: 'POST',
      url: '/admin/characters/purge-character',
      headers: { Authorization: `Bearer ${process.env.API_KEY}` },
      payload: { characterId, reason: 'Teste purge-character', ...(confirm === undefined ? {} : { confirm }) },
    });

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    const configModule = await import('../src/config.js');
    refundRate = configModule.config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE;

    server = await buildServer();
    await server.ready();

    await server.prisma.user.create({ data: { id: OWNER_ID, name: 'Purge Owner', platform: 'WHATSAPP', kakera: 0 } });
    await server.prisma.user.create({ data: { id: INVESTOR_ID, name: 'Purge Investor', platform: 'WHATSAPP', kakera: 0 } });
    await server.prisma.character.create({
      data: { id: CHAR_OWNED, name: 'Purge Owned', series: 'Testes', baseRarity: 'COMMON', isActive: true, claimCount: 1 } as any,
    });
    await server.prisma.character.create({
      data: { id: CHAR_FREE, name: 'Purge Free', series: 'Testes', baseRarity: 'COMMON', isActive: true } as any,
    });
    await server.prisma.haremEntry.create({
      data: { userId: OWNER_ID, characterId: CHAR_OWNED, claimedInGroup: 'test-group', keys: 2 } as any,
    });
    await server.prisma.characterInvestment.create({
      data: { characterId: CHAR_OWNED, userId: INVESTOR_ID, shares: 2, totalZinthos: 100000, pityWeeks: 0 } as any,
    });
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.characterInvestment.deleteMany({ where: { characterId: { in: [CHAR_OWNED, CHAR_FREE] } } });
      await server.prisma.haremEntry.deleteMany({ where: { characterId: { in: [CHAR_OWNED, CHAR_FREE] } } });
      await server.prisma.userNotification.deleteMany({ where: { userId: { in: [OWNER_ID, INVESTOR_ID] } } });
      await server.prisma.kakeraTransaction.deleteMany({ where: { userId: { in: [OWNER_ID, INVESTOR_ID] } } });
      await server.prisma.character.deleteMany({ where: { id: { in: [CHAR_OWNED, CHAR_FREE] } } });
      await server.prisma.user.deleteMany({ where: { id: { in: [OWNER_ID, INVESTOR_ID] } } });
    }
    if (server) await server.close();
  });

  it('sem confirm, com dono e cotas: 409 e nada muda', async () => {
    const res = await purge(CHAR_OWNED);
    expect(res.statusCode).toBe(409);
    const json = JSON.parse(res.body);
    expect(json.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(json.data.marriages).toBe(1);
    expect(json.data.investments).toBe(1);

    expect(await server.prisma.character.findUnique({ where: { id: CHAR_OWNED } })).toBeTruthy();
    expect(await server.prisma.haremEntry.findUnique({ where: { characterId: CHAR_OWNED } })).toBeTruthy();
    expect(await server.prisma.characterInvestment.findFirst({ where: { characterId: CHAR_OWNED } })).toBeTruthy();
    expect((await server.prisma.user.findUnique({ where: { id: OWNER_ID } }))!.kakera).toBe(0);
  });

  it('com confirm: compensa dono, reembolsa cotas, notifica e apaga a linha', async () => {
    const res = await purge(CHAR_OWNED, true);
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body);
    expect(json.success).toBe(true);
    expect(json.data.character.id).toBe(CHAR_OWNED);
    expect(json.data.marriagesUndone).toBe(1);
    expect(json.data.compensation).toBeTruthy();
    expect(json.data.compensation.userId).toBe(OWNER_ID);
    expect(json.data.compensation.compensation).toBeGreaterThan(0);
    expect(json.data.investmentRefunds).toHaveLength(1);
    expect(json.data.investmentRefunds[0].userId).toBe(INVESTOR_ID);
    expect(json.data.investmentRefunds[0].refundAmount).toBe(Math.round(100000 * refundRate));
    expect(json.data.totalKakeraRefunded).toBe(json.data.compensation.compensation + Math.round(100000 * refundRate));

    expect(await server.prisma.character.findUnique({ where: { id: CHAR_OWNED } })).toBeNull();
    expect(await server.prisma.haremEntry.findUnique({ where: { characterId: CHAR_OWNED } })).toBeNull();
    expect(await server.prisma.characterInvestment.findFirst({ where: { characterId: CHAR_OWNED } })).toBeNull();

    const ownerTx = await server.prisma.kakeraTransaction.findFirst({
      where: { userId: OWNER_ID, reason: 'ADMIN_GRANT', metadata: { path: ['source'], equals: 'report_removal_compensation' } },
    });
    expect(ownerTx).toBeTruthy();
    expect(ownerTx!.amount).toBe(json.data.compensation.compensation);

    const investorTx = await server.prisma.kakeraTransaction.findFirst({
      where: { userId: INVESTOR_ID, reason: 'MARKET_REFUND' },
    });
    expect(investorTx).toBeTruthy();
    expect(investorTx!.amount).toBe(Math.round(100000 * refundRate));

    expect(
      await server.prisma.userNotification.findFirst({ where: { userId: OWNER_ID, title: 'Personagem removido do catálogo' } })
    ).toBeTruthy();
    expect(
      await server.prisma.userNotification.findFirst({ where: { userId: INVESTOR_ID, title: 'Cotas reembolsadas' } })
    ).toBeTruthy();
  });

  it('sem dono, sem cotas e claimCount 0: purga sem confirmação', async () => {
    const res = await purge(CHAR_FREE);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).data.character.id).toBe(CHAR_FREE);
    expect(await server.prisma.character.findUnique({ where: { id: CHAR_FREE } })).toBeNull();
  });
});
