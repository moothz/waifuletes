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

// Limiar pequeno para a Taxa de Sobrelotação aparecer sem precisar de 500+ personagens.
// Definido ANTES do import dinâmico do server para o config.ts validar com esses valores.
process.env.HOSTING_OVERLOAD_THRESHOLD = '2';
process.env.HOSTING_OVERLOAD_PERCENT_PER_WAIFU = '10';

const SUFFIX = Date.now().toString(36);
const USER_A = `test_harems_a_${SUFFIX}`;
const USER_B = `test_harems_b_${SUFFIX}`;
const NAME_A = `Harems Teste A ${SUFFIX}`;

const CHAR_COMMON_SOULMATE_KEYS = `test_harems_c1_${SUFFIX}`; // keys >= 10 → soulmate por chaves
const CHAR_COMMON_SOULMATE_ROW = `test_harems_c2_${SUFFIX}`; // soulmate por registro na tabela soulmates
const CHAR_COMMON_PLAIN = `test_harems_c3_${SUFFIX}`;
const CHAR_LEGENDARY = `test_harems_c4_${SUFFIX}`;
const CHAR_MYTHIC = `test_harems_c5_${SUFFIX}`; // mítico: fora da cobrança e da listagem
const CHAR_B = `test_harems_c6_${SUFFIX}`;
const charIds = [CHAR_COMMON_SOULMATE_KEYS, CHAR_COMMON_SOULMATE_ROW, CHAR_COMMON_PLAIN, CHAR_LEGENDARY, CHAR_MYTHIC, CHAR_B];

