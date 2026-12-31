import { PrismaClient, Rarity, Gender } from '@prisma/client';
import { Redis } from 'ioredis';
import path from 'path';
import fs from 'fs';
import { createHash } from 'node:crypto';
import { ManifestCharacter } from '../utils/manifestLoader.js';
import { RARITY_BASE_WEIGHTS, calculateRankMultiplier, calculateCharacterSharePricing, calculateReferenceDivorcePrice } from '../utils/rarityCalculator.js';
import { config } from '../config.js';
import { DomainError } from '../errors/DomainError.js';
import { withBusinessSpan, setAttrs, userIdAttr } from '../telemetry.js';
import type { MacroStats } from './MarketInvestmentService.js';

export const MAX_LIKES_PER_IP = 10;

/**
 * Teto definitivo de likes por conta em um mesmo personagem (likes orgânicos).
 * Configurável via LIKE_USER_CHARACTER_LIFETIME_LIMIT no .env (padrão 10; usar 1
 * para que cada conta curta cada personagem uma única vez na vida).
 */
export const MAX_LIKES_PER_USER_PER_CHARACTER = config.LIKE_USER_CHARACTER_LIFETIME_LIMIT;

export const POPULARITY_SCORE_WEIGHTS = {
  LIKE: 10,
  WISHLIST: 5,
  CLAIMED: 5,
  FAVORITE: 5,
  KEY: 2,
  CLAIM_HISTORY: 2,
  MARKET_TRADE: 15,
  COVET: 4,
  INVESTMENT_SHARE: 3,
} as const;

export interface CharacterFilter {
  series?: string;
  rarity?: Rarity | 'MYTHIC' | string;
  gender?: Gender;
  tag?: string;
  search?: string;
  page?: number;
  limit?: number;
  maritalStatus?: 'all' | 'single' | 'married' | string;
  wishlistFilter?: 'all' | 'in' | 'out';
  wishlistUserId?: string;
  sort?: string;
  status?: 'all' | 'active' | 'inactive';
  isActive?: boolean;
  excludeMythics?: boolean;
}

export const MUDAE_RANK_TAG_PREFIX = 'mudae-rank:';

/** Remove as tags derivadas do rank Mudae (ex.: `mudae-rank:9293`) de listas expostas publicamente. */
export function stripMudaeRankTags<T extends string>(tags: T[] | null | undefined): T[] {
  if (!Array.isArray(tags)) return [];
  return tags.filter((t) => typeof t === 'string' && !t.toLowerCase().startsWith(MUDAE_RANK_TAG_PREFIX));
}

export function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface MarketPricingMetaEntry {
  marketPrice: number;
  rankMultiplier: number;
}

export interface MarketPricingMetaResult {
  inflationMultiplier: number;
  byId: Map<string, MarketPricingMetaEntry>;
}

interface PricingMetaCacheState {
  value: MarketPricingMetaResult | null;
  expiresAt: number;
  inFlight: Promise<MarketPricingMetaResult> | null;
  checkedMissingIds: Set<string>;
}

const MARKET_PRICING_CACHE_TTL_MS = 60_000;
const CATALOG_LIST_CACHE_TTL_SECONDS = 20;
const pricingMetaCacheByClient = new WeakMap<object, PricingMetaCacheState>();
const catalogListInFlightByKey = new Map<string, Promise<any>>();

function getPricingCacheState(prisma: object): PricingMetaCacheState {
  let state = pricingMetaCacheByClient.get(prisma);
  if (!state) {
    state = { value: null, expiresAt: 0, inFlight: null, checkedMissingIds: new Set() };
    pricingMetaCacheByClient.set(prisma, state);
  }
  return state;
}

export class CharacterService {
  static invalidateMarketPricingCache(prisma?: object): void {
    if (prisma) {
      pricingMetaCacheByClient.delete(prisma);
    }
  }

  constructor(
    private prisma: PrismaClient,
    private redis?: Redis
  ) {}

  invalidatePricingCache(): void {
    if (this.prisma && typeof this.prisma === 'object') {
      pricingMetaCacheByClient.delete(this.prisma);
    }
  }

  formatImageUrl(characterId: string, imagePath?: string): string {
    if (imagePath && (imagePath.startsWith('http://') || imagePath.startsWith('https://'))) {
      return imagePath;
    }

    const relPath = imagePath || `characters/${characterId}/default.jpg`;

    // Fast-path O(1): quando não há CDN/Hub remoto configurado, a URL final é sempre local (/media/...),
    // evitando milhares de syscalls fs.existsSync() bloqueantes na serialização de haréns grandes.
    if (!config.REMOTE_MEDIA_BASE_URL && !config.UPSTREAM_API_URL) {
      return `${config.PUBLIC_BASE_URL}/media/${relPath}`;
    }

    // 1. Se a mídia existir fisicamente no disco local (MEDIA_DIR), serve via URL local
    const localFile = path.resolve(config.MEDIA_DIR, relPath);
    if (fs.existsSync(localFile)) {
      return `${config.PUBLIC_BASE_URL}/media/${relPath}`;
    }

    // 2. Se houver REMOTE_MEDIA_BASE_URL configurada (ex: CDN ou proxy dedicado)
    if (config.REMOTE_MEDIA_BASE_URL) {
      const authQuery = config.UPSTREAM_API_KEY ? `?key=${encodeURIComponent(config.UPSTREAM_API_KEY)}` : '';
      return `${config.REMOTE_MEDIA_BASE_URL.replace(/\/+$/, '')}/${relPath}${authQuery}`;
    }

    // 3. Se houver UPSTREAM_API_URL configurada (modo satélite Zero-Disk Media)
    if (config.UPSTREAM_API_URL) {
      const authQuery = config.UPSTREAM_API_KEY ? `?key=${encodeURIComponent(config.UPSTREAM_API_KEY)}` : '';
      const base = config.UPSTREAM_API_URL.replace(/\/+$/, '');
      return `${base}/api/v1/external/media/${relPath}${authQuery}`;
    }

    // 4. Fallback padrão local
    return `${config.PUBLIC_BASE_URL}/media/${relPath}`;
  }

  getRandomImageUrl(characterId: string, imageUrls?: string[]): string {
    if (!imageUrls || imageUrls.length === 0) {
      return this.formatImageUrl(characterId);
    }
    const randomIndex = Math.floor(Math.random() * imageUrls.length);
    return this.formatImageUrl(characterId, imageUrls[randomIndex]);
  }

  async findCharacter(identifier: string) {
    const trimmed = identifier.trim();
    const slug = slugify(trimmed);

    // 1. Prioridade máxima: busca por ID exato (chave primária)
    let character = await this.prisma.character.findUnique({
      where: { id: trimmed },
    });

    // 2. Busca por slug exato (quando diferente do ID informado)
    if (!character && slug && slug !== trimmed) {
      character = await this.prisma.character.findUnique({
        where: { id: slug },
      });
    }

    // 3. Se for numérico e não encontrou por ID/slug exato, busca por ID numérico único
    if (!character && /^\d+$/.test(trimmed)) {
      const numId = parseInt(trimmed, 10);
      if (numId > 0) {
        const charByNum = await this.prisma.character.findUnique({
          where: { numericId: numId },
        });
        if (charByNum) return charByNum;
      }
    }

    if (character) {
      return character;
    }

    // 3. Fallback: Busca por nome exato (prioriza ativos e mais populares)
    character = await this.prisma.character.findFirst({
      where: {
        name: { equals: trimmed, mode: 'insensitive' },
        isActive: true,
      },
      orderBy: [
        { claimCount: 'desc' },
        { popularityScore: 'desc' },
      ],
    });

    if (character) {
      return character;
    }

    // 4. Fallback final por nome (mesmo inativo)
    character = await this.prisma.character.findFirst({
      where: {
        name: { equals: trimmed, mode: 'insensitive' },
      },
      orderBy: [
        { claimCount: 'desc' },
        { popularityScore: 'desc' },
      ],
    });

    if (character) {
      return character;
    }

    // Fallback JIT para Storage Remoto (Upstream)
    if (config.UPSTREAM_API_URL) {
      try {
        const base = config.UPSTREAM_API_URL.replace(/\/+$/, '');
        const targetId = slug || trimmed;
        const authHeader: Record<string, string> = config.UPSTREAM_API_KEY ? { Authorization: `Bearer ${config.UPSTREAM_API_KEY}` } : {};

        // Tenta buscar por ID direto
        let res = await fetch(`${base}/api/v1/external/characters/${encodeURIComponent(targetId)}`, {
          headers: authHeader,
        });

        if (!res.ok && res.status === 404) {
          // Tenta buscar por nome na rota de listagem
          const searchRes = await fetch(`${base}/api/v1/external/characters?search=${encodeURIComponent(trimmed)}&limit=1`, {
            headers: authHeader,
          });
          if (searchRes.ok) {
            const searchJson = (await searchRes.json()) as any;
            if (searchJson.success && searchJson.data?.characters?.length > 0) {
              const matched = searchJson.data.characters[0];
              return await this.jitUpsertCharacter(matched);
            }
          }
        } else if (res.ok) {
          const json = (await res.json()) as any;
          if (json.success && json.data) {
            return await this.jitUpsertCharacter(json.data);
          }
        }
      } catch (err: any) {
        console.warn(`[CharacterService] Falha ao consultar Hub remoto para '${identifier}':`, err.message);
      }
    }

    return null;
  }

