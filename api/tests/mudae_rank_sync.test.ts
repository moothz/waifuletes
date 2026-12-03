import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { Rarity } from '@prisma/client';

if (!process.env.API_KEYS && !process.env.API_KEY) {
  process.env.API_KEYS = 'test_key_mudae_sync_0123456789abcdef';
}
const { apiKeys } = await import('../src/config.js');
const API_KEY = apiKeys[0] || '';

const { CharacterService, POPULARITY_SCORE_WEIGHTS } = await import('../src/services/CharacterService.js');
const {
  MudaeRankSyncService,
  MUDAE_RARITY_BANDS,
  getRarityForMudaeRank,
  resolveNextRarity,
  normalizeName,
  invertTwoWordName,
} = await import('../src/services/MudaeRankSyncService.js');
const { privateAdminRoutes } = await import('../src/routes/private/admin.js');

describe('📊 Cálculo de rank interno (CharacterService.calculatePopularityScore)', () => {
  const service = new CharacterService({} as any);

  it('inclui negociações na loja, cobiças, cotas investidas, histórico de casamentos e bônus Mudae', () => {
    const score = service.calculatePopularityScore({
      likeCount: 3, // 30
      wishlistCount: 4, // 20
      isClaimed: true, // 5
      isFavorite: true, // 5
      keys: 5, // 10
      claimCount: 6, // 12
      marketTradesCount: 2, // 30
      covetsCount: 3, // 12
      investmentShares: 4, // 12
      rank: 500, // floor((10000 - 500)/100) = 95
    });

    const expected =
      3 * POPULARITY_SCORE_WEIGHTS.LIKE +
      4 * POPULARITY_SCORE_WEIGHTS.WISHLIST +
      POPULARITY_SCORE_WEIGHTS.CLAIMED +
      POPULARITY_SCORE_WEIGHTS.FAVORITE +
      5 * POPULARITY_SCORE_WEIGHTS.KEY +
      6 * POPULARITY_SCORE_WEIGHTS.CLAIM_HISTORY +
      2 * POPULARITY_SCORE_WEIGHTS.MARKET_TRADE +
      3 * POPULARITY_SCORE_WEIGHTS.COVET +
      4 * POPULARITY_SCORE_WEIGHTS.INVESTMENT_SHARE +
      95;

    expect(score).toBe(expected);
    expect(score).toBe(231);
  });

  it('zera bônus Mudae para rank nulo ou >= 10000', () => {
    expect(service.calculatePopularityScore({ rank: null, marketTradesCount: 1 })).toBe(15);
    expect(service.calculatePopularityScore({ rank: 10000, marketTradesCount: 1 })).toBe(15);
    expect(service.calculatePopularityScore({ rank: 50000, marketTradesCount: 1 })).toBe(15);
  });
});

describe('🏷️ Faixas oficiais de raridade por rank Mudae', () => {
  it('mapeia corretamente todos os limites das 5 faixas oficiais', () => {
    expect(getRarityForMudaeRank(null)).toBeNull();
    expect(getRarityForMudaeRank(0)).toBeNull();
    expect(getRarityForMudaeRank(1)).toBe(Rarity.LEGENDARY);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.LEGENDARY_MAX)).toBe(Rarity.LEGENDARY);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.LEGENDARY_MAX + 1)).toBe(Rarity.EPIC);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.EPIC_MAX)).toBe(Rarity.EPIC);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.EPIC_MAX + 1)).toBe(Rarity.RARE);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.RARE_MAX)).toBe(Rarity.RARE);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.RARE_MAX + 1)).toBe(Rarity.UNCOMMON);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.UNCOMMON_MAX)).toBe(Rarity.UNCOMMON);
    expect(getRarityForMudaeRank(MUDAE_RARITY_BANDS.UNCOMMON_MAX + 1)).toBe(Rarity.COMMON);
  });

  it('promove raridade mas bloqueia downgrade por padrão', () => {
    expect(resolveNextRarity(Rarity.COMMON, 1200, false)).toBe(Rarity.LEGENDARY);
    expect(resolveNextRarity(Rarity.RARE, 10000, false)).toBe(Rarity.EPIC);
    // Protegido contra downgrade
    expect(resolveNextRarity(Rarity.LEGENDARY, 80000, false)).toBeNull();
    expect(resolveNextRarity(Rarity.EPIC, 45000, false)).toBeNull();
    // Com allowDowngrade = true permite rebaixar
    expect(resolveNextRarity(Rarity.LEGENDARY, 80000, true)).toBe(Rarity.COMMON);
  });

  it('normaliza e inverte nomes de duas palavras corretamente', () => {
    expect(normalizeName('Rem (Re:Zero)')).toBe('remrezero');
    expect(invertTwoWordName('Naruto Uzumaki')).toBe('uzumakinaruto');
    expect(invertTwoWordName('SingleName')).toBeNull();
  });
});

