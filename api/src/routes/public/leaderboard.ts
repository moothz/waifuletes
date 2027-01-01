import { FastifyPluginAsync } from 'fastify';
import { Prisma } from '@prisma/client';
import { CharacterService } from '../../services/CharacterService.js';
import { isTrustedRequest } from '../../plugins/auth.js';
import { config } from '../../config.js';
import { RANKING_BASE_POINTS, KEY_RANKING_BASE_FACTOR, SOULMATE_RANKING_BONUS_RATE } from '../../utils/rarityCalculator.js';
import { withBusinessSpan, withSpan, setAttrs } from '../../telemetry.js';

export const ZINTHOS_EARNED_CACHE_TTL_SECONDS = 900; // 15 minutos
export const ZINTHOS_EARNED_CACHE_KEY_PREFIX = 'cache:leaderboard:zinthos_earned';

/**
 * Início e fim do ciclo semanal vigente (segunda-feira no horário de reset
 * diário, UTC — mesmo critério de `CooldownService.getWeeklyCycleInfo()`).
 * O período `7d` do ranking de ganhos usa este corte, não uma janela móvel
 * de 7 dias, para que "Zinthos na Semana" reinicie junto com os demais
 * ciclos semanais do jogo.
 */
export const weeklyCycleBounds = (date: Date = new Date()): { currentCycleStart: Date; nextReset: Date } => {
  const resetHourUtc = config.DAILY_RESET_HOUR_UTC ?? 7;
  const resetMinuteUtc = config.DAILY_RESET_MINUTE_UTC || 0;
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  const mondayReset = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday, resetHourUtc, resetMinuteUtc, 0, 0),
  );
  if (date.getTime() < mondayReset.getTime()) {
    return { currentCycleStart: new Date(mondayReset.getTime() - 7 * 24 * 60 * 60 * 1000), nextReset: mondayReset };
  }
  return { currentCycleStart: mondayReset, nextReset: new Date(mondayReset.getTime() + 7 * 24 * 60 * 60 * 1000) };
};

type EarnedPeriod = '7d' | 'all';

interface EarnedLeaderboardRow {
  rank: number;
  id: string;
  publicId: string;
  name: string;
  platform: string;
  haremName: string | null;
  haremPrivate: boolean;
  totalEarned: number;
}

interface CachedEarnedPayload {
  cachedAt: string;
  rows: EarnedLeaderboardRow[];
}