  async jitUpsertCharacter(char: any) {
    const res = await this.prisma.character.upsert({
      where: { id: char.id },
      create: {
        id: char.id,
        name: char.name,
        series: char.series,
        description: char.description ?? null,
        baseRarity: char.baseRarity,
        rank: char.rank ?? null,
        gender: char.gender,
        tags: Array.isArray(char.tags) ? char.tags : [],
        imageUrls: Array.isArray(char.imageUrls) ? char.imageUrls : [],
      },
      update: {
        name: char.name,
        series: char.series,
        description: char.description ?? null,
        baseRarity: char.baseRarity,
        rank: char.rank ?? null,
        gender: char.gender,
        tags: Array.isArray(char.tags) ? char.tags : [],
        imageUrls: Array.isArray(char.imageUrls) ? char.imageUrls : [],
      },
    });
    this.invalidatePricingCache();
    return res;
  }

  private async findIdsMatchingOtherSeries(term: string): Promise<string[]> {
    const rows = await this.prisma.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id FROM characters WHERE cardinality("other_series") > 0 AND EXISTS (SELECT 1 FROM unnest("other_series") AS os WHERE os ILIKE $1)`,
      `%${term}%`
    );
    return rows.map((r) => r.id);
  }

  async listCharacters(filter: CharacterFilter, isTrusted = true) {
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    const andClauses: any[] = [];

    if (filter.status === 'inactive' || filter.isActive === false) {
      where.isActive = false;
    } else if (filter.status === 'all') {
      // Nenhum filtro de isActive (traz tanto ativos quanto inativos)
    } else {
      where.isActive = true;
    }

    if (filter.series) {
      const otherIds = await this.findIdsMatchingOtherSeries(filter.series);
      if (otherIds.length > 0) {
        andClauses.push({
          OR: [
            { series: { contains: filter.series, mode: 'insensitive' } },
            { id: { in: otherIds } },
          ],
        });
      } else {
        where.series = { contains: filter.series, mode: 'insensitive' };
      }
    }
    if (filter.rarity) {
      if (filter.rarity === 'MYTHIC') {
        where.isMythic = true;
      } else {
        where.baseRarity = filter.rarity as Rarity;
        where.isMythic = false;
      }
    } else if (filter.excludeMythics) {
      where.isMythic = false;
    }
    if (filter.gender) {
      where.gender = filter.gender;
    }
    if (filter.tag) {
      where.tags = { has: filter.tag };
    }
    if (filter.search) {
      const searchTerms = filter.search.trim().split(/\s+/).filter(Boolean);
      for (const term of searchTerms) {
        const otherIds = await this.findIdsMatchingOtherSeries(term);
        const orConditions: any[] = [
          { id: { contains: term, mode: 'insensitive' } },
          { name: { contains: term, mode: 'insensitive' } },
          { series: { contains: term, mode: 'insensitive' } },
        ];
        if (otherIds.length > 0) {
          orConditions.push({ id: { in: otherIds } });
        }
        andClauses.push({ OR: orConditions });
      }
    }
    if (andClauses.length > 0) {
      where.AND = andClauses;
    }
    if (filter.maritalStatus === 'married') {
      where.haremEntries = { some: {} };
    } else if (filter.maritalStatus === 'single') {
      where.haremEntries = { none: {} };
    }
    if (filter.wishlistUserId && filter.wishlistFilter === 'in') {
      where.wishlists = { some: { userId: filter.wishlistUserId } };
    } else if (filter.wishlistUserId && filter.wishlistFilter === 'out') {
      where.wishlists = { none: { userId: filter.wishlistUserId } };
    }

    // Ordenação por preço de mercado (cotação dinâmica): price-asc / price-desc
    if (filter.sort === 'price-asc' || filter.sort === 'price-desc') {
      return this.listCharactersByPrice(filter, page, limit, isTrusted);
    }

    // Ordenação inicial aleatória alternando 1 de cada raridade em ordem decrescente (apenas quando não há busca ativa)
    const isRandomSort = (filter.sort === 'random' || !filter.sort) && !filter.search && filter.rarity !== 'MYTHIC';
    if (isRandomSort) {
      const rarities: Rarity[] = filter.rarity
        ? [filter.rarity as Rarity]
        : ['LEGENDARY', 'EPIC', 'RARE', 'UNCOMMON', 'COMMON'];

      const countPerRarity = Math.ceil(limit / rarities.length);

      const conditions: string[] = [];

      if (!filter.rarity) {
        conditions.push('is_mythic = false');
      }

      if (filter.status === 'inactive' || filter.isActive === false) {
        conditions.push('"isActive" = false');
      } else if (filter.status !== 'all') {
        conditions.push('"isActive" = true');
      }

      const values: any[] = [];
      let paramIdx = 1;

      if (filter.gender) {
        conditions.push(`"gender" = $${paramIdx}::"Gender"`);
        values.push(filter.gender);
        paramIdx++;
      }

      if (filter.maritalStatus === 'single') {
        conditions.push(`NOT EXISTS (SELECT 1 FROM harem_entries h WHERE h."characterId" = characters.id)`);
      } else if (filter.maritalStatus === 'married') {
        conditions.push(`EXISTS (SELECT 1 FROM harem_entries h WHERE h."characterId" = characters.id)`);
      }

      if (filter.wishlistUserId && filter.wishlistFilter === 'in') {
        conditions.push(`EXISTS (SELECT 1 FROM wishlist_entries w WHERE w."characterId" = characters.id AND w."userId" = $${paramIdx})`);
        values.push(filter.wishlistUserId);
        paramIdx++;
      } else if (filter.wishlistUserId && filter.wishlistFilter === 'out') {
        conditions.push(`NOT EXISTS (SELECT 1 FROM wishlist_entries w WHERE w."characterId" = characters.id AND w."userId" = $${paramIdx})`);
        values.push(filter.wishlistUserId);
        paramIdx++;
      }

      if (filter.series) {
        conditions.push(`("series" ILIKE $${paramIdx} OR (cardinality("other_series") > 0 AND EXISTS (SELECT 1 FROM unnest("other_series") AS os WHERE os ILIKE $${paramIdx})))`);
        values.push(`%${filter.series}%`);
        paramIdx++;
      }

      if (filter.tag) {
        conditions.push(`$${paramIdx} = ANY("tags")`);
        values.push(filter.tag);
        paramIdx++;
      }

      if (filter.search) {
        const terms = filter.search.trim().split(/\s+/).filter(Boolean);
        for (const term of terms) {
          conditions.push(`("name" ILIKE $${paramIdx} OR "series" ILIKE $${paramIdx} OR "id" ILIKE $${paramIdx} OR (cardinality("other_series") > 0 AND EXISTS (SELECT 1 FROM unnest("other_series") AS os WHERE os ILIKE $${paramIdx})))`);
          values.push(`%${term}%`);
          paramIdx++;
        }
      }

      const baseWhereSql = conditions.length > 0 ? conditions.join(' AND ') : '1=1';

      const idsPerRarity = await Promise.all(
        rarities.map((r) => {
          const sql = `SELECT id FROM characters WHERE ${baseWhereSql} AND "baseRarity" = $${paramIdx}::"Rarity" ORDER BY random() LIMIT ${countPerRarity}`;
          return this.prisma.$queryRawUnsafe<{ id: string }[]>(sql, ...values, r);
        })
      );

      const orderedIds: string[] = [];
      const maxLen = Math.max(...idsPerRarity.map((l) => l.length), 0);

      for (let i = 0; i < maxLen; i++) {
        for (let r = 0; r < rarities.length; r++) {
          if (idsPerRarity[r][i]) {
            orderedIds.push(idsPerRarity[r][i].id);
          }
        }
      }

      const finalIds = orderedIds.slice(0, limit);

      const [total, characters] = await Promise.all([
        this.prisma.character.count({ where }),
        finalIds.length > 0
          ? this.prisma.character.findMany({
              where: { id: { in: finalIds } },
              include: {
                _count: { select: { wishlists: true } },
                creatorUser: {
                  select: { id: true, publicId: true, name: true },
                },
                haremEntries: {
                  take: 1,
                  include: {
                    user: { select: { id: true, publicId: true, name: true, platform: true } },
                  },
                },
              },
            })
          : [],
      ]);

      const charMap = new Map(characters.map((c) => [c.id, c]));
      const sortedCharacters = finalIds.map((id) => charMap.get(id)).filter(Boolean);

      return {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        data: sortedCharacters.map((c: any) => {
          const rawOwner = c.haremEntries?.[0]?.user ?? null;
          let owner: any = null;
          if (rawOwner) {
            owner = isTrusted ? rawOwner : { name: rawOwner.name, publicId: rawOwner.publicId };
          }

          const rawCreator = c.creatorUser ?? null;
          let creator: any = null;
          if (rawCreator) {
            creator = { name: rawCreator.name, publicId: rawCreator.publicId };
          }

          const { haremEntries, ...charRest } = c;

          return {
            ...charRest,
            tags: stripMudaeRankTags(c.tags),
            imageUrl: this.getRandomImageUrl(c.id, c.imageUrls),
            imageUrls: c.imageUrls.map((img: string) => this.formatImageUrl(c.id, img)),
            isClaimed: !!rawOwner,
            owner,
            creator,
            claimedInGroup: isTrusted ? (c.haremEntries?.[0]?.claimedInGroup ?? null) : null,
          marriedAt: c.haremEntries?.[0]?.marriedAt ?? null,
            wishlistCount: c._count?.wishlists ?? 0,
          };
        }),
      };
    }

    let orderBy: any = [{ claimCount: 'desc' }, { likeCount: 'desc' }, { name: 'asc' }];
    if (filter.sort === 'name') {
      orderBy = [{ name: 'asc' }];
    } else if (filter.sort === 'rarity') {
      orderBy = [{ baseRarity: 'desc' }, { claimCount: 'desc' }, { name: 'asc' }];
    } else if (filter.sort === 'wishlist') {
      orderBy = [{ wishlists: { _count: 'desc' } }, { claimCount: 'desc' }, { name: 'asc' }];
    } else if (filter.sort === 'popularity' || filter.sort === 'rank' || filter.sort === 'ranking') {
      orderBy = [{ popularityScore: 'desc' }, { rank: 'asc' }, { name: 'asc' }];
    }

    const isCacheableCatalogPage = Boolean(
      this.redis &&
      page <= 5 &&
      !filter.search &&
      !filter.series &&
      !filter.tag &&
      !filter.wishlistUserId &&
      (!filter.status || filter.status === 'active') &&
      filter.isActive !== false &&
      filter.rarity !== 'MYTHIC'
    );
    const catalogCacheKey = isCacheableCatalogPage
      ? `cache:catalog:list:v1:${isTrusted ? 't' : 'p'}:${filter.rarity || 'all'}:${filter.excludeMythics ? '1' : '0'}:${filter.gender || 'all'}:${filter.maritalStatus || 'all'}:${filter.sort || 'default'}:${page}:${limit}`
      : null;

    if (catalogCacheKey && this.redis) {
      try {
        const cached = await this.redis.get(catalogCacheKey);
        if (cached) {
          return JSON.parse(cached);
        }
      } catch {
        // segue para consulta ao banco
      }
      const existingFlight = catalogListInFlightByKey.get(catalogCacheKey);
      if (existingFlight) {
        return existingFlight;
      }
    }

    const runCatalogQuery = async () => {
      const [total, characters] = await Promise.all([
        this.prisma.character.count({ where }),
        this.prisma.character.findMany({
          where,
          skip,
          take: limit,
          include: {
            _count: {
              select: {
                wishlists: true,
              },
            },
            creatorUser: {
              select: { id: true, publicId: true, name: true },
            },
            haremEntries: {
              take: 1,
              include: {
                user: {
                  select: { id: true, publicId: true, name: true, platform: true },
                },
              },
            },
          },
          orderBy,
        }),
      ]);

      const payload = {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        data: characters.map((c: any) => {
          const rawOwner = c.haremEntries?.[0]?.user ?? null;
          let owner: any = null;
          if (rawOwner) {
            owner = isTrusted
              ? rawOwner
              : { name: rawOwner.name, publicId: rawOwner.publicId };
          }

          const rawCreator = c.creatorUser ?? null;
          let creator: any = null;
          if (rawCreator) {
            creator = { name: rawCreator.name, publicId: rawCreator.publicId };
          }

          const { haremEntries, ...charRest } = c;

          return {
            ...charRest,
            tags: stripMudaeRankTags(c.tags),
            imageUrl: this.getRandomImageUrl(c.id, c.imageUrls),
            imageUrls: c.imageUrls.map((img: string) => this.formatImageUrl(c.id, img)),
            isClaimed: !!rawOwner,
            owner,
            creator,
            claimedInGroup: isTrusted ? (c.haremEntries?.[0]?.claimedInGroup ?? null) : null,
            marriedAt: c.haremEntries?.[0]?.marriedAt ?? null,
            wishlistCount: c._count?.wishlists ?? 0,
          };
        }),
      };

      if (catalogCacheKey && this.redis) {
        this.redis.set(catalogCacheKey, JSON.stringify(payload), 'EX', CATALOG_LIST_CACHE_TTL_SECONDS).catch(() => {});
      }
      return payload;
    };

    if (!catalogCacheKey) {
      return runCatalogQuery();
    }

    const flight = runCatalogQuery().finally(() => {
      catalogListInFlightByKey.delete(catalogCacheKey);
    });
    catalogListInFlightByKey.set(catalogCacheKey, flight);
    return flight;
  }

  /**
   * Serializa um personagem da listagem pública no formato padrão do catálogo
   * (dono, criador, imagem e flag de casamento com respeito à proteção de PII).
   */
  private serializeListedCharacter(c: any, isTrusted: boolean) {
    const rawOwner = c.haremEntries?.[0]?.user ?? null;
    let owner: any = null;
    if (rawOwner) {
      owner = isTrusted ? rawOwner : { name: rawOwner.name, publicId: rawOwner.publicId };
    }

    const rawCreator = c.creatorUser ?? null;
    const creator = rawCreator ? { name: rawCreator.name, publicId: rawCreator.publicId } : null;

    const { haremEntries, ...charRest } = c;

    return {
      ...charRest,
      tags: stripMudaeRankTags(c.tags),
      imageUrl: this.getRandomImageUrl(c.id, c.imageUrls),
      imageUrls: c.imageUrls.map((img: string) => this.formatImageUrl(c.id, img)),
      isClaimed: !!rawOwner,
      owner,
      creator,
      claimedInGroup: isTrusted ? (c.haremEntries?.[0]?.claimedInGroup ?? null) : null,
      marriedAt: c.haremEntries?.[0]?.marriedAt ?? null,
      wishlistCount: c._count?.wishlists ?? 0,
    };
  }

  /**
   * Lista personagens ordenados pelo preço de mercado (cotação dinâmica), crescente ou decrescente.
   *
   * O preço segue a mesma fórmula do GET /market/quote/:characterId: preço base da raridade
   * × inflação × escassez × multiplicador de rank. Ajustes individuais (dono, chaves do harém)
   * não entram: preço é um atributo do personagem, não do visitante.
   *
   * A posição dentro da raridade (base do multiplicador de rank) é calculada sobre TODOS os
   * personagens ativos não míticos, com a mesma ordenação do rank de mercado (rank primeiro,
   * depois popularidade, claimCount e id como desempate). Os filtros da listagem (série,
   * gênero, busca etc.) são aplicados depois, sem alterar os preços.
   */
  private async listCharactersByPrice(
    filter: CharacterFilter,
    page: number,
    limit: number,
    isTrusted: boolean
  ) {
    return withBusinessSpan(
      'character list by price',
      { 'waifu.character.sort': filter.sort },
      async () => {
        const direction = filter.sort === 'price-asc' ? 'asc' : 'desc';

        // Míticos não têm cotação de mercado e ficam fora do catálogo por preço
        if (filter.rarity === 'MYTHIC') {
          setAttrs({ 'waifu.character.result_count': 0 });
          return { total: 0, page: 1, limit, totalPages: 0, data: [] };
        }

        // Estatísticas macro (inflação, escassez e preço base por raridade) com cache de 60s no Redis.
        // Import dinâmico para evitar ciclo CharacterService <-> MarketInvestmentService.
        const { MarketInvestmentService } = await import('./MarketInvestmentService.js');
        const marketService = new MarketInvestmentService(this.prisma, this, this.redis);
        const macro = await marketService.getMacroStats();

        // Condições de filtro em SQL puro (mesmo vocabulário da ordenação aleatória),
        // sempre qualificadas com o alias `c` da tabela characters.
        const conditions: string[] = [];
        const values: any[] = [];
        let paramIdx = 1;

        if (filter.status === 'inactive' || filter.isActive === false) {
          conditions.push(`c."isActive" = false`);
        } else if (filter.status !== 'all') {
          conditions.push(`c."isActive" = true`);
        }
        if (filter.rarity) {
          conditions.push(`c."baseRarity" = $${paramIdx}::"Rarity"`);
          values.push(filter.rarity);
          paramIdx++;
        }
        if (filter.gender) {
          conditions.push(`c."gender" = $${paramIdx}::"Gender"`);
          values.push(filter.gender);
          paramIdx++;
        }
        if (filter.maritalStatus === 'single') {
          conditions.push(`NOT EXISTS (SELECT 1 FROM harem_entries h WHERE h."characterId" = c.id)`);
        } else if (filter.maritalStatus === 'married') {
          conditions.push(`EXISTS (SELECT 1 FROM harem_entries h WHERE h."characterId" = c.id)`);
        }
        if (filter.wishlistUserId && filter.wishlistFilter === 'in') {
          conditions.push(`EXISTS (SELECT 1 FROM wishlist_entries w WHERE w."characterId" = c.id AND w."userId" = $${paramIdx})`);
          values.push(filter.wishlistUserId);
          paramIdx++;
        } else if (filter.wishlistUserId && filter.wishlistFilter === 'out') {
          conditions.push(`NOT EXISTS (SELECT 1 FROM wishlist_entries w WHERE w."characterId" = c.id AND w."userId" = $${paramIdx})`);
          values.push(filter.wishlistUserId);
          paramIdx++;
        }
        if (filter.series) {
          conditions.push(`(c."series" ILIKE $${paramIdx} OR (cardinality(c."other_series") > 0 AND EXISTS (SELECT 1 FROM unnest(c."other_series") AS os WHERE os ILIKE $${paramIdx})))`);
          values.push(`%${filter.series}%`);
          paramIdx++;
        }
        if (filter.tag) {
          conditions.push(`$${paramIdx} = ANY(c."tags")`);
          values.push(filter.tag);
          paramIdx++;
        }
        if (filter.search) {
          const terms = filter.search.trim().split(/\s+/).filter(Boolean);
          for (const term of terms) {
            conditions.push(`(c."name" ILIKE $${paramIdx} OR c."series" ILIKE $${paramIdx} OR c."id" ILIKE $${paramIdx} OR (cardinality(c."other_series") > 0 AND EXISTS (SELECT 1 FROM unnest(c."other_series") AS os WHERE os ILIKE $${paramIdx})))`);
            values.push(`%${term}%`);
            paramIdx++;
          }
        }

        const baseWhereSql = conditions.length > 0 ? conditions.join(' AND ') : '1=1';

        // Rank global por raridade sobre todos os ativos não míticos (preço é atributo do personagem,
        // então a posição não depende dos filtros da listagem) e filtro aplicado sobre o resultado.
        const rows = await this.prisma.$queryRawUnsafe<
          { id: string; baseRarity: Rarity; pos: bigint | number; total: bigint | number }[]
        >(
          `WITH ranked AS (
             SELECT c.id, c."baseRarity",
               ROW_NUMBER() OVER (
                 PARTITION BY c."baseRarity"
                 ORDER BY (c."rank" IS NULL), c."rank", c."popularityScore" DESC, c."claimCount" DESC, c.id
               ) AS pos,
               COUNT(*) OVER (PARTITION BY c."baseRarity") AS total
             FROM characters c
             WHERE c."isActive" = true AND c.is_mythic = false
           )
           SELECT r.id, r."baseRarity", r.pos, r.total
           FROM ranked r
           JOIN characters c ON c.id = r.id
           WHERE ${baseWhereSql}`,
          ...values
        );

        const priced = this.priceRankedRows(rows, macro);

        priced.sort((a, b) => {
          const diff = direction === 'asc' ? a.marketPrice - b.marketPrice : b.marketPrice - a.marketPrice;
          if (diff !== 0) return diff;
          if (a.pos !== b.pos) return a.pos - b.pos;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });

        const total = priced.length;
        const totalPages = Math.ceil(total / limit);
        const skip = (page - 1) * limit;
        const pageItems = priced.slice(skip, skip + limit);
        const pageIds = pageItems.map((p) => p.id);

        setAttrs({
          'waifu.character.result_count': total,
          'waifu.character.page_count': pageIds.length,
        });

        if (pageIds.length === 0) {
          return { total, page, limit, totalPages, data: [] };
        }

        const priceById = new Map(pageItems.map((p) => [p.id, p.marketPrice]));

        const characters = await this.prisma.character.findMany({
          where: { id: { in: pageIds } },
          include: {
            _count: { select: { wishlists: true } },
            creatorUser: { select: { id: true, publicId: true, name: true } },
            haremEntries: {
              take: 1,
              include: {
                user: { select: { id: true, publicId: true, name: true, platform: true } },
              },
            },
          },
        });

        const charMap = new Map(characters.map((c) => [c.id, c]));
        const ordered = pageIds.map((id) => charMap.get(id)).filter(Boolean);

        return {
          total,
          page,
          limit,
          totalPages,
          data: ordered.map((c: any) => ({
            ...this.serializeListedCharacter(c, isTrusted),
            marketPrice: priceById.get(c.id) ?? null,
          })),
        };
      }
    );
  }

  /**
   * Calcula o preço de mercado (fórmula da cotação, sem ajustes de dono/chaves) para
   * linhas já rankeadas por raridade. Compartilhado pela ordenação por preço do
   * catálogo e pelo mapa de preços do harém.
   */
  private priceRankedRows(
    rows: { id: string; baseRarity: Rarity; pos: bigint | number; total: bigint | number }[],
    macro: MacroStats
  ): { id: string; marketPrice: number; rankMultiplier: number; pos: number }[] {
    return rows.map((r) => {
      const rarityInfo = macro.rarityStats[r.baseRarity];
      const pos = Number(r.pos);
      const rankMultiplier = calculateRankMultiplier(pos, Number(r.total));
      const marketPrice = rarityInfo
        ? calculateCharacterSharePricing({
            baseRarity: r.baseRarity,
            baseDynamicPrice: rarityInfo.dynamicPrice,
            scarcityMultiplier: rarityInfo.scarcityMultiplier,
            inflationMultiplier: macro.inflationMultiplier,
            rankMultiplier,
            isOwner: false,
            currentKeys: 0,
            haremExtraKeys: 0,
          }).dynamicPrice
        : 0;
      return { id: r.id, marketPrice, rankMultiplier, pos };
    });
  }

  /**
   * Mapa de cotação de mercado + rankMultiplier + inflação de todos os personagens
   * ativos não míticos. Usado por getMarketPriceMap() e pela rota de preços do harém
   * (que também calcula o valor líquido de divórcio de cada personagem do dono).
   *
   * Utiliza cache em memória escopado por PrismaClient (TTL 60s, alinhado ao getMacroStats)
   * + deduplicação single-flight + invalidação automática quando um requiredId recém-criado
   * ainda não consta no snapshot.
   */
  private async computeMarketPricingMetaMap(): Promise<MarketPricingMetaResult> {
    const { MarketInvestmentService } = await import('./MarketInvestmentService.js');
    const marketService = new MarketInvestmentService(this.prisma, this, this.redis);
    const macro = await marketService.getMacroStats();

    const rows = await this.prisma.$queryRawUnsafe<
      { id: string; baseRarity: Rarity; pos: bigint | number; total: bigint | number }[]
    >(
      `WITH ranked AS (
         SELECT c.id, c."baseRarity",
           ROW_NUMBER() OVER (
             PARTITION BY c."baseRarity"
             ORDER BY (c."rank" IS NULL), c."rank", c."popularityScore" DESC, c."claimCount" DESC, c.id
           ) AS pos,
           COUNT(*) OVER (PARTITION BY c."baseRarity") AS total
         FROM characters c
         WHERE c."isActive" = true AND c.is_mythic = false
       )
       SELECT id, "baseRarity", pos, total FROM ranked`
    );

    const byId = new Map<string, MarketPricingMetaEntry>();
    for (const priced of this.priceRankedRows(rows, macro)) {
      byId.set(priced.id, { marketPrice: priced.marketPrice, rankMultiplier: priced.rankMultiplier });
    }
    return { inflationMultiplier: macro.inflationMultiplier, byId };
  }

  async getMarketPricingMetaMap(options?: {
    requiredIds?: Iterable<string>;
    forceRefresh?: boolean;
  }): Promise<MarketPricingMetaResult> {
    return withBusinessSpan('character market price map', {}, async () => {
      const hasClientKey = Boolean(this.prisma && typeof this.prisma === 'object');
      if (!hasClientKey) {
        const fresh = await this.computeMarketPricingMetaMap();
        setAttrs({ 'waifu.character.result_count': fresh.byId.size, 'waifu.pricing_map.cache': 'bypass' });
        return fresh;
      }

      const state = getPricingCacheState(this.prisma as unknown as object);
      const now = Date.now();
      const reqIds = options?.requiredIds ? Array.from(options.requiredIds).filter(Boolean) : [];

      const hasUnseenRequiredId = (val: MarketPricingMetaResult) =>
        reqIds.some((id) => !val.byId.has(id) && !state.checkedMissingIds.has(id));

      const triggerRefresh = () => {
        if (!state.inFlight) {
          state.inFlight = this.computeMarketPricingMetaMap()
            .then((fresh) => {
              state.value = fresh;
              state.expiresAt = Date.now() + MARKET_PRICING_CACHE_TTL_MS;
              state.checkedMissingIds.clear();
              for (const id of reqIds) {
                if (!fresh.byId.has(id)) state.checkedMissingIds.add(id);
              }
              return fresh;
            })
            .finally(() => {
              state.inFlight = null;
            });
        }
        return state.inFlight;
      };

      if (!options?.forceRefresh && state.value) {
        const needsMissingCheck = hasUnseenRequiredId(state.value);
        if (!needsMissingCheck && now < state.expiresAt) {
          setAttrs({ 'waifu.character.result_count': state.value.byId.size, 'waifu.pricing_map.cache': 'hit' });
          return state.value;
        }
        if (!needsMissingCheck && now >= state.expiresAt) {
          // Stale-while-revalidate: dispara refresh único em background e responde sem travar a requisição
          triggerRefresh().catch(() => {});
          setAttrs({ 'waifu.character.result_count': state.value.byId.size, 'waifu.pricing_map.cache': 'stale_hit' });
          return state.value;
        }
      }

      const wasCoalesced = Boolean(state.inFlight);
      const result = await triggerRefresh();
      for (const id of reqIds) {
        if (!result.byId.has(id)) state.checkedMissingIds.add(id);
      }
      setAttrs({
        'waifu.character.result_count': result.byId.size,
        'waifu.pricing_map.cache': wasCoalesced ? 'coalesced' : 'miss',
      });
      return result;
    });
  }

  /**
   * Mapa de preço de mercado (cotação dinâmica) de todos os personagens ativos
   * não míticos: characterId → preço. Mesma fórmula da ordenação por preço do
   * catálogo e do GET /market/quote/:characterId (preço base da raridade ×
   * inflação × escassez × multiplicador de rank), sem ajustes de dono ou chaves.
   * Míticos ficam fora do mapa (não têm cotação de mercado).
   */
  async getMarketPriceMap(): Promise<Map<string, number>> {
    const { byId } = await this.getMarketPricingMetaMap();
    const map = new Map<string, number>();
    for (const [id, meta] of byId) {
      map.set(id, meta.marketPrice);
    }
    return map;
  }

  /**
   * Valor de referência de divórcio do personagem com 1 chave (público: não
   * usa as chaves do dono atual). A 100%, sem soft limit diário. Retorna
   * `null` para míticos e quando o cálculo falha — a página/popup apenas
   * omitem a linha.
   */
  async getReferenceDivorcePrice(
    character: { id: string; baseRarity: Rarity; rarityRank?: number | null; isMythic?: boolean; isActive?: boolean; rank?: number | null; popularityScore?: number | null; claimCount?: number | null },
    inflationMultiplier?: number
  ): Promise<number | null> {
    try {
      if (!character || character.isMythic || character.isActive === false) {
        return null;
      }

      // 1. Se o mapa global de pricing já estiver quente em memória, reutiliza em O(1) sem tocar no banco
      const cachedState = this.prisma && typeof this.prisma === 'object'
        ? pricingMetaCacheByClient.get(this.prisma as unknown as object)
        : undefined;
      const cachedMeta = cachedState?.value?.byId.get(character.id);
      if (cachedMeta && cachedState?.value) {
        const effectiveInflation =
          typeof inflationMultiplier === 'number' && inflationMultiplier > 0
            ? inflationMultiplier
            : cachedState.value.inflationMultiplier || 1.0;
        return calculateReferenceDivorcePrice(character.baseRarity, 1, {
          rankMultiplier: cachedMeta.rankMultiplier,
          inflationMultiplier: effectiveInflation,
        });
      }

      let inflation = inflationMultiplier;
      let macroRarityTotal: number | null = null;
      if (typeof inflation !== 'number' || inflation <= 0) {
        const { MarketInvestmentService } = await import('./MarketInvestmentService.js');
        const marketService = new MarketInvestmentService(this.prisma, this, this.redis);
        const macro = await marketService.getMacroStats();
        inflation = macro.inflationMultiplier || 1.0;
        macroRarityTotal = macro.rarityStats?.[character.baseRarity]?.total ?? null;
      }

      // 2. Se o personagem já traz rarityRank pré-computado, evita o scan duplo de ordenação
      let rankMultiplier = 1.0;
      const precomputedPos = typeof character.rarityRank === 'number' && character.rarityRank >= 1 ? character.rarityRank : null;
      if (precomputedPos !== null) {
        let total = macroRarityTotal;
        if (!total && typeof this.prisma?.character?.count === 'function') {
          try {
            total = await this.prisma.character.count({ where: { baseRarity: character.baseRarity, isActive: true } });
          } catch {
            total = null;
          }
        }
        if (total && total > 0) {
          rankMultiplier = calculateRankMultiplier(precomputedPos, total);
        }
      } else if (typeof this.prisma?.character?.count === 'function') {
        // 3. Fallback exato para personagens sem rarityRank (ex.: recém-criados ou testes unitários com mock)
        try {
          const targetRank = character.rank ?? null;
          const pop = character.popularityScore ?? 0;
          const claim = character.claimCount ?? 0;
          const rankBefore = targetRank === null ? { rank: { not: null } } : { rank: { lt: targetRank } };
          const rankEqual = targetRank === null ? { rank: null } : { rank: targetRank };
          const [better, total] = await Promise.all([
            this.prisma.character.count({
              where: {
                baseRarity: character.baseRarity,
                isActive: true,
                OR: [
                  rankBefore,
                  {
                    AND: [
                      rankEqual,
                      {
                        OR: [
                          { popularityScore: { gt: pop } },
                          { popularityScore: pop, claimCount: { gt: claim } },
                          { popularityScore: pop, claimCount: claim, id: { lt: character.id } },
                        ],
                      },
                    ],
                  },
                ],
              },
            }),
            this.prisma.character.count({ where: { baseRarity: character.baseRarity, isActive: true } }),
          ]);
          rankMultiplier = calculateRankMultiplier(better + 1, total);
        } catch {
          rankMultiplier = 1.0;
        }
      }
      return calculateReferenceDivorcePrice(character.baseRarity, 1, {
        rankMultiplier,
        inflationMultiplier: inflation,
      });
    } catch {
      return null;
    }
  }

  async getCharacterById(characterId: string, isTrusted = true) {
    const trimmed = characterId.trim();
    const slug = slugify(trimmed);

    const includeOptions = {
      creatorUser: {
        select: { id: true, publicId: true, name: true, platform: true },
      },
      haremEntries: {
        select: {
          keys: true,
          marriedAt: true,
          claimedInGroup: true,
          user: {
            select: { id: true, publicId: true, name: true, platform: true },
          },
        },
      },
      _count: {
        select: {
          haremEntries: true,
          wishlists: true,
          soulmates: true,
        },
      },
    };

    // 1. Prioridade máxima: busca por ID exato (chave primária)
    let character = await this.prisma.character.findUnique({
      where: { id: trimmed },
      include: includeOptions,
    });

    // 2. Busca por slug exato (quando diferente do ID informado)
    if (!character && slug && slug !== trimmed) {
      character = await this.prisma.character.findUnique({
        where: { id: slug },
        include: includeOptions,
      });
    }

    // 3. Se for numérico e não encontrou por ID/slug exato, busca por ID numérico único
    if (!character && /^\d+$/.test(trimmed)) {
      const numId = parseInt(trimmed, 10);
      if (numId > 0) {
        character = await this.prisma.character.findUnique({
          where: { numericId: numId },
          include: includeOptions,
        });
      }
    }

    // 3. Fallback: Busca por nome exato (prioriza ativos e mais populares)
    if (!character) {
      character = await this.prisma.character.findFirst({
        where: {
          name: { equals: trimmed, mode: 'insensitive' },
          isActive: true,
        },
        include: includeOptions,
        orderBy: [
          { claimCount: 'desc' },
          { popularityScore: 'desc' },
        ],
      });
    }

    // 4. Fallback final por nome (mesmo inativo)
    if (!character) {
      character = await this.prisma.character.findFirst({
        where: {
          name: { equals: trimmed, mode: 'insensitive' },
        },
        include: includeOptions,
        orderBy: [
          { claimCount: 'desc' },
          { popularityScore: 'desc' },
        ],
      });
    }

    if (!character) return null;

    const rawOwner = character.haremEntries[0]?.user ?? null;
    let owner: any = null;
    if (rawOwner) {
      owner = isTrusted
        ? rawOwner
        : { name: rawOwner.name, publicId: rawOwner.publicId };
    }

    const { haremEntries, creatorUser, ...charRest } = character;

    const creator = creatorUser
      ? {
          id: isTrusted ? creatorUser.id : undefined,
          name: creatorUser.name,
          publicId: creatorUser.publicId,
        }
      : null;

    const hasActiveHarem = character.haremEntries.length > 0;
    const hasClaimCount = character.claimCount > 0;
    const hasSoulmates = (character._count?.soulmates ?? 0) > 0;
    const isSoulmate = hasSoulmates || (character.haremEntries[0]?.keys ?? 0) >= (config.SOULMATE_KEYS_REQUIRED ?? 10);

    let wasEverMarried = hasActiveHarem || hasClaimCount || hasSoulmates;
    if (!wasEverMarried) {
      if (typeof this.prisma?.$queryRaw === 'function') {
        const rows = await this.prisma.$queryRaw<{ id: string }[]>`
          SELECT id
          FROM kakera_transactions
          WHERE reason = 'DIVORCE'::"KakeraReason"
            AND (metadata->>'characterId') = ${character.id}
          LIMIT 1
        `;
        if (Array.isArray(rows) && rows.length > 0) wasEverMarried = true;
      } else {
        const divorceTx = await this.prisma.kakeraTransaction.findFirst({
          where: {
            reason: 'DIVORCE',
            metadata: { path: ['characterId'], equals: character.id },
          },
          select: { id: true },
        });
        if (divorceTx) wasEverMarried = true;
      }
    }

    const divorcePrice = await this.getReferenceDivorcePrice(character).catch(() => null);

    return {
      ...charRest,
      tags: stripMudaeRankTags(character.tags),
      imageUrl: this.getRandomImageUrl(character.id, character.imageUrls),
      imageUrls: character.imageUrls.map((img) => this.formatImageUrl(character.id, img)),
      isClaimed: !!rawOwner,
      isSoulmate,
      wasEverMarried,
      divorcePrice,
      divorcePriceKeys: 1,
      owner,
      creator,
      claimedInGroup: isTrusted ? (character.haremEntries[0]?.claimedInGroup ?? null) : null,
      marriedAt: character.haremEntries[0]?.marriedAt ?? null,
      wishlistCount: character._count?.wishlists ?? 0,
    };
  }

  /**
   * Retorna os segundos restantes até o próximo reset diário oficial (04:00 BRT / 07:00 UTC)
   */
  getSecondsUntilDailyReset(date: Date = new Date()): number {
    const resetHourUtc = config.DAILY_RESET_HOUR_UTC;
    const resetMinuteUtc = config.DAILY_RESET_MINUTE_UTC || 0;
    const todayReset = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), resetHourUtc, resetMinuteUtc, 0, 0)
    );

    let nextReset: Date;
    if (date.getTime() < todayReset.getTime()) {
      nextReset = todayReset;
    } else {
      nextReset = new Date(todayReset.getTime() + 24 * 60 * 60 * 1000);
    }

    return Math.max(1, Math.ceil((nextReset.getTime() - date.getTime()) / 1000));
  }

  /**
   * Calcula o score de popularidade unificado da waifu:
   * Score = (likes * 10) + (wishlists * 5) + (casado * 5) + (favorita * 5) + (chaves * 2)
   *       + (claimCount * 2) + (negociacoesLoja * 15) + (cobicas * 4) + (cotasInvestidas * 3) + bonusMudae
   */
  calculatePopularityScore(char: {
    likeCount?: number;
    wishlistCount?: number;
    isClaimed?: boolean;
    isFavorite?: boolean;
    keys?: number;
    claimCount?: number;
    marketTradesCount?: number;
    covetsCount?: number;
    investmentShares?: number;
    rank?: number | null;
  }): number {
    const likesScore = (char.likeCount || 0) * POPULARITY_SCORE_WEIGHTS.LIKE;
    const wishScore = (char.wishlistCount || 0) * POPULARITY_SCORE_WEIGHTS.WISHLIST;
    const claimScore = char.isClaimed ? POPULARITY_SCORE_WEIGHTS.CLAIMED : 0;
    const favoriteScore = char.isFavorite ? POPULARITY_SCORE_WEIGHTS.FAVORITE : 0;
    const keysScore = (char.keys || 0) * POPULARITY_SCORE_WEIGHTS.KEY;
    const claimHistoryScore = (char.claimCount || 0) * POPULARITY_SCORE_WEIGHTS.CLAIM_HISTORY;
    const marketTradesScore = (char.marketTradesCount || 0) * POPULARITY_SCORE_WEIGHTS.MARKET_TRADE;
    const covetsScore = (char.covetsCount || 0) * POPULARITY_SCORE_WEIGHTS.COVET;
    const investmentsScore = (char.investmentShares || 0) * POPULARITY_SCORE_WEIGHTS.INVESTMENT_SHARE;
    const mudaeBonus = char.rank && char.rank > 0 ? Math.max(0, Math.floor((10000 - char.rank) / 100)) : 0;
    return (
      likesScore +
      wishScore +
      claimScore +
      favoriteScore +
      keysScore +
      claimHistoryScore +
      marketTradesScore +
      covetsScore +
      investmentsScore +
      mudaeBonus
    );
  }

  /**
   * Recalcula pontualmente o popularityScore de um personagem
   */
  async updateCharacterScore(characterId: string): Promise<number> {
    const [char, completedListingsCount, offerTradeRows, investmentAgg] = await Promise.all([
      this.prisma.character.findUnique({
        where: { id: characterId },
        include: {
          haremEntries: {
            select: { id: true, keys: true, isFavorite: true },
          },
          _count: {
            select: { wishlists: true, covets: true },
          },
        },
      }),
      this.prisma.marketListing.count({
        where: { characterId, status: 'COMPLETED' },
      }),
      this.prisma.$queryRaw<{ cnt: bigint }[]>`
        SELECT COUNT(*)::bigint AS cnt
        FROM market_offers
        WHERE status = 'ACCEPTED'
          AND jsonb_typeof("offeredItems"->'waifuIds') = 'array'
          AND ("offeredItems"->'waifuIds') ? ${characterId}
      `,
      this.prisma.characterInvestment.aggregate({
        where: { characterId },
        _sum: { shares: true },
      }),
    ]);

    if (!char) return 0;

    const isClaimed = char.haremEntries.length > 0;
    const isFavorite = char.haremEntries.some((h) => h.isFavorite);
    const keys = char.haremEntries.reduce((acc, h) => acc + (h.keys || 0), 0);
    const wishlistCount = char._count?.wishlists || 0;
    const covetsCount = char._count?.covets || 0;
    const offeredTradesCount = Number(offerTradeRows?.[0]?.cnt ?? 0);
    const marketTradesCount = completedListingsCount + offeredTradesCount;
    const investmentShares = investmentAgg._sum.shares || 0;

    const score = this.calculatePopularityScore({
      likeCount: char.likeCount,
      wishlistCount,
      isClaimed,
      isFavorite,
      keys,
      claimCount: char.claimCount,
      marketTradesCount,
      covetsCount,
      investmentShares,
      rank: char.rank,
    });

    await this.prisma.character.update({
      where: { id: char.id },
      data: { popularityScore: score },
    });

    return score;
  }

  /**
   * Recalcula em lote as pontuações, o ranking global (waifuRank #1, #2, ...) e o ranking por raridade (rarity_rank)
   * de todas as waifus ativas.
   */
  async recalculateAllWaifuRanks(): Promise<number> {
    return withBusinessSpan('rank recalculate', {}, async () => {
      const result = await this.prisma.$executeRaw`
        WITH listing_trades AS (
          SELECT "characterId" AS char_id, COUNT(*)::integer AS cnt
          FROM market_listings
          WHERE status = 'COMPLETED'
          GROUP BY "characterId"
        ),
        offer_trades AS (
          SELECT offered_id AS char_id, COUNT(*)::integer AS cnt
          FROM market_offers,
               LATERAL jsonb_array_elements_text("offeredItems"->'waifuIds') AS offered_id
          WHERE status = 'ACCEPTED'
            AND jsonb_typeof("offeredItems"->'waifuIds') = 'array'
          GROUP BY offered_id
        ),
        covet_counts AS (
          SELECT "character_id" AS char_id, COUNT(*)::integer AS cnt
          FROM character_covets
          GROUP BY "character_id"
        ),
        investment_totals AS (
          SELECT "characterId" AS char_id, COALESCE(SUM(shares), 0)::integer AS total_shares
          FROM character_investments
          GROUP BY "characterId"
        ),
        char_metrics AS (
          SELECT
            c.id,
            c."baseRarity",
            c."likeCount",
            c."claimCount",
            c.rank,
            COALESCE(w.wish_cnt, 0) AS wish_cnt,
            CASE WHEN h.char_id IS NOT NULL THEN 1 ELSE 0 END AS is_claimed,
            COALESCE(h.is_fav, 0) AS is_fav,
            COALESCE(h.total_keys, 0) AS total_keys,
            COALESCE(lt.cnt, 0) + COALESCE(ot.cnt, 0) AS market_trades_cnt,
            COALESCE(cv.cnt, 0) AS covet_cnt,
            COALESCE(inv.total_shares, 0) AS invest_shares
          FROM characters c
          LEFT JOIN (
            SELECT "characterId", COUNT(*) AS wish_cnt FROM wishlist_entries GROUP BY "characterId"
          ) w ON w."characterId" = c.id
          LEFT JOIN (
            SELECT
              "characterId" AS char_id,
              MAX(CASE WHEN "isFavorite" = true THEN 1 ELSE 0 END) AS is_fav,
              SUM(COALESCE("keys", 0)) AS total_keys
            FROM harem_entries
            GROUP BY "characterId"
          ) h ON h.char_id = c.id
          LEFT JOIN listing_trades lt ON lt.char_id = c.id
          LEFT JOIN offer_trades ot ON ot.char_id = c.id
          LEFT JOIN covet_counts cv ON cv.char_id = c.id
          LEFT JOIN investment_totals inv ON inv.char_id = c.id
          WHERE c."isActive" = true
        ),
        calculated_scores AS (
          SELECT
            id,
            (
              ("likeCount" * 10) +
              (wish_cnt * 5) +
              (is_claimed * 5) +
              (is_fav * 5) +
              (total_keys * 2) +
              ("claimCount" * 2) +
              (market_trades_cnt * 15) +
              (covet_cnt * 4) +
              (invest_shares * 3) +
              CASE
                WHEN rank IS NOT NULL AND rank > 0 AND rank < 10000 THEN FLOOR((10000 - rank) / 100)
                ELSE 0
              END
            )::integer AS score
          FROM char_metrics
        ),
        ranked AS (
          SELECT
            cs.id,
            cs.score,
            ROW_NUMBER() OVER (
              ORDER BY cs.score DESC, c.rank ASC NULLS LAST, c."claimCount" DESC, c."likeCount" DESC, c.name ASC
            ) AS r,
            ROW_NUMBER() OVER (
              PARTITION BY c."baseRarity"
              ORDER BY c.rank ASC NULLS LAST, cs.score DESC, c."claimCount" DESC, c.id ASC
            ) AS rr
          FROM calculated_scores cs
          JOIN characters c ON c.id = cs.id
        )
        UPDATE characters
        SET
          "popularityScore" = ranked.score,
          "waifuRank" = ranked.r,
          "rarity_rank" = ranked.rr
        FROM ranked
        WHERE characters.id = ranked.id;
      `;
      const updated = Number(result);
      this.invalidatePricingCache();
      setAttrs({ 'waifu.rank.updated_count': updated });
      return updated;
    });
  }

  /**
   * Registra like no personagem respeitando três camadas:
   * 1. Cooldown diário por conta+personagem (1 like por dia até as 04:00);
   * 2. Teto definitivo por conta+personagem (MAX_LIKES_PER_USER_PER_CHARACTER likes
   *    reais no total, sem expiração) para manter os likes orgânicos;
   * 3. Teto silencioso global por IP (máximo de MAX_LIKES_PER_IP likes reais no total por IP).
   * As camadas 2 e 3 ignoram o like silenciosamente no banco, mas devolvem resposta
   * normal para a interface parecer que o like foi computado.
   */
  async likeCharacter(userId: string, characterId: string, clientIp?: string) {
    return withBusinessSpan(
      'character like',
      { 'waifu.user.id': userIdAttr(userId) },
      async () => {
        const character = await this.findCharacter(characterId);

        if (!character) {
          throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
        }

        const cooldownKey = `cooldown:like:${userId}:${character.id}`;
        if (this.redis) {
          const ttl = await this.redis.ttl(cooldownKey);
          if (ttl > 0) {
            const hours = Math.floor(ttl / 3600);
            const minutes = Math.floor((ttl % 3600) / 60);
            const timeStr = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
            throw new DomainError(
              'LIKE_ALREADY_GIVEN_TODAY',
              `Você já curtiu ${character.name} hoje! Novo like disponível em ${timeStr} (às 04:00).`,
              429
            );
          }
        }

        const normalizedIp = clientIp ? clientIp.trim().replace(/^::ffff:/i, '').toLowerCase() : '';
        if (normalizedIp && this.redis) {
          const ipHash = createHash('sha256').update(normalizedIp).digest('hex').slice(0, 24);
          const ipKey = `ratelimit:like:ip:${ipHash}`;
          const ipCount = await this.redis.incr(ipKey);

          if (ipCount > MAX_LIKES_PER_IP) {
            // Limite global por IP atingido: ignora silenciosamente no banco, mas marca cooldown e
            // devolve resposta normal para a interface parecer que o like foi computado.
            const ttl = this.getSecondsUntilDailyReset();
            await this.redis.set(cooldownKey, '1', 'EX', ttl);
            setAttrs({ 'waifu.like.shadow_ignored': true });
            return {
              ...character,
              likeCount: character.likeCount + 1,
            };
          }
        }

        // Teto definitivo por conta+personagem: além do 1 like/dia, cada conta só
        // contribui com MAX_LIKES_PER_USER_PER_CHARACTER likes reais em cada personagem.
        if (this.redis) {
          const accountKey = `likes:lifetime:${userId}:${character.id}`;
          const accountCount = await this.redis.incr(accountKey);
          if (accountCount > MAX_LIKES_PER_USER_PER_CHARACTER) {
            const ttl = this.getSecondsUntilDailyReset();
            await this.redis.set(cooldownKey, '1', 'EX', ttl);
            setAttrs({ 'waifu.like.shadow_ignored': true, 'waifu.like.account_capped': true });
            return {
              ...character,
              likeCount: character.likeCount + 1,
            };
          }
        }

        setAttrs({ 'waifu.like.shadow_ignored': false, 'waifu.like.account_capped': false });

        const updated = await this.prisma.character.update({
          where: { id: character.id },
          data: {
            likeCount: { increment: 1 },
          },
        });

        if (this.redis) {
          const ttl = this.getSecondsUntilDailyReset();
          await this.redis.set(cooldownKey, '1', 'EX', ttl);
        }

        // Atualiza o score de popularidade imediatamente
        await this.updateCharacterScore(character.id);

        return updated;
      }
    );
  }

  async toggleActive(characterId: string, isActive: boolean) {
    const character = await this.findCharacter(characterId);
    if (!character) throw new Error('CHARACTER_NOT_FOUND');

    const updated = await this.prisma.character.update({
      where: { id: character.id },
      data: { isActive },
    });
    this.invalidatePricingCache();
    return updated;
  }

  async upsertCharacter(char: ManifestCharacter) {
    const updated = await this.prisma.character.upsert({
      where: { id: char.id },
      create: {
        id: char.id,
        name: char.name,
        series: char.series,
        description: char.description,
        gender: char.gender,
        baseRarity: char.baseRarity,
        tags: char.tags,
        imageUrls: char.images,
      },
      update: {
        name: char.name,
        series: char.series,
        description: char.description,
        gender: char.gender,
        baseRarity: char.baseRarity,
        tags: char.tags,
        imageUrls: char.images,
      },
    });
    this.invalidatePricingCache();
    return updated;
  }

  async getStats(userId?: string) {
    if (!userId && this.redis) {
      const cached = await this.redis.get('cache:character_stats');
      if (cached) {
        try {
          return JSON.parse(cached);
        } catch (_) {}
      }
    }

    const [rarityGroups, genderGroups, totalActive] = await Promise.all([
      this.prisma.character.groupBy({
        by: ['baseRarity'],
        where: { isActive: true },
        _count: { _all: true },
      }),
      this.prisma.character.groupBy({
        by: ['gender'],
        where: { isActive: true },
        _count: { _all: true },
      }),
      this.prisma.character.count({ where: { isActive: true } }),
    ]);

    const rarities: Rarity[] = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];
    const rarityCounts: Record<string, number> = {
      COMMON: 0,
      UNCOMMON: 0,
      RARE: 0,
      EPIC: 0,
      LEGENDARY: 0,
    };
    for (const rg of rarityGroups) {
      rarityCounts[rg.baseRarity] = rg._count._all;
    }

    const genderCounts: Record<string, number> = {
      FEMALE: 0,
      MALE: 0,
      OTHER: 0,
    };
    for (const gg of genderGroups) {
      genderCounts[gg.gender] = gg._count._all;
    }

    let totalWeight = 0;
    for (const r of rarities) {
      totalWeight += rarityCounts[r] * (RARITY_BASE_WEIGHTS[r] ?? 100);
    }

    const breakdown = rarities.map((r) => {
      const count = rarityCounts[r];
      const baseWeight = RARITY_BASE_WEIGHTS[r] ?? 100;
      const categoryWeight = count * baseWeight;
      const categoryChance = totalWeight > 0 ? (categoryWeight / totalWeight) * 100 : 0;
      const singleBaseChance = totalWeight > 0 ? (baseWeight / totalWeight) * 100 : 0;
      const singleWishChance = totalWeight > 0 ? (Math.round(baseWeight * 1.5) / totalWeight) * 100 : 0;
      const singleStarWishChance = totalWeight > 0 ? (Math.round(baseWeight * 2.0) / totalWeight) * 100 : 0;

      return {
        rarity: r,
        count,
        percentOfTotal: totalActive > 0 ? (count / totalActive) * 100 : 0,
        baseWeight,
        categoryWeight,
        categoryChance,
        oneInX: categoryWeight > 0 ? Math.round(totalWeight / categoryWeight) : null,
        singleBaseChance,
        singleBaseOneInX: baseWeight > 0 ? Math.round(totalWeight / baseWeight) : null,
        singleWishChance,
        singleWishOneInX: baseWeight > 0 ? Math.round(totalWeight / Math.round(baseWeight * 1.5)) : null,
        singleStarWishChance,
        singleStarWishOneInX: baseWeight > 0 ? Math.round(totalWeight / Math.round(baseWeight * 2.0)) : null,
      };
    });

    let userWishlistStats = null;
    if (userId) {
      const userWishes = await this.prisma.wishlistEntry.findMany({
        where: { userId },
        include: { character: { select: { id: true, baseRarity: true, name: true } } },
      });

      let totalWishWeight = 0;
      for (const w of userWishes) {
        const baseW = RARITY_BASE_WEIGHTS[w.character.baseRarity] ?? 100;
        const multiplier = w.isStarWish ? 2.0 : 1.5;
        totalWishWeight += Math.max(1, Math.round(baseW * multiplier));
      }

      const anyWishChance = totalWeight > 0 ? (totalWishWeight / totalWeight) * 100 : 0;
      userWishlistStats = {
        count: userWishes.length,
        maxItems: config.WISHLIST_MAX_ITEMS,
        totalWishWeight,
        anyWishChance,
        oneInX: totalWishWeight > 0 ? Math.round(totalWeight / totalWishWeight) : null,
      };
    }

    const result = {
      totalCharacters: totalActive,
      totalWeight,
      wishlistMaxItems: config.WISHLIST_MAX_ITEMS,
      genderCounts,
      breakdown,
      userWishlistStats,
    };

    if (!userId && this.redis) {
      await this.redis.set('cache:character_stats', JSON.stringify(result), 'EX', 30);
    }

    return result;
  }
}