describe('🔄 MudaeRankSyncService (varredura, backfill, raridade e dry-run)', () => {
  function createMockEnv(initialChars: any[]) {
    const updates: any[] = [];
    const prismaMock = {
      character: {
        findMany: vi.fn().mockResolvedValue(initialChars.map((c) => ({ ...c }))),
        update: vi.fn().mockImplementation((args: any) => {
          updates.push(args);
          return Promise.resolve(args);
        }),
      },
      $transaction: vi.fn().mockImplementation(async (ops: any[]) => Promise.all(ops)),
    };
    const charServiceMock = {
      recalculateAllWaifuRanks: vi.fn().mockResolvedValue(initialChars.length),
    };
    const onCatalogUpdated = vi.fn();
    return { prismaMock, charServiceMock, onCatalogUpdated, updates };
  }

  it('faz backfill por varredura + busca direcionada, respeita otherSeries/nome invertido e promove raridade sem rebaixar', async () => {
    const chars = [
      {
        id: 'char-1',
        name: 'Naruto Uzumaki',
        series: 'Naruto',
        otherSeries: [],
        rank: null,
        baseRarity: Rarity.COMMON,
        tags: [],
      },
      {
        id: 'char-2',
        name: 'Asta',
        series: 'Black Clover Anime',
        otherSeries: ['Black Clover'],
        rank: null,
        baseRarity: Rarity.RARE,
        tags: ['anime'],
      },
      {
        id: 'char-3',
        name: 'Already Ranked',
        series: 'Test Series',
        otherSeries: [],
        rank: 500,
        baseRarity: Rarity.LEGENDARY,
        tags: ['mudae-rank:500'],
      },
      {
        id: 'char-4',
        name: 'Targeted Hero',
        series: 'Unique Game',
        otherSeries: [],
        rank: null,
        baseRarity: Rarity.LEGENDARY, // já é lendário, não deve sofrer downgrade mesmo com rank 90000
        tags: [],
      },
    ];

    const { prismaMock, charServiceMock, onCatalogUpdated, updates } = createMockEnv(chars);

    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('currentPage=0')) {
        return {
          results: [
            { name: 'Uzumaki Naruto', series: 'Naruto', rank: 120 }, // match por nome invertido -> LEGENDARY
            { name: 'Asta', series: 'Black Clover', rank: 6000 }, // match via otherSeries -> EPIC
            { name: 'Already Ranked', series: 'Test Series', rank: 450 }, // ignorado em backfill (onlyMissing=true)
          ],
        };
      }
      if (url.includes('currentPage=1')) {
        return { results: [] };
      }
      if (url.includes('search=Targeted%20Hero')) {
        return {
          results: [{ name: 'Targeted Hero', series: 'Unique Game', rank: 90000 }],
        };
      }
      return { results: [] };
    });

    const syncService = new MudaeRankSyncService(prismaMock as any, charServiceMock as any, undefined, {
      fetcher,
      onCatalogUpdated,
    });

    const summary = await syncService.runSync({
      mode: 'backfill',
      dryRun: false,
      updateRarity: true,
      allowDowngrade: false,
      maxPages: 5,
      includeTargetedLookup: true,
      maxTargetedLookups: 10,
      pageDelayMs: 0,
      targetedDelayMs: 0,
    });

    expect(summary.ranksUpdated).toBe(3); // char-1, char-2, char-4
    expect(summary.raritiesChanged).toBe(2); // char-1 COMMON->LEGENDARY, char-2 RARE->EPIC (char-4 protegido)
    expect(summary.rarityTransitions).toEqual({
      'COMMON->LEGENDARY': 1,
      'RARE->EPIC': 1,
    });
    expect(summary.targetedChecked).toBe(1);
    expect(summary.targetedFound).toBe(1);
    expect(summary.waifuRanksRecalculated).toBe(4);
    expect(charServiceMock.recalculateAllWaifuRanks).toHaveBeenCalledTimes(1);
    expect(onCatalogUpdated).toHaveBeenCalledTimes(1);

    const byId = new Map(updates.map((u) => [u.where.id, u.data]));
    expect(byId.get('char-1')).toMatchObject({
      rank: 120,
      baseRarity: Rarity.LEGENDARY,
      tags: ['mudae-rank:120'],
    });
    expect(byId.get('char-2')).toMatchObject({
      rank: 6000,
      baseRarity: Rarity.EPIC,
      tags: ['anime', 'mudae-rank:6000'],
    });
    expect(byId.get('char-4')).toEqual({
      rank: 90000,
      tags: ['mudae-rank:90000'],
    });
    expect(byId.has('char-3')).toBe(false);
  });

  it('em modo dryRun não grava no banco nem invalida pool', async () => {
    const chars = [
      {
        id: 'char-dry',
        name: 'Zero Two',
        series: 'DARLING in the FRANXX',
        otherSeries: [],
        rank: null,
        baseRarity: Rarity.COMMON,
        tags: [],
      },
    ];
    const { prismaMock, charServiceMock, onCatalogUpdated, updates } = createMockEnv(chars);
    const fetcher = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('currentPage=0')) {
        return { results: [{ name: 'Zero Two', series: 'DARLING in the FRANXX', rank: 1 }] };
      }
      return { results: [] };
    });

    const syncService = new MudaeRankSyncService(prismaMock as any, charServiceMock as any, undefined, {
      fetcher,
      onCatalogUpdated,
    });

    const summary = await syncService.runSync({
      mode: 'backfill',
      dryRun: true,
      maxPages: 2,
      includeTargetedLookup: false,
      pageDelayMs: 0,
    });

    expect(summary.ranksUpdated).toBe(1);
    expect(summary.raritiesChanged).toBe(1);
    expect(updates).toHaveLength(0);
    expect(charServiceMock.recalculateAllWaifuRanks).not.toHaveBeenCalled();
    expect(onCatalogUpdated).not.toHaveBeenCalled();
  });
});

