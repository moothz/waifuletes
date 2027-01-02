/**
 * ⚡ PERFORMANCE & ANTI-STARVATION DO PAINEL WEB, CLASSIFICADOS, HARÉNS GRANDES E ROLL (issue #328)
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import dotenv from 'dotenv';
import { Rarity } from '@prisma/client';
import { CharacterService } from '../src/services/CharacterService.js';
import { HaremService } from '../src/services/HaremService.js';
import { WishlistService } from '../src/services/WishlistService.js';
import { CatalogService } from '../src/services/CatalogService.js';
import { RollService } from '../src/services/RollService.js';
import { config } from '../src/config.js';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}
if (process.env.DATABASE_URL) {
  (config as any).DATABASE_URL = process.env.DATABASE_URL;
}
if (process.env.REDIS_URL) {
  (config as any).REDIS_URL = process.env.REDIS_URL;
}

describe('⚡ Otimizações unitárias de cache, single-flight, projeção leve e I/O (#328)', () => {
  it('getMarketPricingMetaMap deduplica chamadas concorrentes (single-flight) e reutiliza cache em memória', async () => {
    let resolveRaw!: (rows: any[]) => void;
    const rawQuery = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRaw = resolve;
        })
    );
    const mockPrisma: any = {
      user: { aggregate: vi.fn().mockResolvedValue({ _sum: { kakera: 4_000_000 } }) },
      marketOffer: { findMany: vi.fn().mockResolvedValue([]) },
      $queryRaw: vi.fn().mockResolvedValue([
        { baseRarity: 'COMMON', total: 100n, claimed: 10n },
        { baseRarity: 'EPIC', total: 50n, claimed: 5n },
      ]),
      $queryRawUnsafe: rawQuery,
    };

    const svcA = new CharacterService(mockPrisma);
    const svcB = new CharacterService(mockPrisma);

    // 5 chamadas concorrentes em duas instâncias compartilhando o mesmo PrismaClient
    const p1 = svcA.getMarketPricingMetaMap();
    const p2 = svcB.getMarketPricingMetaMap();
    const p3 = svcA.getMarketPricingMetaMap({ requiredIds: ['char_1'] });

    // Aguarda getMacroStats resolver até chegar em $queryRawUnsafe
    await new Promise((r) => setTimeout(r, 20));
    expect(rawQuery).toHaveBeenCalledTimes(1);

    resolveRaw([
      { id: 'char_1', baseRarity: 'COMMON', pos: 1n, total: 100n },
      { id: 'char_2', baseRarity: 'EPIC', pos: 2n, total: 50n },
    ]);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.byId.size).toBe(2);
    expect(r2.byId.get('char_1')?.marketPrice).toBe(r1.byId.get('char_1')?.marketPrice);
    expect(r3.byId.get('char_2')?.rankMultiplier).toBe(r1.byId.get('char_2')?.rankMultiplier);
    expect(rawQuery).toHaveBeenCalledTimes(1);

    // Chamadas subsequentes batem no cache em memória (0 novas queries SQL)
    const r4 = await svcB.getMarketPricingMetaMap({ requiredIds: ['char_1', 'char_2'] });
    expect(r4.byId.size).toBe(2);
    expect(rawQuery).toHaveBeenCalledTimes(1);

    // Personagem recém-criado em requiredIds dispara 1 refresh controlado; mítico ausente não gera loop
    rawQuery.mockResolvedValueOnce([
      { id: 'char_1', baseRarity: 'COMMON', pos: 1n, total: 101n },
      { id: 'char_2', baseRarity: 'EPIC', pos: 2n, total: 50n },
      { id: 'char_new', baseRarity: 'COMMON', pos: 2n, total: 101n },
    ]);
    const r5 = await svcA.getMarketPricingMetaMap({ requiredIds: ['char_new', 'mythic_absent'] });
    expect(r5.byId.has('char_new')).toBe(true);
    expect(rawQuery).toHaveBeenCalledTimes(2);

    // Mítico já verificado como ausente não força novo refresh
    await svcA.getMarketPricingMetaMap({ requiredIds: ['mythic_absent'] });
    expect(rawQuery).toHaveBeenCalledTimes(2);

    // Invalidação limpa o cache imediatamente
    svcA.invalidatePricingCache();
    rawQuery.mockResolvedValueOnce([{ id: 'char_1', baseRarity: 'COMMON', pos: 1n, total: 100n }]);
    const r6 = await svcB.getMarketPricingMetaMap();
    expect(r6.byId.size).toBe(1);
    expect(rawQuery).toHaveBeenCalledTimes(3);
  });

  it('formatImageUrl não executa fs.existsSync quando REMOTE_MEDIA_BASE_URL e UPSTREAM_API_URL estão vazios', () => {
    const prevRemote = config.REMOTE_MEDIA_BASE_URL;
    const prevUpstream = config.UPSTREAM_API_URL;
    (config as any).REMOTE_MEDIA_BASE_URL = undefined;
    (config as any).UPSTREAM_API_URL = undefined;

    const spy = vi.spyOn(fs, 'existsSync');
    try {
      const svc = new CharacterService({} as any);
      for (let i = 0; i < 500; i++) {
        const u = svc.formatImageUrl(`char_${i}`, `characters/char_${i}/default.png`);
        expect(u).toBe(`${config.PUBLIC_BASE_URL}/media/characters/char_${i}/default.png`);
      }
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      (config as any).REMOTE_MEDIA_BASE_URL = prevRemote;
      (config as any).UPSTREAM_API_URL = prevUpstream;
    }
  });

  it('getReferenceDivorcePrice calcula posição ao vivo (ignora rarityRank) e reutiliza mapa quente sem nova contagem', async () => {
    const countSpy = vi.fn().mockResolvedValue(100);
    const mockPrisma: any = {
      character: { count: countSpy },
      user: { aggregate: vi.fn().mockResolvedValue({ _sum: { kakera: 4_000_000 } }) },
      marketOffer: { findMany: vi.fn().mockResolvedValue([]) },
      $queryRaw: vi.fn().mockResolvedValue([{ baseRarity: 'RARE', total: 200n, claimed: 20n }]),
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ id: 'c_cached', baseRarity: 'RARE', pos: 5n, total: 200n }]),
    };

    const svc = new CharacterService(mockPrisma);

    // 1. Com rarityRank pré-computado obsoleto: a posição é recalculada ao vivo
    // (o $queryRaw do mock não traz `count`, então cai para o count do Prisma
    // de "melhores"; o total vem do macroStats) em vez de confiar no atalho.
    const p1 = await svc.getReferenceDivorcePrice({
      id: 'c_ranked',
      baseRarity: Rarity.RARE,
      rarityRank: 10,
      isActive: true,
    });
    expect(typeof p1).toBe('number');
    expect(countSpy).toHaveBeenCalledTimes(1);

    // 2. Com mapa global quente em memória: 0 chamadas novas a character.count
    await svc.getMarketPricingMetaMap();
    const p2 = await svc.getReferenceDivorcePrice({
      id: 'c_cached',
      baseRarity: Rarity.RARE,
      isActive: true,
    });
    expect(typeof p2).toBe('number');
    expect(countSpy).toHaveBeenCalledTimes(1);
  });

  it('HaremService e WishlistService no modo light (includeImages=false) usam select enxuto sem description/personality', async () => {
    let capturedHaremArgs: any = null;
    let capturedWishArgs: any = null;
    const mockCharSvc: any = {
      getRandomImageUrl: () => '/media/a.jpg',
      formatImageUrl: (_id: string, u: string) => u,
    };

    const haremSvc = new HaremService(
      {
        haremEntry: {
          count: async () => 0,
          findMany: async (args: any) => {
            capturedHaremArgs = args;
            return [];
          },
        },
        soulmate: { findMany: async () => [] },
      } as any,
      mockCharSvc
    );
    await haremSvc.getUserHarem('u1', 1, 0, 'keys', false, undefined, false);
    expect(capturedHaremArgs.include.character.select).toBeDefined();
    expect(capturedHaremArgs.include.character.select.description).toBeUndefined();
    expect(capturedHaremArgs.include.character.select.personality).toBeUndefined();
    expect(capturedHaremArgs.include.character.select.tags).toBeUndefined();
    expect(capturedHaremArgs.include.character.select.otherSeries).toBe(true);

    const wishSvc = new WishlistService(
      {
        wishlistEntry: {
          count: async () => 0,
          findMany: async (args: any) => {
            capturedWishArgs = args;
            return [];
          },
        },
      } as any,
      mockCharSvc
    );
    await wishSvc.getWishlistPaged('u1', { limit: 0, includeImages: false });
    expect(capturedWishArgs.include.character.select).toBeDefined();
    expect(capturedWishArgs.include.character.select.description).toBeUndefined();
    expect(capturedWishArgs.include.character.select.personality).toBeUndefined();
    expect(capturedWishArgs.include.character.select.otherSeries).toBe(true);
  });

  it('RollService e CatalogService deduplicam cargas concorrentes e compartilham o pool em RAM', async () => {
    let resolveChars!: (v: any[]) => void;
    const findManyChars = vi.fn().mockImplementation(
      () =>
        new Promise((r) => {
          resolveChars = r;
        })
    );
    const mockPrisma: any = {
      character: { findMany: findManyChars },
      haremEntry: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
    };

    const rollSvc = new RollService(mockPrisma, {} as any, {} as any);
    const l1 = rollSvc.loadPool();
    const l2 = rollSvc.loadPool();
    expect(findManyChars).toHaveBeenCalledTimes(1);

    resolveChars([
      { id: 'c1', baseRarity: 'COMMON', gender: 'FEMALE', isMythic: false, rank: 10 },
      { id: 'c2', baseRarity: 'LEGENDARY', gender: 'FEMALE', isMythic: false, rank: 1 },
    ]);
    await Promise.all([l1, l2]);
    expect(rollSvc.getLoadedPoolSnapshot()).toHaveLength(2);

    // CatalogService reutiliza o snapshot em RAM do RollService sem fazer novo character.findMany do pool
    const catalogPrisma: any = {
      character: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'c1',
            numericId: 1,
            name: 'Char 1',
            series: 'S1',
            description: null,
            baseRarity: 'COMMON',
            rank: 10,
            waifuRank: 10,
            imageUrls: [],
            likeCount: 0,
            claimCount: 0,
            gender: 'FEMALE',
            tags: [],
            _count: { wishlists: 0 },
          },
        ]),
      },
      haremEntry: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const catalogSvc = new CatalogService(catalogPrisma, undefined, () => rollSvc.getLoadedPoolSnapshot());
    await catalogSvc.refreshPoolIfNeeded();
    // 0 chamadas ao banco no refreshPoolIfNeeded pois reaproveitou o snapshot do RollService
    expect(catalogPrisma.character.findMany).not.toHaveBeenCalled();
  });
});

describe('🌐 Rotas HTTP Web: perfil slim público/privado, contadores leves e /public-harem (#328)', () => {
  let server: any;
  const stamp = Date.now();
  const ownerId = `test_perf328_owner_${stamp}`;
  const viewerId = `test_perf328_viewer_${stamp}`;
  const publicCharId = `test_perf328_pub_${stamp}`;
  const privateColCharId = `test_perf328_priv_${stamp}`;
  let ownerPublicId = '';
  let ownerToken = '';
  let viewerToken = '';
  let privateCollectionId = '';

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    await server.prisma.character.createMany({
      data: [
        {
          id: publicCharId,
          name: `Perf328 Public ${stamp}`,
          series: 'Perf328 Series',
          description: 'Descrição longa '.repeat(40),
          personality: 'Personalidade longa '.repeat(40),
          baseRarity: 'RARE',
          gender: 'FEMALE',
          isActive: true,
        },
        {
          id: privateColCharId,
          name: `Perf328 Private ${stamp}`,
          series: 'Perf328 Series',
          description: 'Descrição privada '.repeat(40),
          personality: 'Personalidade privada '.repeat(40),
          baseRarity: 'EPIC',
          gender: 'FEMALE',
          isActive: true,
        },
      ],
    });

    await server.prisma.user.createMany({
      data: [
        { id: ownerId, name: `Owner Perf328 ${stamp}` },
        { id: viewerId, name: `Viewer Perf328 ${stamp}` },
      ],
    });

    const col = await server.prisma.userCollection.create({
      data: {
        userId: ownerId,
        name: `Pasta Secreta ${stamp}`,
        isPrivate: true,
      },
    });
    privateCollectionId = col.id;

    await server.prisma.haremEntry.createMany({
      data: [
        {
          userId: ownerId,
          characterId: publicCharId,
          claimedInGroup: '120363000000000000@g.us',
          note: 'nota privada secreta',
          keys: 2,
        },
        {
          userId: ownerId,
          characterId: privateColCharId,
          claimedInGroup: '120363000000000000@g.us',
          collectionId: privateCollectionId,
          keys: 3,
        },
      ],
    });

    const listing = await server.prisma.marketListing.create({
      data: {
        userId: ownerId,
        characterId: publicCharId,
        interest: 'Troco por épico',
        status: 'ACTIVE',
      },
    });

    await server.prisma.marketOffer.create({
      data: {
        listingId: listing.id,
        buyerId: viewerId,
        sellerId: ownerId,
        status: 'PENDING',
        offeredItems: { zinthos: 500 },
      },
    });

    const apiKey = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');
    const sOwner = await server.inject({
      method: 'POST',
      url: '/user/session',
      headers: { Authorization: `Bearer ${apiKey}` },
      payload: { userId: ownerId },
    });
    const sOwnerJson = JSON.parse(sOwner.body);
    ownerPublicId = sOwnerJson.data.publicId;
    ownerToken = sOwnerJson.data.token;

    const sViewer = await server.inject({
      method: 'POST',
      url: '/user/session',
      headers: { Authorization: `Bearer ${apiKey}` },
      payload: { userId: viewerId },
    });
    viewerToken = JSON.parse(sViewer.body).data.token;
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.marketOffer.deleteMany({ where: { sellerId: ownerId } });
      await server.prisma.marketListing.deleteMany({ where: { userId: ownerId } });
      await server.prisma.haremEntry.deleteMany({ where: { userId: { in: [ownerId, viewerId] } } });
      await server.prisma.userCollection.deleteMany({ where: { userId: ownerId } });
      await server.prisma.character.deleteMany({ where: { id: { in: [publicCharId, privateColCharId] } } });
      await server.prisma.user.deleteMany({ where: { id: { in: [ownerId, viewerId] } } });
    }
    if (server) {
      await server.close();
    }
  });

  it('perfil slim do dono inclui pendingMarketOffersCount e userSuggestionsCount', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/web/user/${encodeURIComponent(ownerPublicId)}?token=${encodeURIComponent(ownerToken)}&slim=1`,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.isAdmin).toBe(true);
    expect(body.data.slim).toBe(true);
    expect(body.data.pendingMarketOffersCount).toBe(1);
    expect(body.data.userSuggestionsCount).toBe(0);
    expect(body.data.totalHarem).toBe(2);
  });

  it('perfil slim público omite array de harém, filtra coleções privadas na contagem e preserva retrocompatibilidade sem slim', async () => {
    const slimRes = await server.inject({
      method: 'GET',
      url: `/api/web/user/${encodeURIComponent(ownerPublicId)}?slim=1`,
    });
    expect(slimRes.statusCode).toBe(200);
    const slimBody = JSON.parse(slimRes.body);
    expect(slimBody.success).toBe(true);
    expect(slimBody.data.isAdmin).toBe(false);
    expect(slimBody.data.slim).toBe(true);
    expect(slimBody.data.harem).toBeUndefined();
    // Apenas 1 waifu pública (a outra está em coleção privada)
    expect(slimBody.data.totalHarem).toBe(1);
    expect(slimBody.data.collections).toHaveLength(0);
    expect(slimBody.data.listings).toHaveLength(1);

    // Sem slim=1: continua retornando harem inline (retrocompatibilidade)
    const fullRes = await server.inject({
      method: 'GET',
      url: `/api/web/user/${encodeURIComponent(ownerPublicId)}`,
    });
    expect(fullRes.statusCode).toBe(200);
    const fullBody = JSON.parse(fullRes.body);
    expect(Array.isArray(fullBody.data.harem)).toBe(true);
    expect(fullBody.data.harem).toHaveLength(1);
  });

  it('GET /public-harem retorna payload leve sem PII, sem description/personality e respeita haremPrivate', async () => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/web/user/${encodeURIComponent(ownerPublicId)}/public-harem`,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.data.total).toBe(1);
    expect(body.data.data).toHaveLength(1);

    const entry = body.data.data[0];
    expect(entry.character.id).toBe(publicCharId);
    // Proteção estrita de PII e payload enxuto
    expect(entry.claimedInGroup).toBeUndefined();
    expect(entry.note).toBeUndefined();
    expect(entry.userId).toBeUndefined();
    expect(entry.character.description).toBeUndefined();
    expect(entry.character.personality).toBeUndefined();
    expect(entry.character.imageUrls).toBeUndefined();
    expect(typeof entry.character.imageUrl).toBe('string');

    // Quando o dono ativa haremPrivate, /public-harem recusa visitantes sem etiqueta compartilhada (403)
    await server.prisma.user.update({ where: { id: ownerId }, data: { haremPrivate: true } });
    try {
      const blocked = await server.inject({
        method: 'GET',
        url: `/api/web/user/${encodeURIComponent(ownerPublicId)}/public-harem?token=${encodeURIComponent(viewerToken)}`,
      });
      expect(blocked.statusCode).toBe(403);
    } finally {
      await server.prisma.user.update({ where: { id: ownerId }, data: { haremPrivate: false } });
    }
  });
});

describe('🖥️ Frontend user.js: mutações locais instantâneas e boot sem storm (#328)', () => {
  const userJs = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf-8');

  it('toggleFavorite, toggleCollectionHighlight e toggleCharacterLock atualizam userSessionData.harem localmente sem recarregar loadUserData()', async () => {
    const start = userJs.indexOf('function updateLocalHaremEntryField');
    const end = userJs.indexOf('function renderPrivateWishlist');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);

    const block = userJs.slice(start, end);
    const harem = [
      { characterId: 'c1', collectionId: 'col1', isFavorite: false, isHighlighted: false, isLocked: false, character: { id: 'c1' } },
    ];
    const entryCache = new Map([['c1', harem[0]]]);
    let loadUserDataCalls = 0;
    let renderPrivateHaremCalls = 0;

    const ctx: any = vm.createContext({
      window: {},
      userPublicId: 'pub1',
      userSessionToken: 'tok1',
      ownerHeavyDataLoaded: true,
      userSessionData: { harem },
      haremEntryCache: entryCache,
      divorcePreviewCache: new Map([['c1', 100]]),
      Api: {
        post: async (url: string) => {
          if (url.endsWith('/favorite')) return { success: true, data: { isFavorite: true } };
          if (url.endsWith('/highlight')) return { success: true, data: { isHighlighted: true } };
          if (url.endsWith('/lock')) return { success: true, data: { isLocked: true } };
          return { success: false };
        },
        showToast: () => {},
      },
      loadUserData: () => { loadUserDataCalls++; },
      renderPrivateHarem: () => { renderPrivateHaremCalls++; },
    });

    vm.runInContext(block, ctx);
    await ctx.toggleFavorite('c1');
    await ctx.toggleCollectionHighlight('c1');
    await ctx.toggleCharacterLock('c1');

    expect(harem[0].isFavorite).toBe(true);
    expect(harem[0].isHighlighted).toBe(true);
    expect(harem[0].isLocked).toBe(true);
    expect(loadUserDataCalls).toBe(0);
    expect(renderPrivateHaremCalls).toBe(3);
  });
});