describe.skipIf(!process.env.DATABASE_URL)('Aba Harems do admin', () => {
  let server: any;
  let adminToken: string;
  let rates: Record<string, number>;
  let soulmateRate: number;

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    const configModule = await import('../src/config.js');
    rates = configModule.activeHostingRates as unknown as Record<string, number>;
    soulmateRate = configModule.activeHostingRates.LEGENDARY * configModule.config.HOSTING_SOULMATE_MULTIPLIER;

    server = await buildServer();
    await server.ready();

    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: process.env.ADMIN_PASSWORD || 'waifupass123' },
    });
    const loginData = JSON.parse(loginRes.body);
    adminToken = loginData.data?.token || '';

    await server.prisma.character.create({
      data: { id: CHAR_COMMON_SOULMATE_KEYS, name: `Harems Teste C1 ${SUFFIX}`, series: 'Testes', baseRarity: 'COMMON' } as any,
    });
    await server.prisma.character.create({
      data: { id: CHAR_COMMON_SOULMATE_ROW, name: `Harems Teste C2 ${SUFFIX}`, series: 'Testes', baseRarity: 'COMMON' } as any,
    });
    await server.prisma.character.create({
      data: { id: CHAR_COMMON_PLAIN, name: `Harems Teste C3 ${SUFFIX}`, series: 'Testes', baseRarity: 'COMMON' } as any,
    });
    await server.prisma.character.create({
      data: { id: CHAR_LEGENDARY, name: `Harems Teste C4 ${SUFFIX}`, series: 'Testes', baseRarity: 'LEGENDARY' } as any,
    });
    await server.prisma.character.create({
      data: { id: CHAR_MYTHIC, name: `Harems Teste Mítico ${SUFFIX}`, series: 'Testes', baseRarity: 'EPIC', isMythic: true } as any,
    });
    await server.prisma.character.create({
      data: { id: CHAR_B, name: `Harems Teste C6 ${SUFFIX}`, series: 'Testes', baseRarity: 'COMMON' } as any,
    });

    await server.prisma.user.create({
      data: { id: USER_A, name: NAME_A, platform: 'WHATSAPP', kakera: 1_000_000 },
    });
    await server.prisma.user.create({
      data: { id: USER_B, name: `Harems Teste B ${SUFFIX}`, platform: 'WHATSAPP', kakera: 0 },
    });

    // Harém de A: 4 cobráveis (2 soulmates: um por chaves, um por registro; 1 comum; 1 lendário) + 1 mítico (fora)
    await server.prisma.haremEntry.createMany({
      data: [
        { userId: USER_A, characterId: CHAR_COMMON_SOULMATE_KEYS, keys: 10, claimedInGroup: 'test' },
        { userId: USER_A, characterId: CHAR_COMMON_SOULMATE_ROW, keys: 1, claimedInGroup: 'test' },
        { userId: USER_A, characterId: CHAR_COMMON_PLAIN, keys: 1, claimedInGroup: 'test' },
        { userId: USER_A, characterId: CHAR_LEGENDARY, keys: 1, claimedInGroup: 'test' },
        { userId: USER_A, characterId: CHAR_MYTHIC, keys: 1, claimedInGroup: 'test' },
        { userId: USER_B, characterId: CHAR_B, keys: 1, claimedInGroup: 'test' },
      ],
    });
    await server.prisma.soulmate.create({
      data: { userId: USER_A, characterId: CHAR_COMMON_SOULMATE_ROW },
    });

    // Movimentações de A: taxa de hoje (cobrança única + confisco parcial) e ganho de 7 dias
    await server.prisma.kakeraTransaction.createMany({
      data: [
        { userId: USER_A, amount: -500, reason: 'HOSTING_FEE', metadata: { feeDate: 'test' } },
        { userId: USER_A, amount: -200, reason: 'HOSTING_FEE_WAIFU', metadata: { feeDate: 'test' } },
        { userId: USER_A, amount: 700_000, reason: 'DAILY_REWARD' },
      ],
    });
  });

  afterAll(async () => {
    if (!server) return;
    // Usuários primeiro: apaga em cascata harém, soulmates e transações de teste
    await server.prisma.user.deleteMany({ where: { id: { in: [USER_A, USER_B] } } });
    await server.prisma.character.deleteMany({ where: { id: { in: charIds } } });
    await server.close();
  });

  async function listHarems(query = '') {
    const res = await server.inject({
      method: 'GET',
      url: `/api/admin/harems${query}`,
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    return { status: res.statusCode, body: JSON.parse(res.body) };
  }

  it('exige autenticação de admin', async () => {
    const res = await server.inject({ method: 'GET', url: '/api/admin/harems' });
    expect(res.statusCode).toBe(401);
  });

  it('lista haréns com contagem cobrável, soulmates e exclusão de míticos', async () => {
    // Busca pelo nome do usuário de teste: sem ela, haréns pequenos ficam fora do top 100
    const { status, body } = await listHarems(`?search=${encodeURIComponent(NAME_A)}&limit=100`);
    expect(status).toBe(200);
    expect(body.success).toBe(true);

    const rowA = body.data.harems.find((h: any) => h.id === USER_A);
    expect(rowA).toBeDefined();
    // 4 cobráveis: mítico não conta (nem na quantidade, nem na taxa)
    expect(rowA.haremCount).toBe(4);
    expect(rowA.counts.SOULMATE).toBe(2); // um por chaves (keys >= 10), um por registro
    expect(rowA.counts.COMMON).toBe(1);
    expect(rowA.counts.LEGENDARY).toBe(1);

    const expectedBase = 2 * soulmateRate + rates.COMMON + rates.LEGENDARY;
    expect(rowA.baseCost).toBe(expectedBase);
    // Limiar 2 com 4 cobráveis: 2 excedentes, +10% cada → +20%
    expect(rowA.overload.excess).toBe(2);
    expect(rowA.overload.increasePercent).toBeCloseTo(20, 5);
    expect(rowA.overload.fee).toBe(Math.round((expectedBase * 20) / 100));
    expect(rowA.totalCost).toBe(expectedBase + rowA.overload.fee);

  });

  it('soma a taxa paga hoje (HOSTING_FEE + confisco) e o ganho médio de 7 dias', async () => {
    const byA = await listHarems(`?search=${encodeURIComponent(NAME_A)}&limit=100`);
    const rowA = byA.body.data.harems.find((h: any) => h.id === USER_A);
    expect(rowA.feePaidToday).toBe(700); // 500 (taxa) + 200 (confisco)
    expect(rowA.avgDailyGain7d).toBe(100_000); // 700.000 / 7
    expect(rowA.feePercentOfGain).toBeCloseTo(0.7, 5); // 700 / 100.000

    const byB = await listHarems(`?search=${encodeURIComponent(`Harems Teste B ${SUFFIX}`)}&limit=100`);
    const rowB = byB.body.data.harems.find((h: any) => h.id === USER_B);
    expect(rowB.feePaidToday).toBe(0);
    expect(rowB.avgDailyGain7d).toBe(0);
    expect(rowB.feePercentOfGain).toBeNull(); // ganho zero não divide
  });

  it('filtra por busca (nome) e por mínimo de harém', async () => {
    const byName = await listHarems(`?search=${encodeURIComponent(NAME_A)}&limit=100`);
    expect(byName.body.data.pagination.total).toBe(1);
    expect(byName.body.data.harems[0].id).toBe(USER_A);

    const byMin = await listHarems(`?search=${encodeURIComponent('Harems Teste')}&minHarem=2&limit=100`);
    expect(byMin.body.data.harems.every((h: any) => h.haremCount >= 2)).toBe(true);
    expect(byMin.body.data.harems.find((h: any) => h.id === USER_A)).toBeDefined();
    expect(byMin.body.data.harems.find((h: any) => h.id === USER_B)).toBeUndefined();
  });

  it('ordena por taxa paga hoje e pagina 50 por padrão', async () => {
    // minHarem=2 deixa só o usuário A entre os de teste; B (1 personagem) fica de fora de propósito.
    // Para comparar ordenação usamos o filtro de busca dos dois via minHarem=1.
    const byFee = await listHarems(`?minHarem=1&sort=feePaidToday&limit=100&search=${encodeURIComponent(`Harems Teste`)}`);
    const ids = byFee.body.data.harems.map((h: any) => h.id);
    expect(ids).toContain(USER_A);
    expect(ids).toContain(USER_B);
    expect(ids.indexOf(USER_A)).toBeLessThan(ids.indexOf(USER_B));

    const paged = await listHarems('');
    expect(paged.body.data.pagination.limit).toBe(50);
    expect(paged.body.data.harems.length).toBeLessThanOrEqual(50);
  });

  it('summary retorna os campos da visão geral', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/admin/harems/summary',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    const s = body.data;
    expect(s.totalHarems).toBeGreaterThanOrEqual(2);
    expect(s.aboveThreshold).toBeGreaterThanOrEqual(1); // USER_A com 4 > limiar 2
    expect(s.estimatedDailyCost).toBeGreaterThanOrEqual(0);
    expect(s.bands).toHaveLength(4);
  });
});