describe('🌐 Rotas HTTP privadas de sincronização Mudae e recálculo de ranks', () => {
  let app: FastifyInstance;
  const invalidatePool = vi.fn();
  const runSyncMock = vi.fn().mockResolvedValue({
    mode: 'backfill',
    dryRun: true,
    onlyMissing: true,
    updateRarity: true,
    allowDowngrade: false,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 12,
    pagesProcessed: 1,
    mudaeItemsSeen: 20,
    matchedCount: 5,
    ranksUpdated: 2,
    raritiesChanged: 1,
    rarityTransitions: { 'COMMON->RARE': 1 },
    targetedChecked: 0,
    targetedFound: 0,
    targetedNotFound: 0,
    waifuRanksRecalculated: 0,
    errorsCount: 0,
  });
  const getStatusMock = vi.fn().mockResolvedValue({
    running: false,
    phase: 'done',
    updatedAt: new Date().toISOString(),
    ranksUpdated: 2,
  });

  beforeAll(async () => {
    app = Fastify();
    app.decorate('prisma', {
      $executeRaw: vi.fn().mockResolvedValue(42),
    } as any);
    app.decorate('redis', {} as any);
    app.decorate('rollService', { invalidatePool } as any);
    app.decorate('mudaeRankSyncService', {
      runSync: runSyncMock,
      getStatus: getStatusMock,
    } as any);

    await app.register(privateAdminRoutes);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('recusa chamadas sem API key (401)', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/mudae-sync/status' });
    expect(res.statusCode).toBe(401);
  });

  it('rejeita mode inválido no body de POST /admin/mudae-sync (400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/admin/mudae-sync',
      headers: { authorization: `Bearer ${API_KEY}` },
      payload: { mode: 'invalid_mode' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('executa POST /admin/mudae-sync com async: false e retorna resumo', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/admin/mudae-sync',
      headers: { authorization: `Bearer ${API_KEY}` },
      payload: { mode: 'backfill', dryRun: true, async: false },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.ranksUpdated).toBe(2);
    expect(runSyncMock).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'backfill', dryRun: true, updateRarity: true })
    );
  });

  it('retorna status em GET /admin/mudae-sync/status sem exigir body', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/admin/mudae-sync/status',
      headers: { authorization: `Bearer ${API_KEY}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      success: true,
      data: { running: false, phase: 'done' },
    });
  });

  it('executa POST /admin/waifu-ranks/recalculate e invalida o pool de sorteio', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/admin/waifu-ranks/recalculate',
      headers: { authorization: `Bearer ${API_KEY}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      success: true,
      data: { updatedCount: 42 },
    });
    expect(invalidatePool).toHaveBeenCalledTimes(1);
  });
});