export const publicLeaderboardRoutes: FastifyPluginAsync = async (fastify) => {
  const characterService = new CharacterService(fastify.prisma, fastify.redis);
  const inFlightEarned = new Map<EarnedPeriod, Promise<CachedEarnedPayload>>();

  fastify.get('/leaderboard/characters', {
    schema: {
      description: 'Ranking público de personagens mais populares por casamento e curtidas',
      tags: ['Rankings (Público)'],
      querystring: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        },
      },
    },
    handler: async (request, reply) => {
      const { limit = 10 } = request.query as { limit?: number };
      const parsedLimit = Math.min(50, Math.max(1, Number(limit)));
      const isTrusted = isTrustedRequest(request);

      const cacheKey = `cache:leaderboard:characters:${parsedLimit}`;
      const cached = await fastify.redis.get(cacheKey);

      let data;
      if (cached) {
        try {
          data = JSON.parse(cached);
        } catch (_) {}
      }

      if (!data) {
        const [topClaimed, topLiked] = await Promise.all([
          fastify.prisma.character.findMany({
            where: { isActive: true },
            take: parsedLimit,
            orderBy: [{ claimCount: 'desc' }, { likeCount: 'desc' }],
          }),
          fastify.prisma.character.findMany({
            where: { isActive: true },
            take: parsedLimit,
            orderBy: [{ likeCount: 'desc' }, { claimCount: 'desc' }],
          }),
        ]);

        data = {
          topClaimed: topClaimed.map((c) => ({
            ...c,
            imageUrl: characterService.getRandomImageUrl(c.id, c.imageUrls),
            imageUrls: c.imageUrls.map((img) => characterService.formatImageUrl(c.id, img)),
          })),
          topLiked: topLiked.map((c) => ({
            ...c,
            imageUrl: characterService.getRandomImageUrl(c.id, c.imageUrls),
            imageUrls: c.imageUrls.map((img) => characterService.formatImageUrl(c.id, img)),
          })),
        };

        await fastify.redis.set(cacheKey, JSON.stringify(data), 'EX', 30);
      }

      if (!isTrusted) {
        reply.header('Cache-Control', 'public, max-age=30');
      }

      return reply.send({
        success: true,
        data,
      });
    },
  });

  fastify.get('/leaderboard/users', {
    schema: {
      description: 'Ranking público de usuários por saldo de moeda Kakera e tamanho de harém',
      tags: ['Rankings (Público)'],
      querystring: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 500, default: 10 },
          search: { type: 'string', maxLength: 100 },
        },
      },
    },
    handler: async (request, reply) => {
      const { limit = 10, search } = request.query as { limit?: number; search?: string };
      const parsedLimit = Math.min(500, Math.max(1, Number(limit)));
      const cleanSearch = typeof search === 'string' ? search.trim() : '';
      const isTrusted = isTrustedRequest(request);

      const cacheKey = cleanSearch
        ? `cache:leaderboard:users:${parsedLimit}:${encodeURIComponent(cleanSearch.toLowerCase())}`
        : `cache:leaderboard:users:${parsedLimit}`;
      const cached = await fastify.redis.get(cacheKey);

      let topRich: any[] | null = null;
      if (cached) {
        try {
          topRich = JSON.parse(cached);
        } catch (_) {
          topRich = null;
        }
      }

      if (!topRich || topRich.length === 0) {
        const whereCondition: any = {
          NOT: [
            { id: 'test_web_user_1' },
            { name: { contains: 'Jogador Web Teste', mode: 'insensitive' } },
          ],
        };

        // Ordena a lista completa antes de filtrar/cortar: o `rank` precisa ser
        // a posição global (por kakera), não a posição entre os correspondidos
        // à busca — senão todo jogador buscado vira "1º".
        const rankedCandidates = await fastify.prisma.user.findMany({
          where: whereCondition,
          orderBy: { kakera: 'desc' },
          select: {
            id: true,
            name: true,
            haremName: true,
            kakera: true,
          },
        });

        const lowerSearch = cleanSearch.toLowerCase();
        const ranked = rankedCandidates
          .map((u, idx) => ({ ...u, rank: idx + 1 }))
          .filter(
            (u) =>
              !lowerSearch ||
              u.name.toLowerCase().includes(lowerSearch) ||
              Boolean(u.haremName && u.haremName.toLowerCase().includes(lowerSearch)),
          )
          .slice(0, parsedLimit);

        if (ranked.length === 0) {
          topRich = [];
        } else {
          const detailed = await fastify.prisma.user.findMany({
            where: { id: { in: ranked.map((u) => u.id) } },
            select: {
              id: true,
              publicId: true,
              name: true,
              platform: true,
              kakera: true,
              haremName: true,
              haremPrivate: true,
              _count: {
                select: {
                  harem: true,
                  soulmates: true,
                },
              },
            },
          });
          const byId = new Map(detailed.map((u) => [u.id, u]));
          topRich = ranked.flatMap((u) => {
            const full = byId.get(u.id);
            return full ? [{ ...full, rank: u.rank }] : [];
          });
        }

        await fastify.redis.set(cacheKey, JSON.stringify(topRich), 'EX', cleanSearch ? 15 : 30);
      }

      // Proteção de PII: Em chamadas anônimas, remove completamente o 'id' (número/telefone do usuário)
      const sanitizedTopRich = topRich.map((u) => {
        if (isTrusted) {
          return u;
        }
        return {
          rank: u.rank,
          name: u.name,
          publicId: u.publicId,
          haremName: u.haremName,
          haremPrivate: Boolean(u.haremPrivate),
          platform: u.platform,
          kakera: u.kakera,
          _count: u._count,
        };
      });

      if (!isTrusted) {
        reply.header('Cache-Control', 'public, max-age=30');
      }

      return reply.send({
        success: true,
        data: {
          topRich: sanitizedTopRich,
        },
      });
    },
  });

  fastify.get('/leaderboard/harem', {
    schema: {
      description: 'Ranking público de jogadores por pontuação de coleção do Harém (raridade e laços)',
      tags: ['Rankings (Público)'],
      querystring: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 500, default: 10 },
          search: { type: 'string', maxLength: 100 },
          sort: { type: 'string', enum: ['count', 'points'], default: 'points' },
        },
      },
    },
    handler: async (request, reply) => {
      const { limit = 10, search, sort = 'points' } = request.query as {
        limit?: number;
        search?: string;
        sort?: string;
      };
      const parsedLimit = Math.min(500, Math.max(1, Number(limit)));
      const cleanSearch = typeof search === 'string' ? search.trim() : '';
      const sortBy = sort === 'count' ? 'count' : 'points';
      const isTrusted = isTrustedRequest(request);

      const cacheKey = cleanSearch
        ? `cache:leaderboard:harem:${sortBy}:${parsedLimit}:${encodeURIComponent(cleanSearch.toLowerCase())}`
        : `cache:leaderboard:harem:${sortBy}:${parsedLimit}`;
      const cached = await fastify.redis.get(cacheKey);

      let topHarem: any[] | null = null;
      if (cached) {
        try {
          topHarem = JSON.parse(cached);
        } catch (_) {
          topHarem = null;
        }
      }

      if (!topHarem || topHarem.length === 0) {
        // O filtro de busca e o LIMIT só entram DEPOIS do rank global: o
        // ROW_NUMBER é calculado sobre todos os haréns ordenados, senão todo
        // jogador buscado vira "1º".
        const rankedSearchFilter = cleanSearch
          ? Prisma.sql`WHERE LOWER(name) LIKE ${'%' + cleanSearch.toLowerCase() + '%'} OR LOWER(COALESCE("haremName", '')) LIKE ${'%' + cleanSearch.toLowerCase() + '%'}`
          : Prisma.empty;

        const maxKeys = config.SOULMATE_KEYS_REQUIRED ?? 10;
        const soulmateCond = Prisma.sql`(h.keys >= ${maxKeys}::int OR EXISTS (SELECT 1 FROM soulmates sm WHERE sm."userId" = h."userId" AND sm."characterId" = h."characterId"))`;
        topHarem = await fastify.prisma.$queryRaw`
          WITH user_harem_stats AS (
            SELECT 
              u.id,
              u."publicId",
              u.name,
              u.platform,
              u.harem_name as "haremName",
              u.harem_private as "haremPrivate",
              count(h.id)::int as "totalCharacters",
              count(h.id) FILTER (WHERE c.is_mythic IS NOT TRUE)::int as "totalMarriages",
              count(h.id) FILTER (WHERE c."baseRarity" = 'COMMON' AND c.is_mythic IS NOT TRUE)::int as "commonCount",
              count(h.id) FILTER (WHERE c."baseRarity" = 'UNCOMMON' AND c.is_mythic IS NOT TRUE)::int as "uncommonCount",
              count(h.id) FILTER (WHERE c."baseRarity" = 'RARE' AND c.is_mythic IS NOT TRUE)::int as "rareCount",
              count(h.id) FILTER (WHERE c."baseRarity" = 'EPIC' AND c.is_mythic IS NOT TRUE)::int as "epicCount",
              count(h.id) FILTER (WHERE c."baseRarity" = 'LEGENDARY' AND c.is_mythic IS NOT TRUE)::int as "legendaryCount",
              coalesce(sum(h.keys) FILTER (WHERE c.is_mythic IS NOT TRUE), 0)::int as "totalKeys",
              count(h.id) FILTER (WHERE c.is_mythic IS NOT TRUE AND ${soulmateCond})::int as "totalSoulmates",
              -- Chaves por raridade: cada chave além da 1ª vale base * KEY_RANKING_BASE_FACTOR;
              -- Soulmate ganha +SOULMATE_RANKING_BONUS_RATE sobre o personagem inteiro (base + chaves extras)
              coalesce(sum(
                (
                  (CASE WHEN ${soulmateCond} THEN ${maxKeys - 1}::int ELSE GREATEST(LEAST(h.keys, ${maxKeys}::int) - 1, 0) END)::numeric
                  * ${KEY_RANKING_BASE_FACTOR}::numeric
                  * (CASE WHEN ${soulmateCond} THEN ${1 + SOULMATE_RANKING_BONUS_RATE}::numeric ELSE 1::numeric END)
                  + (CASE WHEN ${soulmateCond} THEN ${SOULMATE_RANKING_BONUS_RATE}::numeric ELSE 0::numeric END)
                )
                * (CASE c."baseRarity"::text
                    WHEN 'LEGENDARY' THEN ${RANKING_BASE_POINTS.LEGENDARY}::int
                    WHEN 'EPIC' THEN ${RANKING_BASE_POINTS.EPIC}::int
                    WHEN 'RARE' THEN ${RANKING_BASE_POINTS.RARE}::int
                    WHEN 'UNCOMMON' THEN ${RANKING_BASE_POINTS.UNCOMMON}::int
                    WHEN 'COMMON' THEN ${RANKING_BASE_POINTS.COMMON}::int
                    ELSE 0
                  END)::numeric
              ) FILTER (WHERE c.is_mythic IS NOT TRUE), 0) as "keyPoints"
            FROM users u
            JOIN harem_entries h ON h."userId" = u.id
            JOIN characters c ON c.id = h."characterId"
            WHERE u.id != 'test_web_user_1' AND LOWER(u.name) NOT LIKE '%jogador web teste%'
            GROUP BY u.id, u."publicId", u.name, u.platform, u.harem_name, u.harem_private
          ),
          scored AS (
          SELECT 
            id,
            "publicId",
            name,
            platform,
            "haremName",
            "haremPrivate",
            "totalCharacters",
            "totalMarriages",
            "commonCount",
            "uncommonCount",
            "rareCount",
            "epicCount",
            "legendaryCount",
            "totalKeys",
            "totalSoulmates",
            (
              -- Comum com Diminishing Returns (até 200 @ 2pts, 201-600 @ 1pt, 601+ @ 0.5pt)
              LEAST("commonCount", 200) * 2 +
              GREATEST(0, LEAST("commonCount" - 200, 400)) * 1 +
              FLOOR(GREATEST(0, "commonCount" - 600) * 0.5)::int +

              -- Incomum com Diminishing Returns (até 150 @ 6pts, 151-400 @ 3pts, 401+ @ 1pt)
              LEAST("uncommonCount", 150) * 6 +
              GREATEST(0, LEAST("uncommonCount" - 150, 250)) * 3 +
              GREATEST(0, "uncommonCount" - 400) * 1 +

              -- Raro com Diminishing Returns (até 100 @ 20pts, 101-250 @ 10pts, 251+ @ 5pts)
              LEAST("rareCount", 100) * 20 +
              GREATEST(0, LEAST("rareCount" - 100, 150)) * 10 +
              GREATEST(0, "rareCount" - 250) * 5 +

              -- Épico com Diminishing Returns (até 50 @ 60pts, 51-100 @ 30pts, 101+ @ 15pts)
              LEAST("epicCount", 50) * 60 +
              GREATEST(0, LEAST("epicCount" - 50, 50)) * 30 +
              GREATEST(0, "epicCount" - 100) * 15 +

              -- Lendário SEM Diminishing Returns (200 pts integrais sempre)
              "legendaryCount" * 200 +

              -- Chaves por raridade (+15% no Soulmate)
              FLOOR("keyPoints")::int
            )::int as "collectionPoints"
          FROM user_harem_stats
          ),
          ranked AS (
            SELECT *,
              ROW_NUMBER() OVER (${
                sortBy === 'count'
                  ? Prisma.sql`ORDER BY "totalCharacters" DESC, "collectionPoints" DESC`
                  : Prisma.sql`ORDER BY "collectionPoints" DESC, "totalMarriages" DESC`
              })::int as rank
            FROM scored
          )
          SELECT *
          FROM ranked
          ${rankedSearchFilter}
          ORDER BY rank
          LIMIT ${parsedLimit}
        `;

        await fastify.redis.set(cacheKey, JSON.stringify(topHarem), 'EX', cleanSearch ? 15 : 30);
      }

      const sanitizedTopHarem = (topHarem || []).map((u: any) => {
        if (isTrusted) {
          return u;
        }
        const { id, platform, ...rest } = u;
        return {
          ...rest,
          haremPrivate: Boolean(u.haremPrivate),
        };
      });

      if (!isTrusted) {
        reply.header('Cache-Control', 'public, max-age=30');
      }

      return reply.send({
        success: true,
        data: {
          topHarem: sanitizedTopHarem,
        },
      });
    },
  });

  /**
   * Ranking público de Zinthos ganhos (ciclo semanal vigente ou histórico total da conta).
   * Critério de ganho: ganhos do jogo (DAILY_REWARD, ROLL_CRYSTAL, DIVORCE, EVENT_REWARD,
   * WISHLIST_BONUS, SOULMATE_BONUS, ADMIN_GRANT de donor_bonus/slots_prize/fishing_prize/report_removal_compensation).
   * Exclui: HOSTING_FEE_WAIFU (confisco), MARKET_REFUND (estorno de cotas), câmbio/saque bank_*,
   * bônus de registro/hub, compensações de dedup e edições manuais.
   * Também exclui MARKET_TRADE/MARKET_BUY: venda de mercado é giro (troca), não criação de
   * Zinthos — contar só o positivo bruto faria vendedor de alto volume liderar mesmo gastando
   * mais do que ganha, pois as compras nunca descontariam.
   * Resultado completo fica em cache no Redis por 15 minutos (900s); no período semanal o TTL
   * é limitado ao próximo reset, para o cache não atravessar a virada da semana. Buscas filtram sobre o cache.
   */
  const computeEarnedLeaderboard = async (period: EarnedPeriod): Promise<CachedEarnedPayload> => {
    const bounds = period === '7d' ? weeklyCycleBounds() : null;
    const cutoffDate = bounds?.currentCycleStart ?? null;
    const periodFilter = cutoffDate ? Prisma.sql`AND t."createdAt" >= ${cutoffDate}` : Prisma.empty;

    const rawRows = await withSpan(
      'leaderboard zinthos_earned.query',
      { attributes: { 'waifu.leaderboard.period': period } },
      () =>
        fastify.prisma.$queryRaw<
          Array<{
            id: string;
            publicId: string;
            name: string;
            platform: string;
            haremName: string | null;
            haremPrivate: boolean;
            totalEarned: bigint | number;
          }>
        >`
          SELECT
            u.id,
            u."publicId",
            u.name,
            u.platform::text AS platform,
            u.harem_name AS "haremName",
            u.harem_private AS "haremPrivate",
            SUM(t.amount)::bigint AS "totalEarned"
          FROM kakera_transactions t
          JOIN users u ON u.id = t."userId"
          WHERE t.amount > 0
            AND u.id != 'test_web_user_1'
            AND LOWER(u.name) NOT LIKE '%jogador web teste%'
            ${periodFilter}
            AND (
              t.reason IN (
                'DAILY_REWARD'::"KakeraReason",
                'ROLL_CRYSTAL'::"KakeraReason",
                'DIVORCE'::"KakeraReason",
                'EVENT_REWARD'::"KakeraReason",
                'WISHLIST_BONUS'::"KakeraReason",
                'SOULMATE_BONUS'::"KakeraReason"
              )
              OR (
                t.reason = 'ADMIN_GRANT'::"KakeraReason"
                AND lower(COALESCE(
                  NULLIF(CASE WHEN jsonb_typeof(t.metadata->'reason') = 'string' THEN t.metadata->>'reason' END, ''),
                  CASE WHEN jsonb_typeof(t.metadata->'source') = 'string' THEN t.metadata->>'source' END,
                  ''
                )) IN ('donor_bonus', 'slots_prize', 'fishing_prize', 'report_removal_compensation')
              )
            )
          GROUP BY u.id, u."publicId", u.name, u.platform, u.harem_name, u.harem_private
          HAVING SUM(t.amount) > 0
          ORDER BY "totalEarned" DESC, u.id ASC
        `,
    );

    const rows: EarnedLeaderboardRow[] = (rawRows || []).map((r, idx) => ({
      rank: idx + 1,
      id: r.id,
      publicId: r.publicId,
      name: r.name,
      platform: r.platform,
      haremName: r.haremName,
      haremPrivate: Boolean(r.haremPrivate),
      totalEarned: Number(r.totalEarned),
    }));

    const payload: CachedEarnedPayload = {
      cachedAt: new Date().toISOString(),
      rows,
    };

    const cacheKey = `${ZINTHOS_EARNED_CACHE_KEY_PREFIX}:${period}`;
    let ttl = rows.length > 0 ? ZINTHOS_EARNED_CACHE_TTL_SECONDS : 60;
    if (bounds) {
      // Não atravessar a virada da semana: o cache do ciclo anterior não pode
      // ser servido já no ciclo novo.
      ttl = Math.max(1, Math.min(ttl, Math.ceil((bounds.nextReset.getTime() - Date.now()) / 1000)));
    }
    await fastify.redis.set(cacheKey, JSON.stringify(payload), 'EX', ttl);
    return payload;
  };

  fastify.get('/leaderboard/zinthos-earned', {
    schema: {
      description: 'Ranking público de jogadores por total de Zinthos ganhos (ciclo semanal vigente ou histórico total, cache de 15min)',
      tags: ['Rankings (Público)'],
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          period: { type: 'string', enum: ['7d', 'all'], default: '7d' },
          limit: { type: 'integer', minimum: 1, maximum: 500, default: 25 },
          search: { type: 'string', maxLength: 100 },
        },
      },
    },
    handler: async (request, reply) => {
      const { period = '7d', limit = 25, search } = request.query as {
        period?: EarnedPeriod;
        limit?: number;
        search?: string;
      };
      const parsedPeriod: EarnedPeriod = period === 'all' ? 'all' : '7d';
      const parsedLimit = Math.min(500, Math.max(1, Number(limit)));
      const cleanSearch = typeof search === 'string' ? search.trim() : '';
      const isTrusted = isTrustedRequest(request);

      const result = await withBusinessSpan(
        'leaderboard zinthos_earned',
        {
          'waifu.leaderboard.period': parsedPeriod,
          'waifu.leaderboard.limit': parsedLimit,
          'waifu.leaderboard.searched': Boolean(cleanSearch),
        },
        async () => {
          const cacheKey = `${ZINTHOS_EARNED_CACHE_KEY_PREFIX}:${parsedPeriod}`;
          const cached = await fastify.redis.get(cacheKey);

          let payload: CachedEarnedPayload | null = null;
          if (cached) {
            try {
              const parsed = JSON.parse(cached);
              if (parsed && Array.isArray(parsed.rows)) {
                payload = parsed as CachedEarnedPayload;
              }
            } catch (_) {
              payload = null;
            }
          }

          const cacheHit = payload !== null;
          setAttrs({ 'waifu.leaderboard.cache': cacheHit ? 'hit' : 'miss' });

          if (!payload) {
            let pending = inFlightEarned.get(parsedPeriod);
            if (!pending) {
              pending = computeEarnedLeaderboard(parsedPeriod).finally(() => {
                inFlightEarned.delete(parsedPeriod);
              });
              inFlightEarned.set(parsedPeriod, pending);
            }
            payload = await pending;
          }

          const lowerSearch = cleanSearch.toLowerCase();
          const filtered = lowerSearch
            ? payload.rows.filter(
                (u) =>
                  u.name.toLowerCase().includes(lowerSearch) ||
                  Boolean(u.haremName && u.haremName.toLowerCase().includes(lowerSearch)),
              )
            : payload.rows;

          const sliced = filtered.slice(0, parsedLimit);

          const sanitizedTopEarned = sliced.map((u) => {
            if (isTrusted) {
              return u;
            }
            return {
              rank: u.rank,
              name: u.name,
              publicId: u.publicId,
              haremName: u.haremName,
              haremPrivate: Boolean(u.haremPrivate),
              totalEarned: u.totalEarned,
            };
          });

          setAttrs({ 'waifu.leaderboard.results': sanitizedTopEarned.length });

          return {
            period: parsedPeriod,
            cachedAt: payload.cachedAt,
            cacheTtlSeconds: ZINTHOS_EARNED_CACHE_TTL_SECONDS,
            topEarned: sanitizedTopEarned,
          };
        },
      );

      if (!isTrusted) {
        reply.header('Cache-Control', 'public, max-age=300');
      }

      return reply.send({
        success: true,
        data: result,
      });
    },
  });
};
