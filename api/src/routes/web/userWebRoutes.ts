import { FastifyPluginAsync } from 'fastify';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSessionService } from '../../services/WebSessionService.js';
import { HaremService } from '../../services/HaremService.js';
import { WishlistService } from '../../services/WishlistService.js';
import { DivorceService } from '../../services/DivorceService.js';
import { CharacterService } from '../../services/CharacterService.js';
import { SuggestionService, parseSuggestedRank } from '../../services/SuggestionService.js';
import { MarketService } from '../../services/MarketService.js';
import { MarketInvestmentService } from '../../services/MarketInvestmentService.js';
import { CovetService } from '../../services/CovetService.js';
import { NotificationService, MUTABLE_NOTIFICATION_TYPES } from '../../services/NotificationService.js';
import { CatalogService } from '../../services/CatalogService.js';
import { transcendRequiredPhrase, transcendConfirmationMatches } from '../../utils/transcendPhrase.js';
import { CollectionService } from '../../services/CollectionService.js';
import { UserLabelService } from '../../services/UserLabelService.js';
import { UserService } from '../../services/UserService.js';
import { HaremMessageService } from '../../services/HaremMessageService.js';
import { CooldownService } from '../../services/CooldownService.js';
import {
  KakeraService,
  DAILY_STREAK_MAX_DAYS,
  DAILY_STREAK_BONUS_PERCENT,
  DAILY_HOSTING_BONUS_PERCENT,
  DAILY_MIN_BASE_AMOUNT,
  WISHLIST_DAILY_BONUS_DIVISOR,
  WISHLIST_DAILY_MULTIPLIER_CAP,
} from '../../services/KakeraService.js';
import { MarryService } from '../../services/MarryService.js';
import { UserDataService } from '../../services/UserDataService.js';
import { RollService } from '../../services/RollService.js';
import { ShopService } from '../../services/ShopService.js';
import { ALLOWED_BORDER_STYLES, isDonationOnlyConfig } from '../../utils/shopCatalogSeed.js';
import { verifyApiKey } from '../../plugins/auth.js';
import { DomainError } from '../../errors/DomainError.js';
import { optimizeImageUnder1Mb, MAX_IMAGE_UPLOAD_BYTES } from '../../utils/imageOptimizer.js';
import { config, activeHostingRates, inactiveHostingRates, ravenaMarketHeaders, getLegendaryChanceCap } from '../../config.js';
import { calculateInactiveMultiplier, computeHostingCosts } from '../../services/HostingFeeService.js';
import {
  calculateDivorceRefund,
  getDailyDivorceRate,
  calculateWeeklyLegendaryMultiplier,
  calculateLegendaryPityMultiplier,
  calculateEffectiveLegendaryCap,
  calculateCotaPityBonus,
} from '../../utils/rarityCalculator.js';
import { publicPerson, toPublicListing, toPublicOffer } from '../../utils/marketPublic.js';
import {
  fetchRavenaRollContext,
  reserveRavenaFarmBonus,
  refundRavenaFarmBonus,
  notifyRavenaLegendaryMarriage,
  notifyRavenaSoulmate,
  buildWaifinderStepBonuses,
  resolveUserLatestGroupId,
} from '../../utils/waifinderHelpers.js';
import { withBusinessSpan, userIdAttr, setAttrs, setOutcome, reasonFromCode } from '../../telemetry.js';
import { Rarity, Gender, NotificationType } from '@prisma/client';
import { Prisma } from '@prisma/client';

interface RavenaBotHealth {
  id: string;
  phoneNumber: string;
  connected: boolean;
  semPV?: boolean;
  vip?: boolean;
}

let cachedRavenaNumbers: string[] = [];
let lastRavenaHealthFetch = 0;

async function getActiveRavenaNumber(): Promise<string | null> {
  const now = Date.now();
  if (now - lastRavenaHealthFetch > 2 * 60 * 1000) {
    const urlsToTry = [
      process.env.BOT_HEALTH_URL,
      'http://172.22.0.1:5001/health',
      'http://host.docker.internal:5001/health',
      'https://ravena.moothz.com/health',
    ].filter(Boolean) as string[];

    for (const url of urlsToTry) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2500);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (res.ok) {
          const data = (await res.json()) as { bots?: RavenaBotHealth[] };
          if (data && Array.isArray(data.bots)) {
            const targetIds = ['ravena2', 'ravena5', 'ravena10'];
            const matched = data.bots.filter(
              (b) => targetIds.includes(b.id) && b.connected && !b.semPV && b.phoneNumber
            );
            if (matched.length > 0) {
              cachedRavenaNumbers = matched.map((b) => b.phoneNumber.replace(/\D/g, ''));
            } else {
              const fallbackBots = data.bots.filter(
                (b) => b.connected && !b.semPV && !b.vip && b.phoneNumber
              );
              if (fallbackBots.length > 0) {
                cachedRavenaNumbers = fallbackBots.map((b) => b.phoneNumber.replace(/\D/g, ''));
              }
            }
            lastRavenaHealthFetch = now;
            break;
          }
        }
      } catch {
        // Falha nesta URL, tenta a próxima
      }
    }
  }

  if (cachedRavenaNumbers.length === 0) return null;
  const randomIndex = Math.floor(Math.random() * cachedRavenaNumbers.length);
  return cachedRavenaNumbers[randomIndex] || null;
}

export const userWebRoutes: FastifyPluginAsync = async (fastify) => {
  const characterService = new CharacterService(fastify.prisma, fastify.redis);
  const haremService = new HaremService(fastify.prisma, characterService);
  const wishlistService = new WishlistService(fastify.prisma, characterService);
  const marketInvestmentService = new MarketInvestmentService(fastify.prisma, characterService, fastify.redis);
  const divorceService = new DivorceService(fastify.prisma, marketInvestmentService, fastify.redis);
  const webSessionService = new WebSessionService(fastify.redis, fastify.prisma);
  const suggestionService = new SuggestionService(fastify.prisma, fastify.redis, characterService);
  const haremMessageService = new HaremMessageService(fastify.prisma, fastify.redis as any);
  const cooldownService = new CooldownService(fastify.redis);
  const kakeraService = new KakeraService(fastify.prisma, cooldownService);
  const marketService = new MarketService(fastify.prisma, characterService, cooldownService);
  const covetService = new CovetService(fastify.prisma, characterService, wishlistService);
  const notificationService = new NotificationService(fastify.prisma);
  const rollService = fastify.rollService ?? new RollService(fastify.prisma, cooldownService, characterService);
  const catalogService = new CatalogService(fastify.prisma, fastify.redis, () => rollService.getLoadedPoolSnapshot());
  const collectionService = new CollectionService(fastify.prisma, characterService);
  const labelService = new UserLabelService(fastify.prisma);
  const userService = new UserService(fastify.prisma, fastify.redis);
  const marryService = new MarryService(fastify.prisma, cooldownService, characterService);
  const shopService = new ShopService(fastify.prisma, fastify.redis, cooldownService, catalogService);

  /**
   * Retorna um número de WhatsApp ativo da Ravena para redirecionamento com !mu-adm
   */
  fastify.get('/api/web/ravena-contact', {
    schema: {
      description: 'Retorna um número ativo de Ravena para iniciar o comando !mu-adm via WhatsApp',
      tags: ['Usuário (Web)'],
    },
    handler: async (_request, reply) => {
      const phoneNumber = await getActiveRavenaNumber();
      const text = '!mu-adm';
      const waLink = phoneNumber ? `https://wa.me/${phoneNumber}?text=${encodeURIComponent(text)}` : null;
      return reply.send({
        success: true,
        data: {
          phoneNumber,
          text,
          waLink,
        },
      });
    },
  });

  /**
   * Endpoint chamado pelo Bot Ravena para criar sessão de 30 minutos
   * Requer API_KEY do bot
   */
  fastify.post('/user/session', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Gera link de acesso web temporário (30 minutos) para o usuário',
      tags: ['Usuário (Web)'],
      body: {
        type: 'object',
        required: ['userId'],
        properties: {
          userId: { type: 'string' },
          inventory: { type: 'object' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, inventory } = request.body as { userId: string; inventory?: any };
      const session = await webSessionService.createUserSession(userId, inventory);
      return reply.send({
        success: true,
        data: session,
      });
    },
  });

  /**
   * Consulta pública/privada do usuário pelo publicId
   */
  fastify.get('/api/web/user/:publicId', {
    schema: {
      description: 'Consulta perfil do usuário e seu harém (público ou administrativo se token fornecido)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: {
          publicId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          slim: { type: 'string', enum: ['0', '1', 'true', 'false'] },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, slim: slimParam } = request.query as { token?: string; slim?: string };

      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: {
          id: true,
          publicId: true,
          name: true,
          kakera: true,
          haremName: true,
          haremPrivate: true,
          mythicSlots: true,
          equippedBackgroundId: true,
          equippedBackground: {
            select: { id: true, name: true, config: true },
          },
          lastActiveAt: true,
          updatedAt: true,
        },
      });

      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const session = await webSessionService.validateUserSession(publicId, token);
      const isOwner = session.valid && session.userId === user.id;
      // Etiqueta compartilhada (olho on): visualizador etiquetado vê harém e
      // coleções privadas, mas continua na serialização pública (sem PII).
      // `validateUserSession` exige o publicId do próprio token, então para
      // não-donos o visualizador é resolvido só pelo token.
      let hasSharedAccess = false;
      if (!isOwner && token) {
        const viewerSession = await webSessionService.validateTokenOnly(token);
        if (viewerSession.valid && viewerSession.userId && viewerSession.userId !== user.id) {
          hasSharedAccess = await labelService.hasSharedHaremAccess(user.id, viewerSession.userId);
        }
      }
      // Se o usuário optou por privar seu harém e o visitante não é dono nem possui etiqueta compartilhada,
      // retorna imediatamente sem carregar harém/coleções do banco.
      if (!isOwner && user.haremPrivate && !hasSharedAccess) {
        return reply.send({
          success: true,
          data: {
            isAdmin: false,
            isPrivate: true,
            publicId: user.publicId,
            name: user.name,
            message: `O usuário ${user.name} decidiu privar seu harém.`,
          },
        });
      }

      // `slim=1`: omite os arrays pesados de harém/wishlist da resposta inicial e devolve contagens/cabeçalho
      // tanto para o dono quanto para visitantes públicos, permitindo primeiro paint em <100ms mesmo em haréns de 2.500+ itens.
      const slimRequested = slimParam === '1' || slimParam === 'true';

      // Busca o harém completo do usuário (apenas quando slim não foi solicitado) e coleções
      const [haremResult, userCollections] = await Promise.all([
        slimRequested ? Promise.resolve(null) : haremService.getUserHarem(user.id, 1, 0, 'keys', false, undefined, isOwner),
        collectionService.listUserCollectionSummaries(user.id),
      ]);
      type HaremEntryLike = NonNullable<typeof haremResult>['data'][number];

      // Cálculo de Custo Diário de Hospedagem
      const now = Date.now();
      const lastActiveTime = user.lastActiveAt
        ? new Date(user.lastActiveAt).getTime()
        : new Date(user.updatedAt).getTime();
      const graceMs = config.HOSTING_GRACE_HOURS * 3600 * 1000;
      const offlineMs = Math.max(0, now - lastActiveTime);
      const isInactive = offlineMs > graceMs;
      let multiplier = 1.0;
      let extraDays = 0;
      let rates = activeHostingRates;

      if (isInactive) {
        extraDays = Math.floor((offlineMs - graceMs) / (24 * 3600 * 1000));
        multiplier = calculateInactiveMultiplier(
          offlineMs,
          graceMs,
          config.HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT,
          config.HOSTING_INACTIVE_MAX_MULTIPLIER
        );
        rates = {
          COMMON: Math.round(inactiveHostingRates.COMMON * multiplier),
          UNCOMMON: Math.round(inactiveHostingRates.UNCOMMON * multiplier),
          RARE: Math.round(inactiveHostingRates.RARE * multiplier),
          EPIC: Math.round(inactiveHostingRates.EPIC * multiplier),
          LEGENDARY: Math.round(inactiveHostingRates.LEGENDARY * multiplier),
        };
      }

      // Míticos não pagam taxa (HostingFeeService); a contagem segue a mesma regra
      // Soulmate é cobrado à parte (taxa do Lendário x HOSTING_SOULMATE_MULTIPLIER), como no HostingFeeService
      const buildHostingCostInfo = (entries: Array<{
        character?: { isMythic?: boolean; baseRarity?: string | null } | null;
        isSoulmate?: boolean;
      }>) => {
        const charged = entries
          .filter((item) => !item.character?.isMythic)
          .map((item) => ({
            rarity: ((item.character?.baseRarity || 'COMMON').toUpperCase()) as Rarity,
            isSoulmate: Boolean(item.isSoulmate),
          }));
        const computed = computeHostingCosts(charged, rates);
        return {
          isInactive,
          multiplier,
          extraDays,
          totalCost: computed.totalCost,
          baseCost: computed.baseCost,
          overload: computed.overload,
          rates: computed.rates,
          counts: computed.counts,
          costs: computed.costs,
          totalWaifus: charged.length,
        };
      };

      if (isOwner) {
        const [
          covetedCharacterIds,
          unreadNotificationsCount,
          activeListings,
          dailyCooldown,
          pendingMarketOffersCount,
          userSuggestionsCount,
        ] = await Promise.all([
          covetService.getUserCovetedCharacterIds(user.id),
          fastify.prisma.userNotification.count({
            where: { userId: user.id, isRead: false },
          }),
          fastify.prisma.marketListing.findMany({
            where: { userId: user.id, status: 'ACTIVE' },
            select: { characterId: true },
          }),
          // Estado do bônus diário para o botão da interface web: lock diário ativo = já resgatado no ciclo
          cooldownService.getDailyCooldown(user.id),
          // Contagem leve indexada para o badge da aba Shopping (evita disparar /market/my-listings + pricing map no boot)
          fastify.prisma.marketOffer.count({
            where: {
              sellerId: user.id,
              status: 'PENDING',
              listing: { status: 'ACTIVE' },
            },
          }),
          // Contagem leve para o badge da subaba Sugestões (evita disparar /suggestions completo no boot)
          fastify.prisma.characterSuggestion.count({
            where: { userId: user.id },
          }),
        ]);
        const listedCharacterIds = activeListings.map((l) => l.characterId);
        const dailyAvailable = !dailyCooldown.active;

        if (slimRequested) {
          // Query leve só com o que o cálculo de hospedagem precisa (raridade + soulmate)
          const [leanEntries, soulmateRecords, totalWishlist] = await Promise.all([
            fastify.prisma.haremEntry.findMany({
              where: { userId: user.id },
              select: {
                characterId: true,
                keys: true,
                character: { select: { baseRarity: true, isMythic: true } },
              },
            }),
            fastify.prisma.soulmate.findMany({
              where: { userId: user.id },
              select: { characterId: true },
            }),
            fastify.prisma.wishlistEntry.count({ where: { userId: user.id } }),
          ]);
          const soulmateSet = new Set(soulmateRecords.map((s) => s.characterId));
          const hostingCostInfo = buildHostingCostInfo(
            leanEntries.map((e) => ({
              character: { isMythic: e.character.isMythic, baseRarity: e.character.baseRarity },
              isSoulmate: (e.keys ?? 1) >= 10 || soulmateSet.has(e.characterId),
            }))
          );

          let slimInventory = session.inventory || null;
          if (slimInventory) {
            try {
              const cleanId = user.id.replace(/\D/g, '');
              const jardimRes = await fetch(`${process.env.JARDIM_API_URL || 'http://172.22.0.1:3040'}/inventory/${cleanId}`, {
                signal: AbortSignal.timeout(1500),
              });
              if (jardimRes.ok) {
                const jData = (await jardimRes.json()) as any;
                if (jData && Array.isArray(jData.items)) {
                  slimInventory = {
                    ...slimInventory,
                    farmItems: jData.items.map((it: any) => ({
                      itemId: it.itemId,
                      name: it.name,
                      quantity: it.quantity,
                      type: it.type,
                    })),
                  };
                }
              }
            } catch {
              // fallback para snapshot em session.inventory
            }
          }

          return reply.send({
            success: true,
            data: {
              isAdmin: true,
              slim: true,
              publicId: user.publicId,
              name: user.name,
              haremName: user.haremName || null,
              haremPrivate: Boolean(user.haremPrivate),
              kakera: user.kakera,
              mythicSlots: user.mythicSlots || 0,
              equippedBackgroundId: user.equippedBackgroundId || null,
              equippedBackground: user.equippedBackground || null,
              expiresIn: session.expiresIn,
              isPersistent: session.isPersistent,
              unreadNotificationsCount,
              pendingMarketOffersCount,
              userSuggestionsCount,
              totalHarem: leanEntries.length,
              totalWishlist,
              collections: userCollections,
              covetedCharacterIds,
              listedCharacterIds,
              inventory: slimInventory,
              hostingCost: hostingCostInfo,
              dailyAvailable,
            },
          });
        }

        const [wishlistResult, covetCountsMap] = await Promise.all([
          wishlistService.getWishlist(user.id),
          covetService.getHaremCovetCounts(user.id),
        ]);

        // Dono vê o harém inteiro; o custo de hospedagem usa as mesmas regras do visitor
        const hostingCostInfo = buildHostingCostInfo(haremResult?.data ?? [] as HaremEntryLike[]);

        const enrichedHarem = (haremResult?.data ?? [] as HaremEntryLike[]).map((item) => ({
          ...item,
          unseenCovetsCount: covetCountsMap[item.character.id]?.unseen || 0,
          seenCovetsCount: covetCountsMap[item.character.id]?.seen || 0,
          totalCovetsCount: covetCountsMap[item.character.id]?.total || 0,
          activeCovetsCount: covetCountsMap[item.character.id]?.active || 0,
        }));

        let currentInventory = session.inventory || null;
        if (currentInventory) {
          try {
            const cleanId = user.id.replace(/\D/g, '');
            const jardimRes = await fetch(`${process.env.JARDIM_API_URL || 'http://172.22.0.1:3040'}/inventory/${cleanId}`, {
              signal: AbortSignal.timeout(1500),
            });
            if (jardimRes.ok) {
              const jData = (await jardimRes.json()) as any;
              if (jData && Array.isArray(jData.items)) {
                currentInventory = {
                  ...currentInventory,
                  farmItems: jData.items.map((it: any) => ({
                    itemId: it.itemId,
                    name: it.name,
                    quantity: it.quantity,
                    type: it.type,
                  })),
                };
              }
            }
          } catch {
            // fallback para snapshot em session.inventory
          }
        }

        return reply.send({
          success: true,
          data: {
            isAdmin: true,
            publicId: user.publicId,
            name: user.name,
            haremName: user.haremName || null,
            haremPrivate: Boolean(user.haremPrivate),
            kakera: user.kakera,
            mythicSlots: user.mythicSlots || 0,
            equippedBackgroundId: user.equippedBackgroundId || null,
            equippedBackground: user.equippedBackground || null,
            expiresIn: session.expiresIn,
            isPersistent: session.isPersistent,
            unreadNotificationsCount,
            pendingMarketOffersCount,
            userSuggestionsCount,
            harem: enrichedHarem,
            totalHarem: haremResult?.total ?? 0,
            totalWishlist: wishlistResult.length,
            collections: userCollections,
            wishlist: wishlistResult,
            covetedCharacterIds,
            listedCharacterIds,
            inventory: currentInventory,
            hostingCost: hostingCostInfo,
            dailyAvailable,
          },
        });
      }

      const publicCollections = hasSharedAccess ? userCollections : userCollections.filter((c) => !c.isPrivate);

      // Busca os classificados ativos deste usuário para a aba pública de classificados (projeção enxuta)
      const userListings = await fastify.prisma.marketListing.findMany({
        where: {
          userId: user.id,
          status: 'ACTIVE',
        },
        orderBy: { createdAt: 'desc' },
        include: {
          character: {
            select: {
              id: true,
              numericId: true,
              name: true,
              series: true,
              baseRarity: true,
              imageUrls: true,
              isMythic: true,
              claimCount: true,
              likeCount: true,
              _count: {
                select: { wishlists: true },
              },
            },
          },
        },
      });

      const publicListings = userListings.map((l) => ({
        id: l.id,
        interest: l.interest,
        createdAt: l.createdAt,
        character: marketService.formatCharacter(l.character),
      }));

      if (slimRequested) {
        const [leanVisibleEntries, soulmateRecords] = await Promise.all([
          fastify.prisma.haremEntry.findMany({
            where: {
              userId: user.id,
              ...(hasSharedAccess ? {} : { OR: [{ collectionId: null }, { collection: { isPrivate: false } }] }),
            },
            select: {
              characterId: true,
              keys: true,
              character: { select: { baseRarity: true, isMythic: true } },
            },
          }),
          fastify.prisma.soulmate.findMany({
            where: { userId: user.id },
            select: { characterId: true },
          }),
        ]);
        const soulmateSet = new Set(soulmateRecords.map((s) => s.characterId));
        const hostingCost = buildHostingCostInfo(
          leanVisibleEntries.map((e) => ({
            character: { isMythic: e.character.isMythic, baseRarity: e.character.baseRarity },
            isSoulmate: (e.keys ?? 1) >= 10 || soulmateSet.has(e.characterId),
          }))
        );

        return reply.send({
          success: true,
          data: {
            isAdmin: false,
            isPrivate: false,
            slim: true,
            hasSharedAccess,
            publicId: user.publicId,
            name: user.name,
            haremName: user.haremName || null,
            equippedBackgroundId: user.equippedBackgroundId || null,
            equippedBackground: user.equippedBackground || null,
            kakera: user.kakera,
            collections: publicCollections,
            totalHarem: leanVisibleEntries.length,
            listings: publicListings,
            hostingCost,
          },
        });
      }

      if (!haremResult) {
        return reply.status(500).send({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Erro interno.' } });
      }

      // Visualização pública completa (retrocompatível sem slim): filtra coleções privadas e waifus contidas nelas
      // (visualizador com etiqueta compartilhada vê tudo, na serialização pública).
      const visibleEntries = hasSharedAccess ? haremResult.data : haremResult.data.filter((item) => !item.collection?.isPrivate);

      // Visualização pública: proteção estrita de PII (omite claimedInGroup, notas privadas e IDs internos)
      // Só contagens agregadas de cobiça (sem quem cobiçou) para os filtros Cobiçados - Novos/Vistos
      const covetCountsMap = await covetService.getHaremCovetCounts(user.id);
      const publicHarem = visibleEntries.map((item) => ({
        id: item.id,
        character: {
          id: item.character.id,
          name: item.character.name,
          series: item.character.series,
          otherSeries: item.character.otherSeries || [],
          baseRarity: item.character.baseRarity,
          imageUrl: item.character.imageUrl,
          imageUrls: item.character.imageUrls,
          likeCount: item.character.likeCount ?? 0,
          wishlistCount: item.character.wishlistCount ?? 0,
          claimCount: item.character.claimCount ?? 0,
          isMythic: Boolean(item.character.isMythic),
          mythicCustomization: item.character.mythicCustomization || null,
        },
        keys: item.keys,
        isFavorite: item.isFavorite,
        isHighlighted: Boolean(item.isHighlighted),
        collectionOrder: Number(item.collectionOrder || 0),
        isSoulmate: Boolean(item.isSoulmate),
        claimedAt: item.claimedAt,
        marriedAt: item.marriedAt || item.claimedAt,
        collectionId: item.collectionId,
        collection: item.collection,
        pinnedPhoto: item.pinnedPhoto || null,
        equippedBorderId: item.equippedBorderId || null,
        borderOrnamentOff: Boolean(item.borderOrnamentOff),
        equippedBorder: item.equippedBorder || null,
        unseenCovetsCount: covetCountsMap[item.character.id]?.unseen || 0,
        seenCovetsCount: covetCountsMap[item.character.id]?.seen || 0,
        totalCovetsCount: covetCountsMap[item.character.id]?.total || 0,
        activeCovetsCount: covetCountsMap[item.character.id]?.active || 0,
      }));

      return reply.send({
        success: true,
        data: {
          isAdmin: false,
          isPrivate: false,
          hasSharedAccess,
          publicId: user.publicId,
          name: user.name,
          haremName: user.haremName || null,
          equippedBackgroundId: user.equippedBackgroundId || null,
          equippedBackground: user.equippedBackground || null,
          kakera: user.kakera,
          harem: publicHarem,
          collections: publicCollections,
          totalHarem: visibleEntries.length,
          listings: publicListings,
          hostingCost: buildHostingCostInfo(visibleEntries),
        },
      });
    },
  });

  /**
   * Lista pública leve do harém (sem PII, sem description/personality/imageUrls[]),
   * carregada em background pelo painel público após o primeiro paint slim.
   */
  fastify.get('/api/web/user/:publicId/public-harem', {
    schema: {
      description: 'Lista pública enxuta do harém de um jogador para carregamento assíncrono pós-first-paint (proteção estrita de PII).',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token?: string };

      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: { id: true, haremPrivate: true },
      });
      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      let hasSharedAccess = false;
      if (token) {
        const ownerSession = await webSessionService.validateUserSession(publicId, token);
        if (ownerSession.valid && ownerSession.userId === user.id) {
          hasSharedAccess = true;
        } else {
          const viewerSession = await webSessionService.validateTokenOnly(token);
          if (viewerSession.valid && viewerSession.userId && viewerSession.userId !== user.id) {
            hasSharedAccess = await labelService.hasSharedHaremAccess(user.id, viewerSession.userId);
          }
        }
      }

      if (user.haremPrivate && !hasSharedAccess) {
        return reply.status(403).send({
          success: false,
          error: { code: 'HAREM_PRIVATE', message: 'Este harém é privado.' },
        });
      }

      return withBusinessSpan(
        'panel public harem list',
        { 'waifu.user.id': userIdAttr(user.id) },
        async (span) => {
          const [haremResult, covetCountsMap] = await Promise.all([
            haremService.getUserHarem(user.id, 1, 0, 'keys', false, undefined, false),
            covetService.getHaremCovetCounts(user.id),
          ]);
          const visibleEntries = hasSharedAccess
            ? haremResult.data
            : haremResult.data.filter((item) => !item.collection?.isPrivate);

          const publicHarem = visibleEntries.map((item) => ({
            id: item.id,
            character: {
              id: item.character.id,
              name: item.character.name,
              series: item.character.series,
              otherSeries: item.character.otherSeries || [],
              baseRarity: item.character.baseRarity,
              imageUrl: item.character.imageUrl,
              likeCount: item.character.likeCount ?? 0,
              wishlistCount: item.character.wishlistCount ?? 0,
              claimCount: item.character.claimCount ?? 0,
              isMythic: Boolean(item.character.isMythic),
              mythicCustomization: item.character.mythicCustomization || null,
            },
            keys: item.keys,
            isFavorite: item.isFavorite,
            isHighlighted: Boolean(item.isHighlighted),
            collectionOrder: Number(item.collectionOrder || 0),
            isSoulmate: Boolean(item.isSoulmate),
            claimedAt: item.claimedAt,
            marriedAt: item.marriedAt || item.claimedAt,
            collectionId: item.collectionId,
            collection: item.collection,
            pinnedPhoto: item.pinnedPhoto || null,
            equippedBorderId: item.equippedBorderId || null,
            borderOrnamentOff: Boolean(item.borderOrnamentOff),
            equippedBorder: item.equippedBorder || null,
            unseenCovetsCount: covetCountsMap[item.character.id]?.unseen || 0,
            seenCovetsCount: covetCountsMap[item.character.id]?.seen || 0,
            totalCovetsCount: covetCountsMap[item.character.id]?.total || 0,
            activeCovetsCount: covetCountsMap[item.character.id]?.active || 0,
          }));

          setAttrs({ 'waifu.harem.total': publicHarem.length }, span);
          return reply.send({
            success: true,
            data: {
              total: publicHarem.length,
              data: publicHarem,
            },
          });
        }
      );
    },
  });

  /**
   * Harém paginado do próprio usuário (dono). O painel web baixa o harém sob demanda,
   * em vez de arrastar os 671+ itens dentro de toda resposta de perfil.
   */
  fastify.get('/api/web/user/:publicId/harem', {
    schema: {
      description: 'Lista paginada do harém do próprio usuário (exige token do dono). Suporta paginação e filtro por characterId.',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      querystring: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          page: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 0, maximum: 5000, default: 50 },
          sort: { type: 'string', enum: ['keys', 'date', 'rarity'], default: 'keys' },
          characterId: { type: 'string', minLength: 1, maxLength: 64 },
          // `light=1`: omite `imageUrls[]` (só `imageUrl`) — painel web/mobile.
          light: { type: 'string', enum: ['0', '1'] },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, page, limit, sort, characterId, light } = request.query as {
        token: string;
        page?: number;
        limit?: number;
        sort?: 'keys' | 'date' | 'rarity';
        characterId?: string;
        light?: string;
      };

      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: { id: true },
      });
      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || session.userId !== user.id) {
        return reply.status(403).send({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Apenas o dono pode listar o harém.' },
        });
      }

      return withBusinessSpan(
        'panel harem list',
        { 'waifu.user.id': userIdAttr(session.userId) },
        async (span) => {
          const result = await haremService.getUserHarem(user.id, page ?? 1, limit ?? 50, sort ?? 'keys', false, characterId, light !== '1');
          const covetCountsMap = result.data.length > 0
            ? await covetService.getHaremCovetCounts(user.id)
            : {};
          setAttrs({ 'waifu.harem.total': result.total, 'waifu.harem.page_size': result.data.length }, span);
          const data = result.data.map((item) => ({
            ...item,
            unseenCovetsCount: covetCountsMap[item.character.id]?.unseen || 0,
            seenCovetsCount: covetCountsMap[item.character.id]?.seen || 0,
            totalCovetsCount: covetCountsMap[item.character.id]?.total || 0,
            activeCovetsCount: covetCountsMap[item.character.id]?.active || 0,
          }));
          return reply.send({
            success: true,
            data: {
              total: result.total,
              page: result.page,
              limit: result.limit,
              totalPages: result.totalPages,
              data,
            },
          });
        }
      );
    },
  });

  /**
   * Preços de mercado (cotação dinâmica) dos personagens do harém do dono, para o
   * painel ordenar "Meu Harém" por preço sem embutir o mapa na resposta de perfil.
   */
  fastify.get('/api/web/user/:publicId/harem/prices', {
    schema: {
      description: 'Mapa characterId → preço de mercado dos personagens do harém do dono (exige token do dono). Míticos ficam fora (sem cotação).',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      querystring: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: { id: true },
      });
      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || session.userId !== user.id) {
        return reply.status(403).send({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Apenas o dono pode ver os preços do harém.' },
        });
      }

      return withBusinessSpan(
        'panel harem prices',
        { 'waifu.user.id': userIdAttr(session.userId) },
        async (span) => {
          const rarities: Rarity[] = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];
          const [entries, soulmates, pricingMeta, dailyCountPairs] = await Promise.all([
            fastify.prisma.haremEntry.findMany({
              where: { userId: user.id },
              select: {
                characterId: true,
                keys: true,
                character: { select: { baseRarity: true, isMythic: true } },
              },
            }),
            fastify.prisma.soulmate.findMany({
              where: { userId: user.id },
              select: { characterId: true },
            }),
            characterService.getMarketPricingMetaMap(),
            Promise.all(
              rarities.map(async (r) => [r, await divorceService.getDailyDivorceCount(user.id, r)] as const)
            ),
          ]);

          const soulmateSet = new Set(soulmates.map((s) => s.characterId));
          const dailyRates = new Map<Rarity, number>(
            dailyCountPairs.map(([r, count]) => [r, getDailyDivorceRate(count + 1)])
          );
          const soulmateKeysRequired = config.SOULMATE_KEYS_REQUIRED ?? 10;

          const prices = entries.flatMap((e) => {
            if (e.character.isMythic) return [];
            const meta = pricingMeta.byId.get(e.characterId);
            if (!meta) return [];
            const isSoulmate = e.keys >= soulmateKeysRequired || soulmateSet.has(e.characterId);
            const refund = calculateDivorceRefund(e.character.baseRarity, e.keys, {
              isSoulmate,
              inflationMultiplier: pricingMeta.inflationMultiplier,
              dailyDivorceRate: dailyRates.get(e.character.baseRarity) ?? 1,
              rankMultiplier: meta.rankMultiplier,
              payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
            });
            return [{
              characterId: e.characterId,
              marketPrice: meta.marketPrice,
              divorcePrice: refund.netKakera,
            }];
          });
          setAttrs(
            { 'waifu.harem.total': entries.length, 'waifu.harem.priced_count': prices.length },
            span
          );
          return reply.send({ success: true, data: { prices } });
        }
      );
    },
  });

  /**
   * Wishlist paginada do próprio usuário (dono). Mesma ideia do /harem: o painel
   * baixa sob demanda em vez de embutir os 1000 itens em toda resposta de perfil.
   */
  fastify.get('/api/web/user/:publicId/wishlist', {
    schema: {
      description: 'Lista paginada da wishlist do próprio usuário (exige token do dono). Suporta paginação e filtro por characterId.',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      querystring: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          page: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 0, maximum: 5000, default: 50 },
          characterId: { type: 'string', minLength: 1, maxLength: 64 },
          // `light=1`: omite `imageUrls[]` (só `imageUrl`) — painel web/mobile.
          light: { type: 'string', enum: ['0', '1'] },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, page, limit, characterId, light } = request.query as {
        token: string;
        page?: number;
        limit?: number;
        characterId?: string;
        light?: string;
      };

      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: { id: true },
      });
      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || session.userId !== user.id) {
        return reply.status(403).send({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Apenas o dono pode listar a wishlist.' },
        });
      }

      return withBusinessSpan(
        'panel wishlist list',
        { 'waifu.user.id': userIdAttr(session.userId) },
        async (span) => {
          const result = await wishlistService.getWishlistPaged(user.id, { page, limit, characterId, includeImages: light !== '1' });
          setAttrs({ 'waifu.wishlist.total': result.total, 'waifu.wishlist.page_size': result.data.length }, span);
          return reply.send({ success: true, data: result });
        }
      );
    },
  });

  /**
   * Altera o nome de exibição do harém do usuário (limite 20 caracteres)
   */
  fastify.patch('/api/web/user/:publicId/harem-name', {
    schema: {
      description: 'Altera o nome do harém do usuário via painel web administrativo',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
          haremName: { type: ['string', 'null'], maxLength: 20 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, haremName } = request.body as { token: string; haremName?: string | null };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const updatedUser = await userService.updateHaremName(session.userId, haremName || null);

      return reply.send({
        success: true,
        data: {
          haremName: updatedUser.haremName,
        },
      });
    },
  });

  /**
   * Altera a visibilidade pública/privada do harém do usuário
   */
  fastify.patch('/api/web/user/:publicId/harem-privacy', {
    schema: {
      description: 'Define se o harém do usuário é privado ou público',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'isPrivate'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          isPrivate: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, isPrivate } = request.body as { token: string; isPrivate: boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const updatedUser = await userService.updateHaremPrivacy(session.userId, isPrivate);

      return reply.send({
        success: true,
        data: {
          haremPrivate: updatedUser.haremPrivate,
          message: updatedUser.haremPrivate
            ? 'Seu harém agora é privado. Visitantes não poderão visualizar seus personagens.'
            : 'Seu harém agora é público.',
        },
      });
    },
  });

  /**
   * Reordena as coleções do usuário via drag-and-drop
   */
  fastify.put('/api/web/user/:publicId/collections/order', {
    schema: {
      description: 'Reordena as coleções do usuário via lista ordenada de IDs',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'order'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          order: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, order } = request.body as { token: string; order: string[] };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const updatedCollections = await collectionService.reorderCollections(session.userId, order);

      return reply.send({
        success: true,
        data: {
          collections: updatedCollections,
        },
      });
    },
  });

  /**
   * Alterna ou define a visibilidade privada de uma coleção
   */
  fastify.patch('/api/web/user/:publicId/collections/:collectionId/privacy', {
    schema: {
      description: 'Alterna a privacidade de uma coleção (privada ou pública)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: {
          publicId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          isPrivate: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token, isPrivate } = request.body as { token: string; isPrivate?: boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.setCollectionPrivacy(session.userId, collectionId, isPrivate);

      return reply.send({
        success: true,
        data: result,
      });
    },
  });

  /**
   * Alterna o bloqueio de uma coleção contra divórcio e classificados
   */
  fastify.patch('/api/web/user/:publicId/collections/:collectionId/lock', {
    schema: {
      description: 'Alterna o bloqueio de uma coleção (bloqueada ou desbloqueada)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: {
          publicId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          isLocked: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token, isLocked } = request.body as { token: string; isLocked?: boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.setCollectionLock(session.userId, collectionId, isLocked);

      return reply.send({
        success: true,
        data: result,
      });
    },
  });

  /**
   * Retorna as fotos disponíveis para escolha (fotos oficiais + foto de casamento)
   */
  fastify.get('/api/web/user/:publicId/harem/:characterId/photos', {
    schema: {
      description: 'Retorna todas as opções de fotos de um personagem no harém',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const data = await haremService.getPhotoOptions(session.userId, characterId);

      return reply.send({
        success: true,
        data,
      });
    },
  });

  /**
   * Fixa a foto escolhida do personagem no harém ou volta para aleatória
   */
  fastify.put('/api/web/user/:publicId/harem/:characterId/photo', {
    schema: {
      description: 'Define a foto fixa do personagem no harém ou restaura para aleatória',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          photo: { type: ['string', 'number', 'null'] },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token, photo } = request.body as { token: string; photo: string | number | null };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await haremService.setPinnedPhoto(session.userId, characterId, photo);

      return reply.send({
        success: true,
        data: result,
      });
    },
  });

  /**
   * Gera ou regenera a foto oficial do casamento na Ravena AI (restrito ao cônjuge autenticado)
   */
  fastify.post('/api/web/user/:publicId/harem/:characterId/marriage-photo/generate', {
    config: {
      rateLimit: {
        max: 6,
        timeWindow: '1 minute',
      },
    },
    schema: {
      description: 'Solicita à Ravena AI a geração de uma foto de casamento para personagem do harém (JSON ou multipart com foto de referência opcional)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string', maxLength: 128 },
          characterId: { type: 'string', maxLength: 128 },
        },
      },
      // Sem schema de body: aceita JSON { token, photoIndex } e multipart
      // (campos token/photoIndex + arquivo referenceImage). A validação é manual.
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };

      let token: unknown;
      let photoIndex: number | undefined;
      let referenceImageBuffer: Buffer | null = null;

      if (request.isMultipart()) {
        for await (const part of request.parts()) {
          if (part.type === 'field') {
            if (part.fieldname === 'token') token = String(part.value);
            if (part.fieldname === 'photoIndex') {
              const parsed = Number(part.value);
              if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 50) photoIndex = parsed;
            }
          } else if (part.type === 'file') {
            if (part.fieldname !== 'referenceImage') {
              part.file.resume();
              continue;
            }
            if (!part.mimetype.startsWith('image/')) {
              part.file.resume();
              return reply.status(400).send({
                success: false,
                error: { code: 'INVALID_REFERENCE_IMAGE', message: 'A foto de referência deve ser uma imagem.' },
              });
            }
            referenceImageBuffer = await part.toBuffer();
          }
        }
      } else {
        const body = (request.body || {}) as { token?: unknown; photoIndex?: unknown };
        token = body.token;
        if (typeof body.photoIndex === 'number' && Number.isInteger(body.photoIndex) && body.photoIndex >= 1 && body.photoIndex <= 50) {
          photoIndex = body.photoIndex;
        }
      }

      if (typeof token !== 'string' || !token || token.length > 256) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const userId = session.userId;

      return withBusinessSpan(
        'waifu marriage_photo.generate',
        { 'waifu.user.id': userIdAttr(userId) },
        async () => {
          const [user, ownedEntry] = await Promise.all([
            fastify.prisma.user.findUnique({
              where: { id: userId },
              select: { name: true },
            }),
            fastify.prisma.haremEntry.findUnique({
              where: { userId_characterId: { userId, characterId } },
              include: { character: true },
            }),
          ]);

          if (!ownedEntry) {
            return reply.status(404).send({
              success: false,
              error: { code: 'NOT_IN_HAREM', message: 'Você precisa estar casado com este personagem para gerar a foto do casal.' },
            });
          }

          let referenceImage: string | undefined;
          if (referenceImageBuffer) {
            try {
              const optimized = await optimizeImageUnder1Mb(referenceImageBuffer);
              referenceImage = `data:${optimized.mimeType};base64,${optimized.buffer.toString('base64')}`;
            } catch {
              return reply.status(400).send({
                success: false,
                error: { code: 'INVALID_REFERENCE_IMAGE', message: 'Não foi possível processar a foto de referência. Envie outra imagem.' },
              });
            }
          }

          const char = ownedEntry.character;
          const formattedImages = (char.imageUrls || []).map((img) =>
            characterService.formatImageUrl(char.id, img)
          );
          const defaultImageUrl =
            ownedEntry.pinnedPhoto && ownedEntry.pinnedPhoto !== 'marriage' && char.imageUrls.includes(ownedEntry.pinnedPhoto)
              ? characterService.formatImageUrl(char.id, ownedEntry.pinnedPhoto)
              : (formattedImages[0] || characterService.getRandomImageUrl(char.id, char.imageUrls));

          const ravenaUrl = `${(config.RAVENA_API_URL || 'http://172.22.0.1:5001').replace(/\/+$/, '')}/api/waifu/marriage-photo/generate`;

          try {
            const upstreamRes = await fetch(ravenaUrl, {
              method: 'POST',
              headers: ravenaMarketHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
              body: JSON.stringify({
                userId,
                userName: user?.name || 'Jogador',
                photoIndex,
                ...(referenceImage ? { referenceImage } : {}),
                character: {
                  id: char.id,
                  name: char.name,
                  series: char.series,
                  description: char.description,
                  baseRarity: char.baseRarity,
                  rarity: char.isMythic ? 'MYTHIC' : char.baseRarity,
                  gender: char.gender,
                  isMythic: Boolean(char.isMythic),
                  imageUrl: defaultImageUrl,
                  imageUrls: formattedImages,
                },
              }),
              signal: AbortSignal.timeout(120000),
            });

            const json = (await upstreamRes.json().catch(() => null)) as any;
            if (!upstreamRes.ok || !json?.success) {
              return reply.status(upstreamRes.status >= 400 ? upstreamRes.status : 502).send({
                success: false,
                error: {
                  code: upstreamRes.status === 429 ? 'PHOTO_IN_PROGRESS' : 'PHOTO_GENERATION_FAILED',
                  message: json?.error || 'Não foi possível gerar a foto do casamento agora. Tente novamente em instantes.',
                },
              });
            }

            const updatedAt = json.data?.updatedAt || Date.now();
            // A foto gerada agora vale: remove eventual foto personalizada local (sugestão MARRIAGE_PHOTO aprovada)
            await haremService.removeCustomMarriagePhoto(char.id).catch(() => {});
            return reply.send({
              success: true,
              data: {
                characterId: char.id,
                photoUrl: `${haremService.marriagePhotoUrl(char.id)}?t=${updatedAt}`,
                existedBefore: Boolean(json.data?.existedBefore),
                hasPrevious: Boolean(json.data?.hasPrevious),
                updatedAt,
                message: 'Foto do casamento gerada com sucesso!',
              },
            });
          } catch {
            return reply.status(503).send({
              success: false,
              error: {
                code: 'RAVENA_UNAVAILABLE',
                message: 'A Ravena AI demorou muito ou está indisponível no momento. Tente novamente em instantes.',
              },
            });
          }
        }
      );
    },
  });

  /**
   * Reverte a última troca de foto oficial do casamento na Ravena AI (Desfazer)
   */
  fastify.post('/api/web/user/:publicId/harem/:characterId/marriage-photo/revert', {
    config: {
      rateLimit: {
        max: 12,
        timeWindow: '1 minute',
      },
    },
    schema: {
      description: 'Desfaz a última geração de foto de casamento restaurando a anterior na Ravena AI',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string', maxLength: 128 },
          characterId: { type: 'string', maxLength: 128 },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string', maxLength: 256 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const userId = session.userId;

      return withBusinessSpan(
        'waifu marriage_photo.revert',
        { 'waifu.user.id': userIdAttr(userId) },
        async () => {
          const ownedEntry = await fastify.prisma.haremEntry.findUnique({
            where: { userId_characterId: { userId, characterId } },
            select: { characterId: true },
          });

          if (!ownedEntry) {
            return reply.status(404).send({
              success: false,
              error: { code: 'NOT_IN_HAREM', message: 'Você precisa estar casado com este personagem para desfazer a foto.' },
            });
          }

          const ravenaUrl = `${(config.RAVENA_API_URL || 'http://172.22.0.1:5001').replace(/\/+$/, '')}/api/waifu/marriage-photo/revert`;

          try {
            const upstreamRes = await fetch(ravenaUrl, {
              method: 'POST',
              headers: ravenaMarketHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
              body: JSON.stringify({ characterId: ownedEntry.characterId }),
              signal: AbortSignal.timeout(15000),
            });

            const json = (await upstreamRes.json().catch(() => null)) as any;
            if (!upstreamRes.ok || !json?.success) {
              return reply.status(upstreamRes.status >= 400 ? upstreamRes.status : 400).send({
                success: false,
                error: {
                  code: 'PHOTO_REVERT_FAILED',
                  message: json?.error || 'Nenhuma foto anterior disponível para desfazer.',
                },
              });
            }

            const updatedAt = json.data?.updatedAt || Date.now();
            // A foto revertida agora vale: remove eventual foto personalizada local (sugestão MARRIAGE_PHOTO aprovada)
            await haremService.removeCustomMarriagePhoto(ownedEntry.characterId).catch(() => {});
            return reply.send({
              success: true,
              data: {
                characterId: ownedEntry.characterId,
                photoUrl: `${haremService.marriagePhotoUrl(ownedEntry.characterId)}?t=${updatedAt}`,
                updatedAt,
                message: json.data?.message || 'Foto de casamento revertida para a versão anterior!',
              },
            });
          } catch {
            return reply.status(503).send({
              success: false,
              error: {
                code: 'RAVENA_UNAVAILABLE',
                message: 'Erro ao comunicar com a Ravena AI para desfazer a foto.',
              },
            });
          }
        }
      );
    },
  });

  /**
   * Proxy de streaming da foto oficial de casamento.
   * Foto personalizada local (sugestão MARRIAGE_PHOTO aprovada) tem prioridade;
   * sem override local, faz proxy da foto gerada pela Ravena.
   */
  fastify.get('/api/web/marriage-photo/:characterId', {
    schema: {
      description: 'Proxy de streaming da foto de casamento',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['characterId'],
        properties: { characterId: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { characterId } = request.params as { characterId: string };
      const q = (request.query || {}) as { t?: string; v?: string };
      const cacheControl = q.t || q.v ? 'no-cache, must-revalidate' : 'public, max-age=60, stale-while-revalidate=300';

      // 1. Foto personalizada aprovada pela moderação (media/marriages/<characterId>.jpg)
      const localPath = haremService.localMarriagePhotoPath(characterId);
      try {
        const localBuffer = await fs.readFile(localPath);
        reply.header('Content-Type', 'image/jpeg');
        reply.header('Cache-Control', cacheControl);
        return reply.send(localBuffer);
      } catch (_) {
        // Sem override local: segue para o proxy da Ravena
      }

      // 2. Proxy da foto gerada pela Ravena AI
      const targetUrl = `${config.RAVENA_API_URL}/api/waifuletes/marriage-photo/${encodeURIComponent(characterId)}`;

      try {
        const response = await fetch(targetUrl, { signal: AbortSignal.timeout(5000) });
        if (!response.ok || !response.body) {
          return reply.status(response.status === 404 ? 404 : 502).send({
            success: false,
            error: { code: 'PHOTO_NOT_FOUND', message: 'Foto de casamento não encontrada.' },
          });
        }

        const contentType = response.headers.get('content-type') || 'image/jpeg';
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', cacheControl);

        const arrayBuffer = await response.arrayBuffer();
        return reply.send(Buffer.from(arrayBuffer));
      } catch {
        return reply.status(502).send({
          success: false,
          error: { code: 'UPSTREAM_ERROR', message: 'Erro ao consultar foto de casamento na Ravena.' },
        });
      }
    },
  });

  /**
   * Torna a sessão do usuário persistente por 3 dias
   */
  fastify.post('/api/web/user/:publicId/persist-session', {
    schema: {
      description: 'Ativa o modo manter login (sessão persistente por 3 dias)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await webSessionService.persistUserSession(publicId, token);
      return reply.send({
        success: true,
        data: result,
      });
    },
  });

  /**
   * Encerra a sessão do usuário (Logout)
   */
  fastify.post('/api/web/user/:publicId/logout', {
    schema: {
      description: 'Encerra a sessão ativa do usuário no navegador',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { token } = (request.body as { token?: string }) || {};
      if (token) {
        await webSessionService.invalidateUserSession(token);
      }
      return reply.send({
        success: true,
        data: { message: 'Sessão encerrada com sucesso.' },
      });
    },
  });

  /**
   * Dá curtida/like em um personagem via painel web
   */
  fastify.post('/api/web/user/:publicId/characters/:characterId/like', {
    schema: {
      description: 'Dá curtida/like em um personagem respeitando o reset diário das 04:00',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Você precisa estar logado para curtir personagens.' },
        });
      }

      const cfIpHeader = request.headers['cf-connecting-ip'];
      const clientIp =
        (typeof cfIpHeader === 'string' && cfIpHeader.trim()) ||
        (Array.isArray(cfIpHeader) && cfIpHeader[0]?.trim()) ||
        request.ip;

      const updated = await characterService.likeCharacter(session.userId, characterId, clientIp);
      return reply.send({
        success: true,
        data: {
          message: `Você curtiu ${updated.name}! ❤️`,
          likeCount: updated.likeCount,
          characterId: updated.id,
        },
      });
    },
  });

  /**
   * Obtém lote de cards para o catálogo estilo Tinder (Waifinder)
   */
  // '/api/web/catalog/deck' é alias legado: JS antigo em cache (pré-rename) ainda chama essa rota.
  const deckHandler = async (request: any, reply: any) => {
      const { token, publicId, excludeIds, gender } = request.query as {
        token?: string;
        publicId?: string;
        excludeIds?: string;
        gender?: 'ALL' | 'FEMALE' | 'MALE';
      };

      let sessionUserId: string | null = null;
      let sessionPublicId: string | null = null;
      let userKakera = 0;
      let userName = '';
      let userRollsInfo: {
        availableRolls: number;
        maxRolls: number;
        baseAvailableRolls: number;
        farmRolls: number;
        farmTickets: number;
        secondsToNext: number;
        fullRechargeSeconds: number;
        claimLockSeconds: number;
        claimCooldowns: Record<Rarity, number> | null;
      } | null = null;
      let userDailyAvailable = false;

      if (token) {
        const session = publicId
          ? await webSessionService.validateUserSession(publicId, token)
          : await webSessionService.validateTokenOnly(token);

        if (session.valid && session.userId) {
          sessionUserId = session.userId;
          sessionPublicId = session.publicId;

          const [user, ravenaCtx] = await Promise.all([
            fastify.prisma.user.findUnique({
              where: { id: sessionUserId },
              select: { name: true, kakera: true, publicId: true },
            }),
            fetchRavenaRollContext(sessionUserId),
          ]);

          if (user) {
            userName = user.name;
            userKakera = user.kakera;
            sessionPublicId = user.publicId;
          }

          const extraMaxRolls = ravenaCtx?.extraMaxRolls ?? 0;
          const farmRolls = ravenaCtx?.farmRolls ?? 0;
          const farmTickets = ravenaCtx?.farmTickets ?? 0;
          const [rollsState, claimCooldowns, dailyAvailable] = await Promise.all([
            cooldownService.getUserRolls(sessionUserId, extraMaxRolls),
            // Informativo (tela "Pronto para os rolls!"): falha de Redis aqui não derruba o deck
            cooldownService
              .getAllClaimCooldowns(sessionUserId)
              .then((state) =>
                Object.fromEntries(
                  Object.entries(state.byRarity).map(([rarity, cd]) => [rarity, cd.remainingSeconds])
                ) as Record<Rarity, number>
              )
              .catch(() => null),
            // Estado do bônus diário para o auto-resgate ao entrar no modo Rollando (Sugestão #35).
            // Em falha de Redis assume disponível: o claim é atômico e responde DAILY_COOLDOWN_ACTIVE se já resgatado.
            cooldownService
              .getDailyCooldown(sessionUserId)
              .then((cd) => !cd.active)
              .catch(() => true),
          ]);
          userDailyAvailable = dailyAvailable;

          userRollsInfo = {
            availableRolls: rollsState.availableRolls + farmRolls + farmTickets,
            maxRolls: rollsState.maxRolls,
            baseAvailableRolls: rollsState.availableRolls,
            farmRolls,
            farmTickets,
            secondsToNext: rollsState.secondsToNext,
            fullRechargeSeconds: rollsState.fullRechargeSeconds,
            claimLockSeconds: config.CLAIM_LOCK_SECONDS,
            claimCooldowns,
          };
        }
      }

      const parsedExclude = excludeIds
        ? excludeIds
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean)
        : [];

      const result = await catalogService.getDeck({
        userId: sessionUserId,
        excludeIds: parsedExclude,
        gender,
      });

      return reply.send({
        success: true,
        data: {
          characters: result.characters,
          authenticated: Boolean(sessionUserId),
          user: sessionUserId
            ? {
                name: userName,
                publicId: sessionPublicId,
                kakera: userKakera,
                rolls: userRollsInfo,
                dailyAvailable: userDailyAvailable,
              }
            : null,
        },
      });
    };

  const deckSchema = {
    description: 'Obtém deck de 15 personagens balanceados por raridade e não casados para o Waifinder',
    tags: ['Usuário (Web)'],
    querystring: {
      type: 'object',
      properties: {
        token: { type: 'string' },
        publicId: { type: 'string' },
        excludeIds: { type: 'string' },
        gender: { type: 'string', enum: ['ALL', 'FEMALE', 'MALE'] },
      },
    },
  };

  fastify.get('/api/web/waifinder/deck', { schema: deckSchema }, deckHandler);
  fastify.get('/api/web/catalog/deck', { schema: deckSchema }, deckHandler);

  /**
   * Executa um roll real no modo "Rollando" do Waifinder
   */
  fastify.post('/api/web/user/:publicId/waifinder/roll', {
    config: {
      // Lotes em massa (x3/x6/x9) disparam vários rolls seguidos do mesmo
      // usuário/IP; 40/min travava o batch. 120/min comporta vários lotes
      // x9/min sem afrouxar o mutex single-flight (abaixo).
      rateLimit: {
        max: 120,
        timeWindow: '1 minute',
      },
    },
    schema: {
      description: 'Realiza um roll real no Waifinder consumindo saldo de fazenda ou cooldown/donate',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string', maxLength: 128 } },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string', maxLength: 256 },
          gender: { type: 'string', enum: ['ALL', 'FEMALE', 'MALE'] },
          // Legado: JS antigo em cache ainda envia este campo; é aceito e ignorado.
          wishlistFilter: { type: 'string', enum: ['ALL', 'IN', 'OUT'] },
          excludeCharacterIds: {
            type: 'array',
            items: { type: 'string', maxLength: 256 },
            maxItems: 50,
          },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, gender, excludeCharacterIds } = request.body as {
        token: string;
        gender?: 'ALL' | 'FEMALE' | 'MALE';
        excludeCharacterIds?: string[];
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const userId = session.userId;

      return withBusinessSpan(
        'waifinder roll',
        { 'waifu.user.id': userIdAttr(userId), 'waifu.roll.gender_filter': gender || 'ALL' },
        async () => {
          // Mutex single-flight para impedir cliques simultâneos ou scripts concorrentes
          const lockKey = `waifinder:roll:lock:${userId}`;
          const acquired = await fastify.redis.set(lockKey, '1', 'PX', config.WAIFINDER_ROLL_LOCK_PX, 'NX');
          if (!acquired) {
            return reply.status(429).send({
              success: false,
              error: {
                code: 'ROLL_IN_PROGRESS',
                message: 'Aguarde um instante antes de realizar outro roll.',
              },
            });
          }

          const startedAt = Date.now();
          let reservation: Awaited<ReturnType<typeof reserveRavenaFarmBonus>> | null = null;
          let farmRefunded = false;

          try {
            // 1. Reserva bônus da fazenda (se houver) + lê bônus de doador e eventos (falha fechada 503 se Ravena off)
            reservation = await reserveRavenaFarmBonus(userId);

            const bonuses = buildWaifinderStepBonuses({
              donorBonuses: reservation.donorBonuses,
              farmReservedType: reservation.reserved ? reservation.type : null,
              eventRarosMult: reservation.eventRarosMult,
              eventWishMult: reservation.eventWishMult,
            });

            const genderFilter = gender === 'FEMALE' || gender === 'MALE' ? (gender as Gender) : undefined;
            const waifinderLockGroup = `waifinder:${userId}`;

            // Garante que o registro do grupo virtual não bloqueie ou cause FK (embora lock seja no Redis)
            const rollResult = await rollService.roll({
              userId,
              groupId: waifinderLockGroup,
              genderFilter,
              bonuses,
              excludeCharacterIds,
            });

            if (!rollResult.success) {
              if (reservation.reserved && reservation.type) {
                await refundRavenaFarmBonus(userId, reservation.type);
                farmRefunded = true;
              }

              const errObj: any = rollResult.error || {};
              const farmRollsAfter = farmRefunded && reservation.type === 'roll'
                ? reservation.remainingRolls + 1
                : reservation.remainingRolls;
              const farmTicketsAfter = farmRefunded && reservation.type === 'ticket'
                ? reservation.remainingTickets + 1
                : reservation.remainingTickets;

              return reply.status(400).send({
                success: false,
                error: {
                  ...errObj,
                  availableRolls: (errObj.currentRolls ?? 0) + farmRollsAfter + farmTicketsAfter,
                  maxRolls: errObj.maxRolls ?? 9,
                  farmRolls: farmRollsAfter,
                  farmTickets: farmTicketsAfter,
                },
              });
            }

            const data = rollResult.data!;
            const isMythic = Boolean(data.isMythic);
            const marriedRollRefunded = Boolean((data as any).marriedRollRefunded);

            if ((isMythic || marriedRollRefunded) && reservation.reserved && reservation.type) {
              await refundRavenaFarmBonus(userId, reservation.type);
              farmRefunded = true;
            }

            const farmRollsAfter = farmRefunded && reservation.type === 'roll'
              ? reservation.remainingRolls + 1
              : reservation.remainingRolls;
            const farmTicketsAfter = farmRefunded && reservation.type === 'ticket'
              ? reservation.remainingTickets + 1
              : reservation.remainingTickets;

            // Cada roll livre mantém seu próprio lock Redis `lock:char:waifinder:<userId>:<characterId>`
            // pelo tempo real configurado em `CLAIM_LOCK_SECONDS`, permitindo voltar ao roll anterior dentro da janela.
            // Casamento instantâneo por cota em personagem Lendário: notifica nos grupos de avisos
            if (data.instantMarriage && data.character.baseRarity === 'LEGENDARY') {
              const user = await fastify.prisma.user.findUnique({
                where: { id: userId },
                select: { name: true },
              });
              notifyRavenaLegendaryMarriage({
                character: {
                  id: data.character.id,
                  name: data.character.name,
                  series: data.character.series,
                  rarity: data.character.baseRarity,
                  imageUrl: data.character.imageUrl,
                },
                userName: user?.name || userId,
              });
            }

            if (data.keyProgress?.becameSoulmateNow) {
              const user = await fastify.prisma.user.findUnique({
                where: { id: userId },
                select: { name: true },
              });
              notifyRavenaSoulmate({
                character: {
                  id: data.character.id,
                  name: data.character.name,
                  series: data.character.series,
                  rarity: data.character.baseRarity,
                  imageUrl: data.character.imageUrl,
                },
                userName: user?.name || userId,
              });
            }

            const isMarriedNonMythic = !data.available && !data.isMythic;
            const [likeTtl, claimCooldowns, marriedStatusFlags] = await Promise.all([
              fastify.redis.ttl(`cooldown:like:${userId}:${data.character.id}`),
              cooldownService
                .getAllClaimCooldowns(userId)
                .then((state) =>
                  Object.fromEntries(
                    Object.entries(state.byRarity).map(([rarity, cd]) => [rarity, cd.remainingSeconds])
                  ) as Record<Rarity, number>
                )
                .catch(() => null),
              isMarriedNonMythic
                ? (async () => {
                    if (data.isOwner) {
                      const [activeListing, haremEntry] = await Promise.all([
                        fastify.prisma.marketListing.findFirst({
                          where: { userId, characterId: data.character.id, status: 'ACTIVE' },
                          select: { id: true },
                        }),
                        fastify.prisma.haremEntry.findFirst({
                          where: { userId, characterId: data.character.id },
                          select: { isLocked: true, collection: { select: { isLocked: true } } },
                        }),
                      ]);
                      return {
                        isListed: Boolean(activeListing),
                        isListBlocked: Boolean(haremEntry?.isLocked || haremEntry?.collection?.isLocked),
                        isCoveted: false,
                      };
                    }
                    const existingCovet = await fastify.prisma.characterCovet.findUnique({
                      where: { characterId_userId: { characterId: data.character.id, userId } },
                      select: { id: true },
                    });
                    return {
                      isListed: false,
                      isListBlocked: false,
                      isCoveted: Boolean(existingCovet),
                    };
                  })()
                : Promise.resolve({ isListed: false, isListBlocked: false, isCoveted: false }),
            ]);
            const totalAvailableRolls = data.rollsRemaining + farmRollsAfter + farmTicketsAfter;

            setAttrs({
              'waifu.waifinder.farm_reserved': Boolean(reservation.reserved && !farmRefunded),
              'waifu.waifinder.total_rolls': totalAvailableRolls,
            });

            return reply.send({
              success: true,
              data: {
                ...data,
                owner: publicPerson(data.owner),
                wishlistUsers: data.wishlistUsers.map(({ name, isStarWish }) => ({ name, isStarWish })),
                ...marriedStatusFlags,
                claimLockSeconds: config.CLAIM_LOCK_SECONDS,
                claimCooldowns,
                character: {
                  ...data.character,
                  isWishlisted: data.isWishlist,
                  isLikedToday: likeTtl > 0,
                },
                usedFarmBonus: Boolean(reservation.reserved && !farmRefunded) ? reservation.type : null,
                rolls: {
                  availableRolls: totalAvailableRolls,
                  maxRolls: data.maxRolls,
                  baseAvailableRolls: data.rollsRemaining,
                  farmRolls: farmRollsAfter,
                  farmTickets: farmTicketsAfter,
                  secondsToNext: data.nextRollSeconds,
                  fullRechargeSeconds: data.fullRechargeSeconds,
                  claimLockSeconds: config.CLAIM_LOCK_SECONDS,
                },
              },
            });
          } catch (err) {
            if (reservation?.reserved && reservation.type && !farmRefunded) {
              await refundRavenaFarmBonus(userId, reservation.type);
            }
            throw err;
          } finally {
            // Intervalo mínimo entre rolls do mesmo usuário (configurável;
            // o mutex single-flight acima continua sendo a proteção real
            // contra concorrência — este piso só evita rajadas seguidas).
            const elapsed = Date.now() - startedAt;
            const remainingLockMs = Math.max(0, config.WAIFINDER_ROLL_MIN_INTERVAL_MS - elapsed);
            if (remainingLockMs > 0) {
              await fastify.redis.pexpire(lockKey, remainingLockMs).catch(() => {});
            } else {
              await fastify.redis.del(lockKey).catch(() => {});
            }
          }
        }
      );
    },
  });

  /**
   * Realiza o casamento com o personagem ativo sorteado no Waifinder
   */
  fastify.post('/api/web/user/:publicId/waifinder/marry', {
    config: {
      rateLimit: {
        max: 25,
        timeWindow: '1 minute',
      },
    },
    schema: {
      description: 'Casa com o personagem atualmente rolado no Waifinder respeitando limites e cooldowns por raridade',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string', maxLength: 128 } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string', maxLength: 256 },
          characterId: { type: 'string', minLength: 1, maxLength: 128 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId } = request.body as { token: string; characterId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const userId = session.userId;

      return withBusinessSpan(
        'waifinder marry',
        { 'waifu.user.id': userIdAttr(userId) },
        async () => {
          const claimedInGroup = await resolveUserLatestGroupId(fastify.prisma, userId);
          const user = await fastify.prisma.user.findUnique({
            where: { id: userId },
            select: { name: true, platform: true },
          });

          await userService.ensureUserAndGroup({
            userId,
            groupId: claimedInGroup,
            name: user?.name,
            platform: user?.platform || 'WHATSAPP',
          });

          // Segurança via lock exclusivo `lock:char:waifinder:<userId>:<characterId>` com TTL real (`CLAIM_LOCK_SECONDS`).
          // Garante que apenas personagens rolados por este usuário no Waifinder dentro da janela possam casar.
          const marryResult = await marryService.marry({
            userId,
            groupId: claimedInGroup,
            lockGroupId: `waifinder:${userId}`,
            characterId,
          });

          if (!marryResult.success) {
            if (marryResult.error?.code === 'LOCK_EXPIRED') {
              const windowStr = config.CLAIM_LOCK_SECONDS >= 60
                ? `${Math.floor(config.CLAIM_LOCK_SECONDS / 60)} minuto(s)`
                : `${config.CLAIM_LOCK_SECONDS} segundos`;
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'LOCK_EXPIRED',
                  message: `A janela de ${windowStr} para casar expirou ou este personagem não foi rolado por você no Waifinder.`,
                },
              });
            }
            return reply.status(400).send({
              ...marryResult,
              error: { ...marryResult.error, owner: publicPerson(marryResult.error?.owner) },
            });
          }

          if (marryResult.data?.character?.rarity === 'LEGENDARY') {
            notifyRavenaLegendaryMarriage({
              character: {
                id: marryResult.data.character.id,
                name: marryResult.data.character.name,
                series: marryResult.data.character.series,
                rarity: marryResult.data.character.rarity,
                imageUrl: marryResult.data.character.imageUrl,
              },
              userName: user?.name || userId,
            });
          }

          return reply.send(marryResult);
        }
      );
    },
  });

  /**
   * Consulta histórico de notificações do usuário
   */
  fastify.get('/api/web/user/:publicId/notifications', {
    schema: {
      description: 'Consulta lista paginada de notificações do usuário com contagem de não lidas',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
          page: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
          unreadOnly: { type: 'boolean', default: false },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, page, limit, unreadOnly } = request.query as {
        token: string;
        page?: number;
        limit?: number;
        unreadOnly?: boolean;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const [result, mutedTypes] = await Promise.all([
        notificationService.getUserNotifications(session.userId, {
          page: page ? Number(page) : 1,
          limit: limit ? Number(limit) : 20,
          unreadOnly: Boolean(unreadOnly),
        }),
        notificationService.getMutedTypes(session.userId),
      ]);

      return reply.send({
        success: true,
        data: { ...result, mutedTypes },
      });
    },
  });

  /**
   * Muta ou desmuta um tipo de notificação (sem +1 e sem alerta no dispositivo)
   */
  fastify.post('/api/web/user/:publicId/notifications/mute', {
    schema: {
      description: 'Muta ou desmuta um tipo de notificação. Mutadas chegam já lidas: aparecem na lista, mas sem contador e sem alerta no dispositivo.',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string', maxLength: 128 } },
      },
      body: {
        type: 'object',
        required: ['token', 'type', 'muted'],
        additionalProperties: false,
        properties: {
          token: { type: 'string', maxLength: 256 },
          type: { type: 'string', enum: MUTABLE_NOTIFICATION_TYPES },
          muted: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, type, muted } = request.body as { token: string; type: NotificationType; muted: boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const mutedTypes = await notificationService.setTypeMuted(session.userId, type, muted);
      return reply.send({ success: true, data: { mutedTypes } });
    },
  });

  /**
   * Marca notificações como lidas
   */
  fastify.post('/api/web/user/:publicId/notifications/read', {
    schema: {
      description: 'Marca notificações específicas ou todas as pendentes como lidas',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        properties: { token: { type: 'string' } },
      },
      body: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          notificationIds: {
            type: 'array',
            items: { type: 'string' },
          },
          all: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const body = (request.body as any) || {};
      const query = (request.query as any) || {};
      const token = body.token || query.token;
      const notificationIds = body.notificationIds as string[] | undefined;
      const all = Boolean(body.all);

      if (!token) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Token de sessão obrigatório.' },
        });
      }

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      if (all) {
        await notificationService.markAllAsRead(session.userId);
      } else {
        await notificationService.markAsRead(session.userId, notificationIds);
      }

      return reply.send({
        success: true,
        data: { message: 'Notificações marcadas como lidas.' },
      });
    },
  });

  /**
   * Resumo diário e semanal do usuário autenticado (estatísticas, DR e contadores)
   */
  fastify.post('/api/web/user/:publicId/daily', {
    schema: {
      description: 'Resgata a recompensa diária de Zinthos pela interface web (sem comando no WhatsApp)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida. Gere um novo link no WhatsApp.' },
        });
      }

      const result = await withBusinessSpan(
        'web kakera daily',
        { 'waifu.user.id': userIdAttr(session.userId) },
        () => kakeraService.claimDaily(session.userId)
      );

      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  fastify.get('/api/web/user/:publicId/summary', {
    schema: {
      description: 'Retorna estatísticas consolidadas do usuário: divórcios diários com DR, casamentos, custos de hospedagem, classificados, DR de lendários, pity semanal (falta de lendário e cotas de investimento), o resgate diário (!mu-diario) com a memória de cálculo e o CD de casamento (claim) por raridade',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: {
          publicId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const userId = session.userId;
      const user = await fastify.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          kakera: true,
          lastActiveAt: true,
          updatedAt: true,
          legendaryPityWeeks: true,
        },
      });

      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const dailyCycle = divorceService.getDailyCycleInfo();
      const weeklyCycle = cooldownService.getWeeklyCycleInfo();

      // Divórcios diários por raridade
      const rarities: Rarity[] = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];
      const dailyDivorceCounts = await Promise.all(
        rarities.map(async (r) => {
          const count = await divorceService.getDailyDivorceCount(userId, r);
          const currentRate = getDailyDivorceRate(count === 0 ? 1 : count);
          const nextRate = getDailyDivorceRate(count + 1);
          return {
            rarity: r,
            count,
            currentRate,
            nextRate,
          };
        })
      );
      const divorceSummary: Record<string, { count: number; currentRate: number; nextRate: number }> = {};
      let totalDailyDivorces = 0;
      for (const item of dailyDivorceCounts) {
        divorceSummary[item.rarity] = {
          count: item.count,
          currentRate: item.currentRate,
          nextRate: item.nextRate,
        };
        totalDailyDivorces += item.count;
      }

      // Casamentos hoje, na semana e total
      const [todayMarriages, weekMarriages, totalHaremEntries] = await Promise.all([
        fastify.prisma.haremEntry.count({
          where: {
            userId,
            claimedAt: { gte: dailyCycle.currentCycleStart },
          },
        }),
        fastify.prisma.haremEntry.count({
          where: {
            userId,
            claimedAt: { gte: weeklyCycle.currentCycleStart },
          },
        }),
        fastify.prisma.haremEntry.findMany({
          where: { userId },
          select: {
            characterId: true,
            keys: true,
            character: {
              select: {
                baseRarity: true,
                isMythic: true,
              },
            },
          },
        }),
      ]);

      // Classificados & Ofertas
      const [activeListings, soldListings, pendingOffersReceived, pendingOffersSent] = await Promise.all([
        fastify.prisma.marketListing.count({
          where: { userId, status: 'ACTIVE' },
        }),
        fastify.prisma.marketListing.count({
          where: { userId, status: 'COMPLETED' },
        }),
        fastify.prisma.marketOffer.count({
          where: { sellerId: userId, status: 'PENDING' },
        }),
        fastify.prisma.marketOffer.count({
          where: { buyerId: userId, status: 'PENDING' },
        }),
      ]);

      // DR de Lendários na semana
      const weeklyLegCount = await rollService.getWeeklyLegendaryCount(userId);
      const weeklyHardCap = config.WEEKLY_LEGENDARY_HARD_CAP ?? 8;
      const weeklyLegMultiplier = calculateWeeklyLegendaryMultiplier(weeklyLegCount, weeklyHardCap);
      const isLegBlocked = weeklyLegMultiplier <= 0;

      // Pity semanal: falta de lendário (por usuário) e cotas de investimento sem sorte na semana
      const pityInvestments = await fastify.prisma.characterInvestment.findMany({
        where: { userId, pityWeeks: { gt: 0 } },
        select: {
          characterId: true,
          shares: true,
          pityWeeks: true,
          character: { select: { name: true, baseRarity: true } },
        },
        orderBy: [{ pityWeeks: 'desc' }, { shares: 'desc' }],
      });
      const ownedCharacterIds = new Set(totalHaremEntries.map((entry) => entry.characterId));
      const legendaryPityWeeks = Math.max(
        0,
        Math.min(config.ROLL_LEGENDARY_PITY_MAX_WEEKS, user.legendaryPityWeeks ?? 0)
      );
      const legendaryPityMultiplier = calculateLegendaryPityMultiplier(legendaryPityWeeks);
      const baseLegendaryCap = getLegendaryChanceCap();
      const effectiveLegendaryCap = calculateEffectiveLegendaryCap(baseLegendaryCap, legendaryPityMultiplier);
      const cotaPityItems = pityInvestments.map((inv) => {
        const isOwner = ownedCharacterIds.has(inv.characterId);
        const weeks = Math.max(0, Math.min(config.ROLL_COTA_PITY_MAX_WEEKS, inv.pityWeeks ?? 0));
        const bonus = calculateCotaPityBonus(weeks, inv.shares, isOwner);
        return {
          characterId: inv.characterId,
          name: inv.character?.name ?? null,
          baseRarity: inv.character?.baseRarity ?? 'COMMON',
          shares: inv.shares,
          weeks,
          maxWeeks: config.ROLL_COTA_PITY_MAX_WEEKS,
          isOwner,
          bonusPercent: Number((bonus * 100).toFixed(2)),
        };
      });

      // Custos de Hospedagem
      const now = Date.now();
      const lastActiveTime = user.lastActiveAt
        ? new Date(user.lastActiveAt).getTime()
        : new Date(user.updatedAt).getTime();
      const graceMs = config.HOSTING_GRACE_HOURS * 3600 * 1000;
      const offlineMs = Math.max(0, now - lastActiveTime);
      const isInactive = offlineMs > graceMs;
      let multiplier = 1.0;
      let extraDays = 0;
      let rates = activeHostingRates;

      if (isInactive) {
        extraDays = Math.floor((offlineMs - graceMs) / (24 * 3600 * 1000));
        multiplier = calculateInactiveMultiplier(
          offlineMs,
          graceMs,
          config.HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT,
          config.HOSTING_INACTIVE_MAX_MULTIPLIER
        );
        rates = {
          COMMON: Math.round(inactiveHostingRates.COMMON * multiplier),
          UNCOMMON: Math.round(inactiveHostingRates.UNCOMMON * multiplier),
          RARE: Math.round(inactiveHostingRates.RARE * multiplier),
          EPIC: Math.round(inactiveHostingRates.EPIC * multiplier),
          LEGENDARY: Math.round(inactiveHostingRates.LEGENDARY * multiplier),
        };
      }

      // Soulmate (10 chaves ou registro) cobrado à parte, como no HostingFeeService,
      // junto das consultas do resgate diário (!mu-diario) em paralelo.
      const previousCycleStart = new Date(dailyCycle.currentCycleStart.getTime() - 24 * 60 * 60 * 1000);
      const [soulmateRows, lastDailyTx, dailyWishlistCount, lastHostingTx] = await Promise.all([
        fastify.prisma.soulmate.findMany({
          where: { userId },
          select: { characterId: true },
        }),
        fastify.prisma.kakeraTransaction.findFirst({
          where: { userId, reason: 'DAILY_REWARD' },
          orderBy: { createdAt: 'desc' },
          select: { amount: true, createdAt: true, metadata: true },
        }),
        fastify.prisma.wishlistEntry.count({ where: { userId } }),
        fastify.prisma.kakeraTransaction.findFirst({
          where: { userId, reason: 'HOSTING_FEE', createdAt: { gte: previousCycleStart } },
          orderBy: { createdAt: 'desc' },
          select: { amount: true, metadata: true },
        }),
      ]);
      const soulmateSet = new Set(soulmateRows.map((s) => s.characterId));
      const soulmateKeys = config.SOULMATE_KEYS_REQUIRED ?? 10;
      const chargedEntries = totalHaremEntries
        .filter((entry) => !entry.character?.isMythic)
        .map((entry) => ({
          rarity: ((entry.character?.baseRarity || 'COMMON').toUpperCase()) as Rarity,
          isSoulmate: (entry.keys ?? 1) >= soulmateKeys || soulmateSet.has(entry.characterId),
        }));
      const hostingComputed = computeHostingCosts(chargedEntries, rates);
      const rarityCounts = hostingComputed.counts;
      const rarityCosts = hostingComputed.costs;
      const countedWaifus = chargedEntries.length;
      const totalDailyCost = hostingComputed.totalCost;

      const claimedToday = Boolean(
        lastDailyTx && new Date(lastDailyTx.createdAt).getTime() >= dailyCycle.currentCycleStart.getTime()
      );
      const lastDailyMeta = (lastDailyTx?.metadata || {}) as any;

      // Sequência do próximo resgate (mesma regra do claimDaily/nextStreak)
      const nextStreak = lastDailyTx
        ? kakeraService.nextStreak(lastDailyTx, dailyCycle.currentCycleStart)
        : 1;
      const nextStreakBonusPercent = DAILY_STREAK_BONUS_PERCENT[nextStreak] ?? 0;

      // Faixa da base do próximo resgate (base ± variância, com piso)
      const nextBaseMid = Math.max(DAILY_MIN_BASE_AMOUNT, Math.round(config.DAILY_KAKERA_AMOUNT));
      const nextBaseMin = Math.max(DAILY_MIN_BASE_AMOUNT, Math.round(config.DAILY_KAKERA_AMOUNT - config.DAILY_KAKERA_VARIANCE));
      const nextBaseMax = Math.max(DAILY_MIN_BASE_AMOUNT, Math.round(config.DAILY_KAKERA_AMOUNT + config.DAILY_KAKERA_VARIANCE));

      // Bônus da wishlist no próximo resgate
      const nextWishlistMultiplier = Math.min(
        WISHLIST_DAILY_MULTIPLIER_CAP,
        1 + dailyWishlistCount / WISHLIST_DAILY_BONUS_DIVISOR
      );
      const nextWishlistBonusAmount = Math.round(nextBaseMid * (dailyWishlistCount / WISHLIST_DAILY_BONUS_DIVISOR));

      // Bônus de hospedagem no próximo resgate (% da última taxa ativa paga)
      const nextHostingBonusPercent = DAILY_HOSTING_BONUS_PERCENT[nextStreak] ?? 0;
      let nextHostingFeePaid = 0;
      if (nextHostingBonusPercent > 0) {
        const isInactiveFee = Boolean((lastHostingTx?.metadata as any)?.isInactive);
        if (lastHostingTx && !isInactiveFee) {
          nextHostingFeePaid = Math.max(0, -lastHostingTx.amount);
        }
      }
      const nextHostingBonusAmount = Math.round(nextHostingFeePaid * (nextHostingBonusPercent / 100));

      const nextStreakBonusAmount = Math.round(nextBaseMid * (nextStreakBonusPercent / 100));

      // Zinthos de Mineração: pool diária de roll + ganho atual por roll
      const [miningPool, miningPreview, claimCooldownState] = await Promise.all([
        cooldownService.getRollPoolRemaining(userId).catch(() => ({
          poolLimit: config.ROLL_DAILY_POOL,
          remaining: config.ROLL_DAILY_POOL,
          collected: 0,
          percentRemaining: 100,
          exhausted: false,
        })),
        rollService.getRollRewardPreview(userId, { wishlistCount: dailyWishlistCount, lastDailyTx }).catch(() => null),
        // CD de casamento (claim) por raridade: falha de Redis não derruba a aba inteira
        cooldownService.getAllClaimCooldowns(userId).catch(() => null),
      ]);
      // Shape completo por raridade (duração total + horário de liberação) para o card do Resumo
      const claimCooldowns = claimCooldownState
        ? {
            active: claimCooldownState.active,
            remainingSeconds: claimCooldownState.remainingSeconds,
            byRarity: Object.fromEntries(
              Object.entries(claimCooldownState.byRarity).map(([rarity, cd]) => [
                rarity,
                {
                  active: cd.active,
                  remainingSeconds: cd.remainingSeconds,
                  retryAfter: cd.retryAfter ? cd.retryAfter.toISOString() : null,
                  cooldownSeconds: cd.cooldownSeconds,
                },
              ])
            ),
          }
        : null;
      const estimateForBase = (base: number) =>
        base
        + Math.round(base * (nextStreakBonusPercent / 100))
        + Math.round(base * (dailyWishlistCount / WISHLIST_DAILY_BONUS_DIVISOR))
        + nextHostingBonusAmount;
      const nextEstimateMin = estimateForBase(nextBaseMin);
      const nextEstimateMid = estimateForBase(nextBaseMid);
      const nextEstimateMax = estimateForBase(nextBaseMax);

      setAttrs({
        'waifu.daily.claimed_today': claimedToday,
        'waifu.daily.projection_streak': nextStreak,
        'waifu.daily.projection_amount': nextEstimateMid,
        'waifu.pity.legendary_weeks': legendaryPityWeeks,
        'waifu.pity.cota_items': cotaPityItems.length,
      });

      return reply.send({
        success: true,
        data: {
          userName: user.name,
          kakera: user.kakera,
          dailyCycle: {
            currentCycleStart: dailyCycle.currentCycleStart.toISOString(),
            nextReset: dailyCycle.nextReset.toISOString(),
            secondsUntilReset: dailyCycle.secondsUntilReset,
          },
          weeklyCycle: {
            currentCycleStart: weeklyCycle.currentCycleStart.toISOString(),
            nextReset: weeklyCycle.nextReset.toISOString(),
            secondsUntilReset: weeklyCycle.secondsUntilReset,
          },
          divorces: {
            totalToday: totalDailyDivorces,
            rarities: divorceSummary,
          },
          marriages: {
            today: todayMarriages,
            thisWeek: weekMarriages,
            total: totalHaremEntries.length,
          },
          market: {
            activeListings,
            soldListings,
            pendingOffersReceived,
            pendingOffersSent,
          },
          weeklyLegendaryDR: {
            weeklyCount: weeklyLegCount,
            hardCap: weeklyHardCap,
            multiplier: weeklyLegMultiplier,
            isBlocked: isLegBlocked,
          },
          pity: {
            legendary: {
              active: legendaryPityWeeks > 0,
              weeks: legendaryPityWeeks,
              maxWeeks: config.ROLL_LEGENDARY_PITY_MAX_WEEKS,
              stepPercent: config.ROLL_LEGENDARY_PITY_STEP_PERCENT,
              multiplier: legendaryPityMultiplier,
              bonusPercent: Number(((legendaryPityMultiplier - 1) * 100).toFixed(2)),
              baseCapPercent: Number((baseLegendaryCap * 100).toFixed(4)),
              effectiveCapPercent: Number((effectiveLegendaryCap * 100).toFixed(4)),
              pityCapPercent: config.ROLL_LEGENDARY_PITY_CAP_PERCENT,
            },
            cota: {
              active: cotaPityItems.length > 0,
              maxWeeks: config.ROLL_COTA_PITY_MAX_WEEKS,
              stepFreePercent: config.ROLL_COTA_PITY_STEP_FREE_PERCENT,
              stepMarriedPercent: config.ROLL_COTA_PITY_STEP_MARRIED_PERCENT,
              items: cotaPityItems,
            },
          },
          hostingCost: {
            isInactive,
            multiplier,
            extraDays,
            totalCost: totalDailyCost,
            baseCost: hostingComputed.baseCost,
            overload: hostingComputed.overload,
            rates: hostingComputed.rates,
            counts: rarityCounts,
            costs: rarityCosts,
            totalWaifus: countedWaifus,
          },
          mining: {
            pool: miningPool,
            preview: miningPreview,
          },
          claimCooldowns,
          dailyReward: {
            claimedToday,
            claimedAt: claimedToday && lastDailyTx ? lastDailyTx.createdAt.toISOString() : null,
            lastClaim: lastDailyTx
              ? {
                  amount: lastDailyTx.amount,
                  streak: typeof lastDailyMeta.streak === 'number' ? lastDailyMeta.streak : null,
                  baseAmount: typeof lastDailyMeta.baseAmount === 'number' ? lastDailyMeta.baseAmount : null,
                  streakBonusAmount: typeof lastDailyMeta.streakBonusAmount === 'number' ? lastDailyMeta.streakBonusAmount : null,
                  bonusPercent: typeof lastDailyMeta.bonusPercent === 'number' ? lastDailyMeta.bonusPercent : null,
                  wishlistCount: typeof lastDailyMeta.wishlistCount === 'number' ? lastDailyMeta.wishlistCount : null,
                  wishlistBonusAmount: typeof lastDailyMeta.wishlistBonusAmount === 'number' ? lastDailyMeta.wishlistBonusAmount : null,
                  hostingFeePaid: typeof lastDailyMeta.hostingFeePaid === 'number' ? lastDailyMeta.hostingFeePaid : null,
                  hostingBonusPercent: typeof lastDailyMeta.hostingBonusPercent === 'number' ? lastDailyMeta.hostingBonusPercent : null,
                  hostingBonusAmount: typeof lastDailyMeta.hostingBonusAmount === 'number' ? lastDailyMeta.hostingBonusAmount : null,
                }
              : null,
            nextClaim: {
              streak: nextStreak,
              maxStreak: DAILY_STREAK_MAX_DAYS,
              streakBonusPercent: nextStreakBonusPercent,
              streakBonusAmount: nextStreakBonusAmount,
              baseMin: nextBaseMin,
              baseMid: nextBaseMid,
              baseMax: nextBaseMax,
              wishlistCount: dailyWishlistCount,
              wishlistMultiplier: nextWishlistMultiplier,
              wishlistBonusAmount: nextWishlistBonusAmount,
              hostingBonusPercent: nextHostingBonusPercent,
              hostingFeePaid: nextHostingFeePaid,
              hostingBonusAmount: nextHostingBonusAmount,
              estimatedMin: nextEstimateMin,
              estimatedMid: nextEstimateMid,
              estimatedMax: nextEstimateMax,
            },
            config: {
              dailyAmount: config.DAILY_KAKERA_AMOUNT,
              variance: config.DAILY_KAKERA_VARIANCE,
              minBase: DAILY_MIN_BASE_AMOUNT,
              currencyName: config.CURRENCY_NAME,
              currencyEmoji: config.CURRENCY_EMOJI,
              streakBonusPercents: DAILY_STREAK_BONUS_PERCENT,
              hostingBonusPercents: DAILY_HOSTING_BONUS_PERCENT,
            },
          },
        },
      });
    },
  });


  /**
   * Histórico diário de Zinthos coletados (feedback #156) — série temporal para
   * a aba Resumo do harém web. "Coletado" = ganho elegível (amount > 0), com a
   * mesma allowlist do ranking de ganhos (computeEarnedLeaderboard):
   * DAILY_REWARD, ROLL_CRYSTAL, DIVORCE, EVENT_REWARD, WISHLIST_BONUS,
   * SOULMATE_BONUS e ADMIN_GRANT só de donor_bonus/slots_prize/
   * report_removal_compensation. MARKET_TRADE é giro, não criação de moeda, e
   * só entra quando source=sale é pedido explicitamente. Dias em BRT
   * (America/Sao_Paulo), zero-fill, teto de 90 dias — um único usuário, sem
   * tabela/cache novo. Rota separada do /summary para trocar de filtro sem
   * rebuscar o resumo inteiro.
   */
  const ZINTHOS_HISTORY_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 };
  const ZINTHOS_HISTORY_SOURCES = ['all', 'daily', 'roll', 'divorce', 'event', 'bonus', 'grant', 'sale'] as const;
  type ZinthosHistorySource = (typeof ZINTHOS_HISTORY_SOURCES)[number];

  const zinhtosHistoryAdminGrantPredicate = Prisma.sql`(
    t.reason = 'ADMIN_GRANT'::"KakeraReason"
    AND lower(COALESCE(
      NULLIF(CASE WHEN jsonb_typeof(t.metadata->'reason') = 'string' THEN t.metadata->>'reason' END, ''),
      CASE WHEN jsonb_typeof(t.metadata->'source') = 'string' THEN t.metadata->>'source' END,
      ''
    )) IN ('donor_bonus', 'slots_prize', 'fishing_prize', 'report_removal_compensation')
  )`;
  const zinhtosHistoryEligiblePredicate = Prisma.sql`(
    t.reason IN (
      'DAILY_REWARD'::"KakeraReason",
      'ROLL_CRYSTAL'::"KakeraReason",
      'DIVORCE'::"KakeraReason",
      'EVENT_REWARD'::"KakeraReason",
      'WISHLIST_BONUS'::"KakeraReason",
      'SOULMATE_BONUS'::"KakeraReason"
    )
    OR ${zinhtosHistoryAdminGrantPredicate}
  )`;
  const zinhtosHistorySourcePredicate = (source: ZinthosHistorySource): Prisma.Sql => {
    switch (source) {
      case 'daily': return Prisma.sql`t.reason = 'DAILY_REWARD'::"KakeraReason"`;
      case 'roll': return Prisma.sql`t.reason = 'ROLL_CRYSTAL'::"KakeraReason"`;
      case 'divorce': return Prisma.sql`t.reason = 'DIVORCE'::"KakeraReason"`;
      case 'event': return Prisma.sql`t.reason = 'EVENT_REWARD'::"KakeraReason"`;
      case 'bonus': return Prisma.sql`t.reason IN ('WISHLIST_BONUS'::"KakeraReason", 'SOULMATE_BONUS'::"KakeraReason")`;
      case 'grant': return zinhtosHistoryAdminGrantPredicate;
      case 'sale': return Prisma.sql`t.reason = 'MARKET_TRADE'::"KakeraReason"`;
      default: return zinhtosHistoryEligiblePredicate;
    }
  };

  fastify.get('/api/web/user/:publicId/zinthos-history', {
    schema: {
      description: 'Histórico diário de Zinthos coletados (ganhos elegíveis) nos últimos 7/30/90 dias, por dia em BRT, com filtro de fonte',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          range: { type: 'string', enum: ['7d', '30d', '90d'], default: '7d' },
          source: { type: 'string', enum: [...ZINTHOS_HISTORY_SOURCES], default: 'all' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, range = '7d', source = 'all' } = request.query as {
        token: string;
        range?: string;
        source?: ZinthosHistorySource;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const daysCount = ZINTHOS_HISTORY_DAYS[range] ?? 7;
      const sourceFilter: ZinthosHistorySource = (ZINTHOS_HISTORY_SOURCES as readonly string[]).includes(source)
        ? source
        : 'all';

      const rows = await fastify.prisma.$queryRaw<Array<{ date: string; total: bigint | number }>>`
        SELECT
          to_char(day, 'YYYY-MM-DD') AS date,
          COALESCE(SUM(t.amount), 0)::bigint AS total
        FROM generate_series(
          date_trunc('day', NOW() AT TIME ZONE 'America/Sao_Paulo') - (${daysCount} - 1) * interval '1 day',
          date_trunc('day', NOW() AT TIME ZONE 'America/Sao_Paulo'),
          interval '1 day'
        ) AS day
        LEFT JOIN kakera_transactions t
          ON t."userId" = ${session.userId}
          AND t.amount > 0
          AND (t."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') >= day
          AND (t."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') < day + interval '1 day'
          AND ${zinhtosHistorySourcePredicate(sourceFilter)}
        GROUP BY day
        ORDER BY day ASC
      `;

      const days = rows.map((r) => ({ date: r.date, total: Number(r.total) }));
      const total = days.reduce((acc, d) => acc + d.total, 0);
      const peak = days.reduce(
        (best, d) => (d.total > best.total ? d : best),
        days[days.length - 1] ?? { date: '', total: 0 },
      );

      setAttrs({
        'waifu.user.id': userIdAttr(session.userId),
        'waifu.zinthos_history.range': range,
        'waifu.zinthos_history.source': sourceFilter,
        'waifu.zinthos_history.total': total,
      });

      return reply.send({
        success: true,
        data: {
          range,
          source: sourceFilter,
          days,
          total,
          averagePerDay: Number((total / Math.max(1, days.length)).toFixed(2)),
          peak,
        },
      });
    },
  });

  /**
   * Consulta a estimativa de reembolso de divórcio (preview) para exibição no popup de confirmação
   */
  fastify.get('/api/web/user/:publicId/divorce/preview/:characterId', {
    schema: {
      description: 'Retorna o valor estimado de reembolso em Zinthos para divórcio antes da confirmação',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const preview = await divorceService.previewDivorce(session.userId, characterId);
      return reply.send({ success: true, data: preview });
    },
  });

  /**
   * Divórcio via sessão web do usuário
   */
  fastify.post('/api/web/user/:publicId/divorce', {
    schema: {
      description: 'Executa divórcio de um personagem pertencente ao harém do usuário autenticado por token',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId } = request.body as { token: string; characterId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida. Gere um novo link no WhatsApp.' },
        });
      }

      const result = await divorceService.divorce(session.userId, characterId);
      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  /**
   * Alterna favorita em destaque via sessão web do usuário
   */
  fastify.post('/api/web/user/:publicId/favorite', {
    schema: {
      description: 'Alterna status de favorita (máximo 5) para um personagem pertencente ao harém',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId } = request.body as { token: string; characterId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida. Gere um novo link no WhatsApp.' },
        });
      }

      const result = await haremService.setFavorite(session.userId, characterId);
      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  /**
   * Alterna status de bloqueio para um personagem pertencente ao harém
   */
  fastify.post('/api/web/user/:publicId/lock', {
    schema: {
      description: 'Alterna status de bloqueio de um personagem pertencente ao harém contra divórcio e anúncios',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId } = request.body as { token: string; characterId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida. Gere um novo link no WhatsApp.' },
        });
      }

      const result = await haremService.toggleLock(session.userId, characterId);
      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });


  /**
   * Liga/desliga o destaque de um personagem dentro de uma pasta (web)
   */
  fastify.post('/api/web/user/:publicId/collections/:collectionId/highlight', {
    schema: {
      description: 'Alterna o destaque (💫) de um personagem dentro da pasta, independente do favorito global',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: { publicId: { type: 'string' }, collectionId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
          isHighlighted: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token, characterId, isHighlighted } = request.body as { token: string; characterId: string; isHighlighted?: boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida. Gere um novo link no WhatsApp.' },
        });
      }

      try {
        const result = await collectionService.toggleHighlight(session.userId, collectionId, characterId, isHighlighted);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        return reply.status(err.statusCode || 400).send({ success: false, error: { code: err.code || 'HIGHLIGHT_ERROR', message: err.message || 'Falha ao atualizar destaque.' } });
      }
    },
  });

  /**
   * Define a ordenação manual dos personagens dentro de uma pasta (drag-and-drop, web)
   */
  fastify.put('/api/web/user/:publicId/collections/:collectionId/order', {
    schema: {
      description: 'Reordena os personagens de uma pasta pela lista ordenada de characterIds',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: { publicId: { type: 'string' }, collectionId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterIds'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          characterIds: { type: 'array', items: { type: 'string' }, minItems: 1 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token, characterIds } = request.body as { token: string; characterIds: string[] };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida. Gere um novo link no WhatsApp.' },
        });
      }

      try {
        const result = await collectionService.reorderCollectionCharacters(session.userId, collectionId, characterIds);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        return reply.status(err.statusCode || 400).send({ success: false, error: { code: err.code || 'ORDER_ERROR', message: err.message || 'Falha ao atualizar a ordem da pasta.' } });
      }
    },
  });

  /**
   * Cria uma nova coleção via painel web do usuário
   */
  fastify.post('/api/web/user/:publicId/collections', {
    schema: {
      description: 'Cria uma nova coleção de personagens (limite de 100) no harém',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'name'],
        properties: {
          token: { type: 'string' },
          name: { type: 'string', minLength: 1, maxLength: 50 },
          description: { type: 'string', maxLength: 200 },
          isPrivate: { type: 'boolean' },
          isLocked: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, name, description, isPrivate, isLocked } = request.body as { token: string; name: string; description?: string; isPrivate?: boolean; isLocked?: boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.createCollection(session.userId, name, description, undefined, { isPrivate, isLocked });
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Atualiza o nome ou descrição de uma coleção via painel web
   */
  fastify.patch('/api/web/user/:publicId/collections/:collectionId', {
    schema: {
      description: 'Atualiza o nome ou descrição de uma coleção do usuário',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: {
          publicId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
          name: { type: 'string', minLength: 1, maxLength: 50 },
          description: { type: 'string', maxLength: 200 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token, name, description } = request.body as { token: string; name?: string; description?: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.updateCollection(session.userId, collectionId, { name, description });
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Remove uma coleção via painel web
   */
  fastify.delete('/api/web/user/:publicId/collections/:collectionId', {
    schema: {
      description: 'Apaga uma coleção do usuário, retornando os personagens ao harém geral',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: {
          publicId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token } = (request.query as { token?: string }) || {};
      const bodyToken = (request.body as { token?: string })?.token;
      const actualToken = token || bodyToken;

      const session = await webSessionService.validateUserSession(publicId, actualToken);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.deleteCollection(session.userId, collectionId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Adiciona waifu a uma coleção via painel web
   */
  fastify.post('/api/web/user/:publicId/collections/:collectionId/characters', {
    schema: {
      description: 'Adiciona ou move uma waifu do harém para a coleção especificada',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'collectionId'],
        properties: {
          publicId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, collectionId } = request.params as { publicId: string; collectionId: string };
      const { token, characterId } = request.body as { token: string; characterId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.addCharacterToCollection(session.userId, collectionId, characterId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Remove waifu de sua coleção via painel web
   */
  fastify.delete('/api/web/user/:publicId/collections/characters/:characterId', {
    schema: {
      description: 'Remove uma waifu de qualquer coleção, voltando ao harém geral',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = (request.query as { token?: string }) || {};
      const bodyToken = (request.body as { token?: string })?.token;
      const actualToken = token || bodyToken;

      const session = await webSessionService.validateUserSession(publicId, actualToken);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await collectionService.removeCharacterFromCollection(session.userId, characterId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Adiciona personagem à wishlist via sessão web
   */
  fastify.post('/api/web/user/:publicId/wishlist', {
    schema: {
      description: 'Adiciona um personagem à lista de desejos do usuário autenticado por token',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
          isStarWish: { type: 'boolean', default: false },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId, isStarWish = false } = request.body as {
        token: string;
        characterId: string;
        isStarWish?: boolean;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await wishlistService.addToWishlist(session.userId, characterId, isStarWish);
      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  /**
   * Remove personagem da wishlist via sessão web
   */
  fastify.delete('/api/web/user/:publicId/wishlist/:characterId', {
    schema: {
      description: 'Remove um personagem da lista de desejos do usuário autenticado por token',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await wishlistService.removeFromWishlist(session.userId, characterId);
      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  /**
   * Remove todas as personagens casadas (ou apenas as casadas com o próprio usuário) da wishlist via sessão web
   */
  fastify.delete('/api/web/user/:publicId/wishlist/married', {
    schema: {
      description: 'Remove personagens que já estão casadas da lista de desejos do usuário',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
          onlySelf: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, onlySelf } = request.query as { token: string; onlySelf?: string | boolean };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const isOnlySelf = onlySelf === 'true' || onlySelf === true || onlySelf === '1';
      const result = await wishlistService.clearMarried(session.userId, isOnlySelf);
      return reply.send(result);
    },
  });

  /**
   * Lista as sugestões enviadas pelo usuário
   */
  fastify.get('/api/web/user/:publicId/suggestions', {
    schema: {
      description: 'Lista histórico de sugestões enviadas pelo usuário autenticado',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const suggestions = await suggestionService.listUserSuggestions(session.userId);
      const blockInfo = await suggestionService.getUserSuggestionBlock(session.userId);
      return reply.send({
        success: true,
        data: {
          suggestions,
          isBlocked: Boolean(blockInfo),
          blockInfo: blockInfo ? { duration: blockInfo.duration, expiresAt: blockInfo.expiresAt, reason: blockInfo.reason } : null,
        },
      });
    },
  });

  /**
   * Mensagens do harém do ciclo atual (ou histórico) do dono da sessão.
   */
  fastify.get('/api/web/user/:publicId/harem-messages', {
    schema: {
      description: 'Lista mensagens do harém (ciclo atual por padrão) do dono da sessão',
      tags: ['Usuário (Web)'],
      params: { type: 'object', required: ['publicId'], properties: { publicId: { type: 'string' } } },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
          scope: { type: 'string', enum: ['current', 'all'] },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, scope, limit } = request.query as { token: string; scope?: string; limit?: number };
      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' } });
      }
      const result = await haremMessageService.listForUser(session.userId, {
        onlyCurrentCycle: scope !== 'all',
        limit: limit ?? 50,
      });
      return reply.send({ success: true, data: result });
    },
  });

  fastify.post('/api/web/user/:publicId/harem-messages/:messageId/reaction', {
    schema: {
      description: 'Alterna like/dislike de uma mensagem do harém do dono da sessão',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'messageId'],
        properties: { publicId: { type: 'string' }, messageId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'reaction'],
        additionalProperties: false,
        properties: { token: { type: 'string' }, reaction: { type: 'string', enum: ['LIKE', 'DISLIKE'] } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, messageId } = request.params as { publicId: string; messageId: string };
      const { token, reaction } = request.body as { token: string; reaction: 'LIKE' | 'DISLIKE' };
      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' } });
      }
      try {
        const updated = await haremMessageService.setReaction(session.userId, messageId, reaction);
        return reply.send({ success: true, data: { id: updated.id, reaction: updated.reaction } });
      } catch (err: any) {
        if (err?.code === 'MESSAGE_NOT_FOUND') {
          return reply.status(404).send({ success: false, error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/:publicId/harem-messages/:messageId/audio', {
    schema: {
      description: 'Gera (sob demanda, cacheado) e devolve o áudio TTS da mensagem do harém do dono da sessão',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'messageId'],
        properties: { publicId: { type: 'string' }, messageId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, messageId } = request.params as { publicId: string; messageId: string };
      const { token } = request.body as { token: string };
      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' } });
      }
      try {
        const audioUrl = await haremMessageService.ensureAudio(session.userId, messageId);
        return reply.send({ success: true, data: { id: messageId, audioUrl } });
      } catch (err: any) {
        if (err?.code === 'MESSAGE_NOT_FOUND') {
          return reply.status(404).send({ success: false, error: { code: err.code, message: err.message } });
        }
        if (err?.code === 'TTS_FAILED') {
          return reply.status(503).send({ success: false, error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/:publicId/harem-messages/:messageId/public', {
    schema: {
      description: 'Marca uma mensagem do harém do dono da sessão como pública (visível no harém público) ou privada',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'messageId'],
        properties: { publicId: { type: 'string' }, messageId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'isPublic'],
        additionalProperties: false,
        properties: { token: { type: 'string' }, isPublic: { type: 'boolean' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, messageId } = request.params as { publicId: string; messageId: string };
      const { token, isPublic } = request.body as { token: string; isPublic: boolean };
      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' } });
      }
      try {
        const updated = await haremMessageService.setPublic(session.userId, messageId, isPublic);
        return reply.send({ success: true, data: { id: updated.id, isPublic: updated.isPublic } });
      } catch (err: any) {
        if (err?.code === 'MESSAGE_NOT_FOUND') {
          return reply.status(404).send({ success: false, error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  });

  /**
   * Mensagens públicas do ciclo atual de um usuário — sem sessão (harém público).
   */
  fastify.get('/api/web/harem-messages/public', {
    schema: {
      description: 'Mensagens públicas do ciclo atual de um usuário (harém público)',
      tags: ['Usuário (Web)'],
      querystring: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.query as { publicId: string };
      const userId = await haremMessageService.findUserIdByPublicId(publicId);
      if (!userId) {
        return reply.status(404).send({ success: false, error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' } });
      }
      const data = await haremMessageService.listPublicForUser(userId);
      return reply.send({ success: true, data });
    },
  });

  fastify.post('/api/web/user/:publicId/harem-messages/:messageId/seen', {
    schema: {
      description: 'Marca uma mensagem do harém do dono da sessão como vista',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'messageId'],
        properties: { publicId: { type: 'string' }, messageId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, messageId } = request.params as { publicId: string; messageId: string };
      const { token } = request.body as { token: string };
      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({ success: false, error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' } });
      }
      try {
        const updated = await haremMessageService.markSeen(session.userId, messageId);
        return reply.send({ success: true, data: { id: updated.id, seenAt: updated.seenAt } });
      } catch (err: any) {
        if (err?.code === 'MESSAGE_NOT_FOUND') {
          return reply.status(404).send({ success: false, error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  });

  /**
   * Cancela uma sugestão pendente enviada pelo próprio usuário
   */
  fastify.delete('/api/web/user/:publicId/suggestions/:suggestionId', {
    schema: {
      description: 'Cancela uma sugestão pendente do próprio usuário (remove a sugestão e a mensagem do Telegram)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'suggestionId'],
        additionalProperties: false,
        properties: { publicId: { type: 'string' }, suggestionId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, suggestionId } = request.params as { publicId: string; suggestionId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await suggestionService.cancelUserSuggestion(session.userId, suggestionId);
      return reply.send(result);
    },
  });

  /**
   * Envia sugestão de raridade, nova foto ou novo personagem
   */
  fastify.post('/api/web/user/:publicId/suggestions', {
    schema: {
      description: 'Envia sugestão de nova raridade, nova imagem ou cadastro de novo personagem',
      tags: ['Usuário (Web)'],
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };

      if (request.isMultipart()) {
        const parts = request.parts();
        let token = '';
        let characterId = '';
        let characterName = '';
        let series = '';
        let description = '';
        let type = '';
        let suggestedName = '';
        let suggestedSeries = '';
        let suggestedGender: any = null;
        let suggestedDescription = '';
        let suggestedPersonality = '';
        let suggestedTags: string[] = [];
        let suggestedRarity = '';
        let suggestedRank: number | undefined;
        let action: 'ADD' | 'DELETE' | 'REPLACE' = 'ADD';
        let targetPhoto = '';
        let reason = '';
        let confirmationPhrase = '';
        let imageBuffer: Buffer | null = null;
        const imageBuffers: Buffer[] = [];

        for await (const part of parts) {
          if (part.type === 'field') {
            if (part.fieldname === 'token') token = String(part.value);
            if (part.fieldname === 'characterId') characterId = String(part.value);
            if (part.fieldname === 'characterName' || part.fieldname === 'name') characterName = String(part.value);
            if (part.fieldname === 'series') series = String(part.value);
            if (part.fieldname === 'description') description = String(part.value);
            if (part.fieldname === 'type') type = String(part.value);
            if (part.fieldname === 'suggestedName') suggestedName = String(part.value);
            if (part.fieldname === 'suggestedSeries') suggestedSeries = String(part.value);
            if ((part.fieldname === 'suggestedGender' || part.fieldname === 'gender') && ['FEMALE', 'MALE', 'OTHER'].includes(String(part.value).toUpperCase())) {
              suggestedGender = String(part.value).toUpperCase() as any;
            }
            if (part.fieldname === 'suggestedDescription') suggestedDescription = String(part.value);
            if (part.fieldname === 'suggestedPersonality' || part.fieldname === 'personality') suggestedPersonality = String(part.value);
            if (part.fieldname === 'suggestedTags') {
              suggestedTags = String(part.value).split(',').map((t) => t.trim()).filter(Boolean);
            }
            if (part.fieldname === 'suggestedRarity' || part.fieldname === 'rarity') suggestedRarity = String(part.value);
            if (['suggestedRank', 'suggestedMudaeRank', 'mudaeRank', 'rank'].includes(part.fieldname)) {
              const parsed = parseSuggestedRank(part.value);
              if (parsed !== undefined) suggestedRank = parsed;
            }
            if (part.fieldname === 'action' || part.fieldname === 'photoAction') {
              const act = String(part.value).toUpperCase();
              if (act === 'DELETE' || act === 'DELETE_PHOTO') action = 'DELETE';
              else if (act === 'REPLACE' || act === 'REPLACE_PHOTO') action = 'REPLACE';
              else action = 'ADD';
            }
            if (part.fieldname === 'targetPhoto') targetPhoto = String(part.value);
            if (part.fieldname === 'reason') reason = String(part.value);
            if (part.fieldname === 'confirmationPhrase') confirmationPhrase = String(part.value);
          } else if (part.type === 'file' && (part.fieldname === 'image' || part.fieldname === 'photo')) {
            const buf = await part.toBuffer();
            imageBuffer = buf;
            imageBuffers.push(buf);
          }
        }

        const session = publicId === 'token-session'
          ? await webSessionService.validateTokenOnly(token)
          : await webSessionService.validateUserSession(publicId, token);
        if (!session.valid || !session.userId) {
          return reply.status(401).send({
            success: false,
            error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
          });
        }

        await suggestionService.assertUserNotBlocked(session.userId);

        const checkConfirmationPhrase = (phrase: string) => {
          const norm = (phrase || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          return norm === 'personagem casado criar versao lendaria';
        };

        if (type === 'NEW_CHARACTER') {
          // Personagem de origem já Lendário => não existe upgrade, as travas de casado não se aplicam
          const originCharacter = characterId ? await characterService.findCharacter(characterId) : null;
          const wasMarried = (characterId && originCharacter?.baseRarity !== 'LEGENDARY')
            ? await suggestionService.wasCharacterEverMarried(characterId)
            : false;
          if (wasMarried && suggestedRarity === 'LEGENDARY') {
            if (!imageBuffer || imageBuffer.length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'PHOTO_REQUIRED_FOR_LEGENDARY',
                  message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, será criado um NOVO personagem e o envio de uma nova foto é obrigatório.',
                },
              });
            }
            if (!checkConfirmationPhrase(confirmationPhrase)) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'CONFIRMATION_PHRASE_REQUIRED',
                  message: 'É obrigatório escrever a frase "Personagem casado, criar versão lendária" para prosseguir.',
                },
              });
            }
          }

          const suggestion = await suggestionService.submitNewCharacterSuggestion(session.userId, {
            name: characterName,
            series,
            rarity: (suggestedRarity || 'COMMON') as Rarity,
            gender: suggestedGender || undefined,
            description,
            reason,
            imageBuffer: imageBuffer || undefined,
            originCharacterId: characterId || undefined,
          });
          return reply.send({
            success: true,
            data: {
              message: 'Sugestão de novo personagem enviada com sucesso! A equipe irá avaliar.',
              suggestion,
            },
          });
        } else if (type === 'EDIT') {
          const originCharacter = characterId ? await characterService.findCharacter(characterId) : null;
          const wasMarried = (characterId && originCharacter?.baseRarity !== 'LEGENDARY')
            ? await suggestionService.wasCharacterEverMarried(characterId)
            : false;
          if (wasMarried) {
            const normalizedReason = (reason || '')
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .toLowerCase();
            const attemptsLegendaryInReason = /\b(lenda\w*|legend\w*|upgrade\w*|subir raridade|aumentar raridade|mudar raridade|virar lenda\w*|passar pra lenda\w*|bota.*lenda\w*|coloca.*lenda\w*|p[oõ]e.*lenda\w*)/i.test(
              normalizedReason
            );
            if (attemptsLegendaryInReason && suggestedRarity !== 'LEGENDARY') {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'MARRIED_CHARACTER_MAX_EPIC',
                  message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Pedidos de alteração para Lendário não podem ser feitos via justificativa ou edição de dados.',
                },
              });
            }
          }

          if (wasMarried && suggestedRarity === 'LEGENDARY') {
            if (!imageBuffer || imageBuffer.length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'PHOTO_REQUIRED_FOR_LEGENDARY',
                  message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, será criado um NOVO personagem e o envio de uma nova foto é obrigatório.',
                },
              });
            }
            if (!checkConfirmationPhrase(confirmationPhrase)) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'CONFIRMATION_PHRASE_REQUIRED',
                  message: 'É obrigatório escrever a frase "Personagem casado, criar versão lendária" para prosseguir.',
                },
              });
            }
            const char = originCharacter;
            const suggestion = await suggestionService.submitNewCharacterSuggestion(session.userId, {
              name: (suggestedName || characterName || char?.name || '').trim(),
              series: (suggestedSeries || series || char?.series || '').trim(),
              rarity: 'LEGENDARY',
              gender: suggestedGender || char?.gender || undefined,
              description: suggestedDescription || description || char?.description || undefined,
              reason: reason ? `[Versão Lendária] ${reason.trim()}` : '[Versão Lendária]',
              imageBuffer,
              originCharacterId: characterId,
            });
            return reply.send({
              success: true,
              data: {
                message: 'Como o personagem já foi casado, sua sugestão foi registrada para a criação de um NOVO personagem na versão Lendária! A moderação irá analisar.',
                suggestion,
              },
            });
          }

          const suggestion = await suggestionService.submitEditSuggestion(session.userId, characterId, {
            suggestedName: suggestedName || (characterName ? characterName : undefined),
            suggestedSeries: suggestedSeries || (series ? series : undefined),
            suggestedGender: suggestedGender || undefined,
            suggestedDescription: suggestedDescription || (description ? description : undefined),
            suggestedPersonality: suggestedPersonality || undefined,
            suggestedRarity: (suggestedRarity as Rarity) || undefined,
            suggestedTags: suggestedTags.length > 0 ? suggestedTags : undefined,
            suggestedRank,
            reason,
          });
          return reply.send({
            success: true,
            data: {
              message: 'Sugestão de alteração de dados enviada com sucesso! A moderação irá analisar.',
              suggestion,
            },
          });
        } else if (type === 'IMAGE') {
          if (imageBuffers.length > 1 && action !== 'ADD') {
            return reply.status(400).send({
              success: false,
              error: { code: 'MULTI_PHOTOS_ADD_ONLY', message: 'Várias fotos só podem ser enviadas como novas fotos (ADD).' },
            });
          }
          // Multi-foto: uma sugestão por imagem, como se enviadas separadamente.
          const suggestions = [];
          for (const buf of imageBuffers.length > 0 ? imageBuffers : [imageBuffer]) {
            suggestions.push(
              await suggestionService.submitImageSuggestion(session.userId, characterId, buf, reason, action, targetPhoto)
            );
          }
          return reply.send({
            success: true,
            data: {
              message: suggestions.length > 1
                ? `${suggestions.length} sugestões de foto enviadas para moderação!`
                : (action === 'DELETE'
                  ? 'Sugestão de exclusão de foto enviada para moderação!'
                  : (action === 'REPLACE' ? 'Sugestão de substituição de foto enviada para moderação!' : 'Sugestão de foto enviada com sucesso!')),
              suggestion: suggestions[0],
              suggestions,
            },
          });
        } else if (type === 'MARRIAGE_PHOTO') {
          const suggestion = await suggestionService.submitMarriagePhotoSuggestion(
            session.userId,
            characterId,
            imageBuffer,
            reason
          );
          return reply.send({
            success: true,
            data: {
              message: 'Sugestão de foto de casamento enviada para moderação!',
              suggestion,
            },
          });
        } else if (type === 'RARITY') {
          const originCharacter = characterId ? await characterService.findCharacter(characterId) : null;
          const wasMarried = (characterId && originCharacter?.baseRarity !== 'LEGENDARY')
            ? await suggestionService.wasCharacterEverMarried(characterId)
            : false;
          if (wasMarried) {
            const normalizedReason = (reason || '')
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .toLowerCase();
            const attemptsLegendaryInReason = /\b(lenda\w*|legend\w*|upgrade\w*|subir raridade|aumentar raridade|mudar raridade|virar lenda\w*|passar pra lenda\w*|bota.*lenda\w*|coloca.*lenda\w*|p[oõ]e.*lenda\w*)/i.test(
              normalizedReason
            );
            if (attemptsLegendaryInReason && suggestedRarity !== 'LEGENDARY') {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'MARRIED_CHARACTER_MAX_EPIC',
                  message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Pedidos de alteração para Lendário não podem ser feitos via justificativa.',
                },
              });
            }
          }

          if (wasMarried && suggestedRarity === 'LEGENDARY') {
            if (!imageBuffer || imageBuffer.length === 0) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'PHOTO_REQUIRED_FOR_LEGENDARY',
                  message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, será criado um NOVO personagem e o envio de uma nova foto é obrigatório.',
                },
              });
            }
            if (!checkConfirmationPhrase(confirmationPhrase)) {
              return reply.status(400).send({
                success: false,
                error: {
                  code: 'CONFIRMATION_PHRASE_REQUIRED',
                  message: 'É obrigatório escrever a frase "Personagem casado, criar versão lendária" para prosseguir.',
                },
              });
            }
            const char = originCharacter;
            const suggestion = await suggestionService.submitNewCharacterSuggestion(session.userId, {
              name: (characterName || char?.name || characterId).trim(),
              series: (series || char?.series || 'Indefinida').trim(),
              rarity: 'LEGENDARY',
              gender: char?.gender || undefined,
              description: char?.description || undefined,
              reason: reason ? `[Versão Lendária] ${reason.trim()}` : '[Versão Lendária]',
              imageBuffer,
              originCharacterId: characterId,
            });
            return reply.send({
              success: true,
              data: {
                message: 'Como o personagem já foi casado, sua sugestão foi registrada para a criação de um NOVO personagem na versão Lendária! A moderação irá analisar.',
                suggestion,
              },
            });
          }

          const suggestion = await suggestionService.submitRaritySuggestion(
            session.userId,
            characterId,
            suggestedRarity as Rarity,
            reason
          );
          return reply.send({
            success: true,
            data: {
              message: 'Sugestão de raridade enviada com sucesso! A moderação irá analisar.',
              suggestion,
            },
          });
        }

        return reply.status(400).send({
          success: false,
          error: { code: 'INVALID_SUGGESTION_TYPE', message: 'Tipo de sugestão inválido.' },
        });
      }

      // JSON direto
      const {
        token,
        type,
        characterId,
        characterName,
        series,
        description,
        gender,
        suggestedName,
        suggestedSeries,
        suggestedGender,
        suggestedDescription,
        suggestedPersonality,
        suggestedTags,
        suggestedRarity,
        suggestedRank: rawSuggestedRank,
        suggestedMudaeRank,
        mudaeRank,
        action: bodyAction,
        photoAction,
        targetPhoto,
        reason,
        confirmationPhrase,
        imageBase64,
      } = (request.body as any) || {};

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      await suggestionService.assertUserNotBlocked(session.userId);

      const checkConfirmationPhrase = (phrase: string) => {
        const norm = (phrase || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        return norm === 'personagem casado criar versao lendaria';
      };

      if (type === 'NEW_CHARACTER') {
        // Personagem de origem já Lendário => não existe upgrade, as travas de casado não se aplicam
        const originCharacter = characterId ? await characterService.findCharacter(characterId) : null;
        const wasMarried = (characterId && originCharacter?.baseRarity !== 'LEGENDARY')
          ? await suggestionService.wasCharacterEverMarried(characterId)
          : false;
        let buffer: Buffer | undefined;
        if (imageBase64) {
          buffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
        }

        if (wasMarried && suggestedRarity === 'LEGENDARY') {
          if (!buffer || buffer.length === 0) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'PHOTO_REQUIRED_FOR_LEGENDARY',
                message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, será criado um NOVO personagem e o envio de uma nova foto é obrigatório.',
              },
            });
          }
          if (!checkConfirmationPhrase(confirmationPhrase)) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'CONFIRMATION_PHRASE_REQUIRED',
                message: 'É obrigatório escrever a frase "Personagem casado, criar versão lendária" para prosseguir.',
              },
            });
          }
        }

        const suggestion = await suggestionService.submitNewCharacterSuggestion(session.userId, {
          name: characterName,
          series,
          rarity: (suggestedRarity || 'COMMON') as Rarity,
          gender: ((suggestedGender || gender) as Gender) || undefined,
          description,
          reason,
          imageBuffer: buffer,
          originCharacterId: characterId || undefined,
        });
        return reply.send({
          success: true,
          data: {
            message: 'Sugestão de novo personagem enviada com sucesso! A moderação irá analisar.',
            suggestion,
          },
        });
      } else if (type === 'EDIT') {
        const originCharacter = characterId ? await characterService.findCharacter(characterId) : null;
        const wasMarried = (characterId && originCharacter?.baseRarity !== 'LEGENDARY')
          ? await suggestionService.wasCharacterEverMarried(characterId)
          : false;
        if (wasMarried) {
          const normalizedReason = (reason || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
          const attemptsLegendaryInReason = /\b(lenda\w*|legend\w*|upgrade\w*|subir raridade|aumentar raridade|mudar raridade|virar lenda\w*|passar pra lenda\w*|bota.*lenda\w*|coloca.*lenda\w*|p[oõ]e.*lenda\w*)/i.test(
            normalizedReason
          );
          if (attemptsLegendaryInReason && suggestedRarity !== 'LEGENDARY') {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'MARRIED_CHARACTER_MAX_EPIC',
                message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Pedidos de alteração para Lendário não podem ser feitos via justificativa ou edição de dados.',
              },
            });
          }
        }

        if (wasMarried && suggestedRarity === 'LEGENDARY') {
          let buffer: Buffer | undefined;
          if (imageBase64) {
            buffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
          }
          if (!buffer || buffer.length === 0) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'PHOTO_REQUIRED_FOR_LEGENDARY',
                message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, será criado um NOVO personagem e o envio de uma nova foto é obrigatório.',
              },
            });
          }
          if (!checkConfirmationPhrase(confirmationPhrase)) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'CONFIRMATION_PHRASE_REQUIRED',
                message: 'É obrigatório escrever a frase "Personagem casado, criar versão lendária" para prosseguir.',
              },
            });
          }
          const char = originCharacter;
          const suggestion = await suggestionService.submitNewCharacterSuggestion(session.userId, {
            name: (suggestedName || characterName || char?.name || '').trim(),
            series: (suggestedSeries || series || char?.series || '').trim(),
            rarity: 'LEGENDARY',
            gender: ((suggestedGender || gender || char?.gender) as Gender) || undefined,
            description: suggestedDescription || description || char?.description || undefined,
            reason: reason ? `[Versão Lendária] ${reason.trim()}` : '[Versão Lendária]',
            imageBuffer: buffer,
            originCharacterId: characterId,
          });
          return reply.send({
            success: true,
            data: {
              message: 'Como o personagem já foi casado, sua sugestão foi registrada para a criação de um NOVO personagem na versão Lendária! A moderação irá analisar.',
              suggestion,
            },
          });
        }

        const suggestion = await suggestionService.submitEditSuggestion(session.userId, characterId, {
          suggestedName: suggestedName || characterName,
          suggestedSeries: suggestedSeries || series,
          suggestedGender: ((suggestedGender || gender) as Gender) || undefined,
          suggestedDescription: suggestedDescription || description,
          suggestedPersonality: suggestedPersonality || undefined,
          suggestedRarity: suggestedRarity as Rarity,
          suggestedTags: Array.isArray(suggestedTags)
            ? suggestedTags
            : (typeof suggestedTags === 'string' ? suggestedTags.split(',').map((t: string) => t.trim()).filter(Boolean) : undefined),
          suggestedRank: parseSuggestedRank(rawSuggestedRank ?? suggestedMudaeRank ?? mudaeRank),
          reason,
        });
        return reply.send({
          success: true,
          data: {
            message: 'Sugestão de alteração de dados enviada com sucesso! A moderação irá analisar.',
            suggestion,
          },
        });
      } else if (type === 'RARITY') {
        const originCharacter = characterId ? await characterService.findCharacter(characterId) : null;
        const wasMarried = (characterId && originCharacter?.baseRarity !== 'LEGENDARY')
          ? await suggestionService.wasCharacterEverMarried(characterId)
          : false;
        if (wasMarried) {
          const normalizedReason = (reason || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase();
          const attemptsLegendaryInReason = /\b(lenda\w*|legend\w*|upgrade\w*|subir raridade|aumentar raridade|mudar raridade|virar lenda\w*|passar pra lenda\w*|bota.*lenda\w*|coloca.*lenda\w*|p[oõ]e.*lenda\w*)/i.test(
            normalizedReason
          );
          if (attemptsLegendaryInReason && suggestedRarity !== 'LEGENDARY') {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'MARRIED_CHARACTER_MAX_EPIC',
                message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Pedidos de alteração para Lendário não podem ser feitos via justificativa.',
              },
            });
          }
        }

        if (wasMarried && suggestedRarity === 'LEGENDARY') {
          let buffer: Buffer | undefined;
          if (imageBase64) {
            buffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
          }
          if (!buffer || buffer.length === 0) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'PHOTO_REQUIRED_FOR_LEGENDARY',
                message: 'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, será criado um NOVO personagem e o envio de uma nova foto é obrigatório.',
              },
            });
          }
          if (!checkConfirmationPhrase(confirmationPhrase)) {
            return reply.status(400).send({
              success: false,
              error: {
                code: 'CONFIRMATION_PHRASE_REQUIRED',
                message: 'É obrigatório escrever a frase "Personagem casado, criar versão lendária" para prosseguir.',
              },
            });
          }
          const char = originCharacter;
          const suggestion = await suggestionService.submitNewCharacterSuggestion(session.userId, {
            name: (characterName || char?.name || characterId).trim(),
            series: (series || char?.series || 'Indefinida').trim(),
            rarity: 'LEGENDARY',
            gender: char?.gender || undefined,
            description: char?.description || undefined,
            reason: reason ? `[Versão Lendária] ${reason.trim()}` : '[Versão Lendária]',
            imageBuffer: buffer,
            originCharacterId: characterId,
          });
          return reply.send({
            success: true,
            data: {
              message: 'Como o personagem já foi casado, sua sugestão foi registrada para a criação de um NOVO personagem na versão Lendária! A moderação irá analisar.',
              suggestion,
            },
          });
        }

        const suggestion = await suggestionService.submitRaritySuggestion(
          session.userId,
          characterId,
          suggestedRarity as Rarity,
          reason
        );
        return reply.send({
          success: true,
          data: {
            message: 'Sugestão de raridade enviada com sucesso! A moderação irá analisar.',
            suggestion,
          },
        });
      } else if (type === 'IMAGE') {
        let buffer: Buffer | null = null;
        if (imageBase64) {
          buffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
        }
        let act: 'ADD' | 'DELETE' | 'REPLACE' = 'ADD';
        const rawAct = String(bodyAction || photoAction || '').toUpperCase();
        if (rawAct === 'DELETE' || rawAct === 'DELETE_PHOTO') act = 'DELETE';
        else if (rawAct === 'REPLACE' || rawAct === 'REPLACE_PHOTO') act = 'REPLACE';

        const suggestion = await suggestionService.submitImageSuggestion(
          session.userId,
          characterId,
          buffer,
          reason,
          act,
          targetPhoto
        );
        return reply.send({
          success: true,
          data: {
            message: act === 'DELETE'
              ? 'Sugestão de exclusão de foto enviada para moderação!'
              : (act === 'REPLACE' ? 'Sugestão de substituição de foto enviada para moderação!' : 'Sugestão de foto enviada com sucesso!'),
            suggestion,
          },
        });
      } else if (type === 'MARRIAGE_PHOTO') {
        let buffer: Buffer | null = null;
        if (imageBase64) {
          buffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
        }
        const suggestion = await suggestionService.submitMarriagePhotoSuggestion(
          session.userId,
          characterId,
          buffer,
          reason
        );
        return reply.send({
          success: true,
          data: {
            message: 'Sugestão de foto de casamento enviada para moderação!',
            suggestion,
          },
        });
      } else if (type === 'DELETE_CHARACTER' || type === 'REPORT') {
        const suggestion = await suggestionService.submitDeleteSuggestion(
          characterId,
          session.userId,
          reason
        );
        return reply.send({
          success: true,
          data: {
            message: 'Denúncia enviada com sucesso para a moderação!',
            suggestion,
          },
        });
      }

      return reply.status(400).send({
        success: false,
        error: { code: 'INVALID_REQUEST', message: 'Formato ou parâmetros de sugestão inválidos.' },
      });
    },
  });

  /* ────────────────────────────────────────────────────────────────────────── */
  /* ROTAS DO MERCADO E CLASSIFICADOS (PAINEL WEB)                              */
  /* ────────────────────────────────────────────────────────────────────────── */

  /**
   * Listagem global paginada de classificados com busca e filtros
   */
  fastify.get('/api/web/user/:publicId/market/listings', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        properties: {
          search: { type: 'string' },
          rarity: { type: 'string', enum: ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'] },
          sortBy: { type: 'string', enum: ['rarity', 'wishlist', 'popularity', 'recent'], default: 'rarity' },
          page: { type: 'number', default: 1 },
          limit: { type: 'number', default: 12 },
        },
      },
    },
    handler: async (request, reply) => {
      const query = request.query as any;
      const result = await marketService.listGlobalListings(query);
      // Rota pública: sem JIDs de vendedores/donos (CLAUDE.md §3.2)
      return reply.send({
        success: true,
        data: { ...result, listings: (result.listings || []).map((l: any) => toPublicListing(l)) },
      });
    },
  });

  /**
   * Lista os anúncios criados pelo usuário logado
   */
  fastify.get('/api/web/user/:publicId/market/my-listings', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const listings = await marketService.getUserListings(session.userId);
      return reply.send({ success: true, data: listings });
    },
  });

  /**
   * Lista anúncios ativos de waifus que estão na wishlist do usuário logado
   */
  fastify.get('/api/web/user/:publicId/market/wishlist-listings', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const listings = await marketService.getWishlistListings(session.userId);
      return reply.send({ success: true, data: listings.map((l) => toPublicListing(l)) });
    },
  });

  /**
   * Lista pública dos anúncios ativos de um usuário específico (sem token)
   */
  fastify.get('/api/web/user/:publicId/market/user-listings', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: { id: true },
      });
      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const listings = await fastify.prisma.marketListing.findMany({
        where: { userId: user.id, status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
        include: {
          character: {
            include: {
              _count: { select: { wishlists: true } },
              haremEntries: {
                where: { userId: user.id },
                select: { keys: true, isFavorite: true },
              },
            },
          },
        },
      });

      const formatted = listings.map((l) => {
        const keys = (l.character as any).haremEntries?.[0]?.keys || 1;
        const isSoulmate = keys >= 10;
        return {
          id: l.id,
          interest: l.interest,
          createdAt: l.createdAt,
          keys,
          isSoulmate,
          character: {
            ...marketService.formatCharacter(l.character),
            keys,
            isSoulmate,
          },
        };
      });

      return reply.send({ success: true, data: formatted });
    },
  });

  /**
   * Lista as ofertas enviadas pelo usuário logado nos últimos 15 dias
   */
  fastify.get('/api/web/user/:publicId/market/my-offers', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const offers = await marketService.getUserSentOffers(session.userId);
      // O comprador não recebe o JID/telefone do vendedor
      return reply.send({ success: true, data: offers.map((o: any) => toPublicOffer(o)) });
    },
  });

  /**
   * Cria um novo anúncio de waifu nos classificados
   */
  fastify.post('/api/web/user/:publicId/market/listings', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId', 'interest'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
          interest: { type: 'string', maxLength: 500 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId, interest } = request.body as {
        token: string;
        characterId: string;
        interest: string;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const listing = await marketService.createListing(session.userId, characterId, interest);
      return reply.send({ success: true, data: listing });
    },
  });

  /**
   * Cancela um anúncio do usuário
   */
  fastify.delete('/api/web/user/:publicId/market/listings/:listingId', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'listingId'],
        properties: {
          publicId: { type: 'string' },
          listingId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, listingId } = request.params as { publicId: string; listingId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      await marketService.cancelListing(session.userId, listingId);
      return reply.send({ success: true, message: 'Anúncio cancelado com sucesso.' });
    },
  });

  /**
   * Edita o texto de interesse (`interest`) de um anúncio do usuário
   */
  fastify.patch('/api/web/user/:publicId/market/listings/:listingId', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'listingId'],
        properties: {
          publicId: { type: 'string' },
          listingId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token', 'interest'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          interest: { type: 'string', maxLength: 500 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, listingId } = request.params as { publicId: string; listingId: string };
      const { token, interest } = request.body as { token: string; interest: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const listing = await marketService.updateListing(session.userId, listingId, interest);
      return reply.send({ success: true, data: listing });
    },
  });

  /**
   * Visualiza as ofertas de um anúncio específico
   */
  fastify.get('/api/web/user/:publicId/market/listings/:listingId/offers', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'listingId'],
        properties: {
          publicId: { type: 'string' },
          listingId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, listingId } = request.params as { publicId: string; listingId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const offers = await marketService.getListingOffers(session.userId, listingId);
      // O vendedor não recebe o JID/telefone do comprador
      return reply.send({ success: true, data: offers.map((o: any) => toPublicOffer(o)) });
    },
  });

  /**
   * Consulta o inventário ao vivo do comprador para o modal de ofertas de mercado
   */
  fastify.get('/api/web/user/:publicId/market/my-inventory', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
        additionalProperties: false,
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      try {
        const invRes = await fetch(`${config.RAVENA_API_URL}/api/market/user-inventory/${encodeURIComponent(session.userId)}`, {
          headers: ravenaMarketHeaders(),
          signal: AbortSignal.timeout(6000),
        });
        if (!invRes.ok) {
          return reply.status(503).send({
            success: false,
            error: { code: 'INVENTORY_UNAVAILABLE', message: 'Não foi possível carregar o inventário ao vivo no momento.' },
          });
        }
        const invData = (await invRes.json()) as any;

        // Inventário estético local (bordas e planos de fundo da Lojinha) para uso como moeda de troca.
        // Itens de doação (Recompensa Doação) ficam de fora: não são moeda de troca nos classificados.
        let shopItems: any[] = [];
        try {
          const shopInv = await shopService.getUserInventory(session.userId);
          shopItems = (shopInv.items || [])
            .filter(
              (it: any) =>
                it.item &&
                (it.item.category === 'BACKGROUND' || it.item.category === 'BORDER') &&
                !isDonationOnlyConfig(it.item.config)
            )
            .map((it: any) => ({
              itemId: it.itemId,
              name: it.item.name,
              category: it.item.category,
              imageUrl: it.item.imageUrl || null,
              quantity: it.quantity,
              availableCount: it.availableCount,
              equippedCount: it.equippedCount,
            }));
        } catch {
          shopItems = [];
        }

        return reply.send({
          success: true,
          data: {
            ...invData,
            shopItems,
            marketFeatures: {
              allowRunasOffer: config.MARKET_ALLOW_RUNAS_OFFER,
              allowFarmItemsOffer: config.MARKET_ALLOW_FARM_ITEMS_OFFER,
            },
          },
        });
      } catch (err: any) {
        return reply.status(503).send({
          success: false,
          error: { code: 'INVENTORY_FETCH_ERROR', message: `Erro ao buscar inventário: ${err?.message || 'Serviço externo inacessível'}` },
        });
      }
    },
  });

  /**
   * Envia uma proposta / oferta para um anúncio
   */
  fastify.post('/api/web/user/:publicId/market/offers', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'listingId', 'offeredItems'],
        properties: {
          token: { type: 'string' },
          listingId: { type: 'string' },
          message: { type: 'string', maxLength: 500 },
          offeredItems: {
            type: 'object',
            additionalProperties: false,
            properties: {
              isFree: { type: 'boolean' },
              zinthos: { type: 'integer', minimum: 0 },
              runas: { type: 'integer', minimum: 0 },
              petalitas: { type: 'integer', minimum: 0 },
              waifuIds: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 200 } },
              fishes: { type: 'array', maxItems: 50, items: { type: 'object' } },
              fishingBuffs: {
                type: 'array',
                maxItems: 50,
                items: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1 } } },
              },
              fishingBuffIds: { type: 'array', maxItems: 50, items: { type: 'integer', minimum: 1 } },
              farmItems: {
                type: 'array',
                maxItems: 50,
                items: {
                  type: 'object',
                  required: ['itemId', 'amount'],
                  properties: {
                    itemId: { type: 'string', maxLength: 100 },
                    name: { type: 'string', maxLength: 120 },
                    amount: { type: 'integer', minimum: 1 },
                  },
                },
              },
              shopItems: {
                type: 'array',
                maxItems: 20,
                items: {
                  type: 'object',
                  required: ['itemId', 'amount'],
                  additionalProperties: false,
                  properties: {
                    itemId: { type: 'string', maxLength: 100 },
                    name: { type: 'string', maxLength: 120 },
                    amount: { type: 'integer', minimum: 1 },
                  },
                },
              },
            },
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, listingId, message, offeredItems } = request.body as {
        token: string;
        listingId: string;
        message?: string;
        offeredItems: any;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const offer = await marketService.createOffer(session.userId, listingId, {
        message,
        offeredItems,
      });

      return reply.send({ success: true, data: toPublicOffer(offer) });
    },
  });

  /**
   * Aceita uma oferta recebida
   */
  fastify.post('/api/web/user/:publicId/market/offers/:offerId/accept', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'offerId'],
        properties: {
          publicId: { type: 'string' },
          offerId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, offerId } = request.params as { publicId: string; offerId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await marketService.acceptOffer(session.userId, offerId);
      return reply.send(result);
    },
  });

  /**
   * Rejeita uma oferta recebida
   */
  fastify.post('/api/web/user/:publicId/market/offers/:offerId/reject', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'offerId'],
        properties: {
          publicId: { type: 'string' },
          offerId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          reason: { type: 'string', maxLength: 1000 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, offerId } = request.params as { publicId: string; offerId: string };
      const { token, reason } = request.body as { token: string; reason?: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const offer = await marketService.rejectOffer(session.userId, offerId, reason);
      return reply.send({ success: true, data: toPublicOffer(offer) });
    },
  });

  /**
   * Cancela uma proposta enviada pelo comprador
   */
  fastify.post('/api/web/user/:publicId/market/offers/:offerId/cancel', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'offerId'],
        properties: {
          publicId: { type: 'string' },
          offerId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        additionalProperties: false,
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, offerId } = request.params as { publicId: string; offerId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const offer = await marketService.cancelOffer(session.userId, offerId);
      return reply.send({ success: true, data: toPublicOffer(offer) });
    },
  });

  /**
   * Consulta cotação de investimento para o modal da Wishlist
   */
  fastify.get('/api/web/user/:publicId/market/quote/:characterId', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const quote = await marketInvestmentService.getCharacterQuote(characterId, session.userId);
      const user = await fastify.prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, kakera: true },
      });

      const existingInvestment = await fastify.prisma.characterInvestment.findUnique({
        where: {
          characterId_userId: {
            characterId: quote.character.id,
            userId: session.userId,
          },
        },
      });

      return reply.send({
        success: true,
        data: {
          ...quote,
          character: { ...quote.character, owner: publicPerson(quote.character.owner) },
          investments: quote.investments.map(({ userName, shares, totalZinthos, percent }) => ({
            userName,
            shares,
            totalZinthos,
            percent,
          })),
          userShares: existingInvestment?.shares ?? 0,
          userInvestmentTotalZinthos: existingInvestment?.totalZinthos ?? 0,
          userKakera: user?.kakera ?? 0,
        },
      });
    },
  });

  /**
   * Realiza investimento/compra de cotas via modal da Wishlist
   */
  fastify.post('/api/web/user/:publicId/market/invest', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: {
          publicId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
          shares: { type: 'number', minimum: 1, maximum: 4, default: 1 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId, shares = 1 } = request.body as {
        token: string;
        characterId: string;
        shares?: number;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await marketInvestmentService.invest({
        userId: session.userId,
        characterIdOrSlug: characterId,
        shares,
      });

      // Atualiza o saldo do usuário para resposta
      const updatedUser = await fastify.prisma.user.findUnique({
        where: { id: session.userId },
        select: { kakera: true },
      });

      return reply.send({
        success: true,
        data: {
          ...result,
          character: { ...result.character, owner: publicPerson(result.character.owner) },
          refundedCompetitors: result.refundedCompetitors?.map(({ name, refundedZinthos, shares }) => ({
            name,
            refundedZinthos,
            shares,
          })),
          remainingKakera: updatedUser?.kakera ?? 0,
        },
      });
    },
  });

  /**
   * Resgata cotas investidas via modal de investimento (50% do investido proporcional volta)
   */
  fastify.post('/api/web/user/:publicId/market/withdraw', {
    schema: {
      tags: ['Mercado (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: {
          publicId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string', minLength: 1 },
          characterId: { type: 'string', minLength: 1 },
          shares: { type: 'integer', minimum: 1, maximum: 4, default: 1 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId, shares = 1 } = request.body as {
        token: string;
        characterId: string;
        shares?: number;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão web expirada ou inválida.' },
        });
      }

      const result = await marketInvestmentService.withdrawInvestment({
        userId: session.userId,
        characterIdOrSlug: characterId,
        shares,
      });

      return reply.send({
        success: true,
        data: {
          ...result,
          remainingKakera: result.newBalance,
        },
      });
    },
  });

  /**
   * Cobiçar um personagem já casado de outro jogador
   */
  fastify.post('/api/web/user/:publicId/covet', {
    schema: {
      description: 'Cobiça um personagem casado e adiciona à wishlist',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['token', 'characterId'],
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, characterId } = request.body as { token: string; characterId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      try {
        const result = await covetService.covet(session.userId, characterId);
        return reply.send({
          success: true,
          data: {
            ...result,
            covet: {
              id: result.covet.id,
              characterId: result.covet.characterId,
              status: result.covet.status,
              createdAt: result.covet.createdAt,
            },
            owner: publicPerson(result.owner),
          },
        });
      } catch (err: any) {
        return reply.status(400).send({
          success: false,
          error: { code: err.code || 'COVET_ERROR', message: err.message },
        });
      }
    },
  });

  /**
   * Lista os interessados em uma waifu do harém
   */
  fastify.get('/api/web/user/:publicId/harem/:characterId/covets', {
    schema: {
      description: 'Lista jogadores interessados em uma waifu do harém',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      try {
        const covets = await covetService.getCharacterCovets(session.userId, characterId);
        return reply.send({
          success: true,
          data: covets.map(({ id, userName, userPublicId, status, createdAt }) => ({
            id,
            userName,
            userPublicId,
            status,
            createdAt,
          })),
        });
      } catch (err: any) {
        return reply.status(400).send({
          success: false,
          error: { code: err.code || 'COVET_ERROR', message: err.message },
        });
      }
    },
  });

  /**
   * Ignora um interesse específico
   */
  fastify.post('/api/web/user/:publicId/harem/:characterId/covets/ignore', {
    schema: {
      description: 'Ignora um interesse de um jogador',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token', 'covetId'],
        properties: {
          token: { type: 'string' },
          covetId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token, covetId } = request.body as { token: string; covetId: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      try {
        const result = await covetService.ignoreCovet(session.userId, covetId);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        return reply.status(400).send({
          success: false,
          error: { code: err.code || 'COVET_ERROR', message: err.message },
        });
      }
    },
  });

  /**
   * Marca todos os interessados como vistos
   */
  fastify.post('/api/web/user/:publicId/harem/:characterId/covets/seen-all', {
    schema: {
      description: 'Marca todos os interessados de um personagem como vistos',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const { token } = request.body as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      try {
        const result = await covetService.markAllSeen(session.userId, characterId);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        return reply.status(400).send({
          success: false,
          error: { code: err.code || 'COVET_ERROR', message: err.message },
        });
      }
    },
  });

  // ========================================================
  // ROTAS DE PERSONAGENS MÍTICOS (CRIAÇÃO, EDIÇÃO, SLOTS)
  // ========================================================

  const MYTHIC_MAX_PHOTOS = config.MYTHIC_MAX_PHOTOS;

  async function processMythicPhotos(charId: string, photos: string[]): Promise<string[]> {
    const result: string[] = [];
    const uploadsDir = path.resolve(config.MEDIA_DIR, 'uploads', 'characters', charId);

    for (let i = 0; i < Math.min(photos.length, MYTHIC_MAX_PHOTOS); i++) {
      const p = photos[i];
      if (!p || typeof p !== 'string') continue;
      const trimmed = p.trim();
      if (trimmed.startsWith('data:image/')) {
        const match = trimmed.match(/^data:image\/(\w+);base64,(.+)$/);
        if (match) {
          const rawBuffer = Buffer.from(match[2], 'base64');
          if (rawBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
            throw new DomainError('PAYLOAD_TOO_LARGE', 'A imagem enviada é muito grande! Compacte ela antes', 413);
          }
          const optimized = await optimizeImageUnder1Mb(rawBuffer);
          await fs.mkdir(uploadsDir, { recursive: true });
          const fileName = `${Date.now()}_${i}.${optimized.ext}`;
          const filePath = path.join(uploadsDir, fileName);
          await fs.writeFile(filePath, optimized.buffer);
          result.push(`uploads/characters/${charId}/${fileName}`);
          continue;
        }
      }
      result.push(trimmed);
    }
    return result;
  }

  /**
   * Consulta os slots e os personagens míticos do usuário
   */
  fastify.get('/api/web/user/:publicId/mythics', {
    schema: {
      description: 'Consulta os personagens míticos criados pelo usuário e seu saldo de slots',
      tags: ['Míticos (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['token'],
        properties: { token: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token } = request.query as { token: string };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const user = await fastify.prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, name: true, mythicSlots: true },
      });

      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const mythicCharacters = await fastify.prisma.character.findMany({
        where: { creatorUserId: user.id, isMythic: true },
        include: {
          haremEntries: {
            where: { userId: user.id },
            select: { keys: true, pinnedPhoto: true, claimedAt: true },
          },
        },
        orderBy: { addedAt: 'desc' },
      });

      const formatted = mythicCharacters.map((c) => {
        const entry = c.haremEntries[0];
        const pinned = entry?.pinnedPhoto || null;
        return {
          id: c.id,
          name: c.name,
          series: c.series,
          description: c.description,
          personality: c.personality,
          gender: c.gender,
          baseRarity: c.baseRarity,
          isMythic: true,
          claimCount: c.claimCount,
          pinnedPhoto: pinned,
          keys: entry?.keys || 1,
          claimedAt: entry?.claimedAt || c.addedAt,
          imageUrl: characterService.getRandomImageUrl(c.id, c.imageUrls),
          imageUrls: c.imageUrls.map((img) => characterService.formatImageUrl(c.id, img)),
          rawImageUrls: c.imageUrls,
          mythicCustomization: c.mythicCustomization || null,
        };
      });

      const totalSlots = user.mythicSlots;
      const usedSlots = formatted.length;
      const availableSlots = Math.max(0, totalSlots - usedSlots);

      return reply.send({
        success: true,
        data: {
          totalSlots,
          usedSlots,
          availableSlots,
          mythics: formatted,
        },
      });
    },
  });

  /**
   * Criação de um novo personagem mítico
   */
  fastify.post('/api/web/user/:publicId/mythics', {
    schema: {
      description: 'Cria um novo personagem mítico consumindo 1 slot do usuário',
      tags: ['Míticos (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['name', 'token'],
        properties: {
          token: { type: 'string' },
          name: { type: 'string', minLength: 2, maxLength: 80 },
          series: { type: 'string', maxLength: 80 },
          description: { type: 'string', maxLength: 1000 },
          personality: { type: 'string', maxLength: 360 },
          gender: { type: 'string', enum: ['FEMALE', 'MALE', 'OTHER'], default: 'FEMALE' },
          photos: { type: 'array', items: { type: 'string' }, maxItems: MYTHIC_MAX_PHOTOS },
          customization: {
            type: 'object',
            properties: {
              borderColor: { type: 'string' },
              animationType: { type: 'string', enum: ['spin', 'pulse', 'shimmer', 'flame', 'none'] },
              glowColor: { type: 'string' },
              borderStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'double', 'groove'] },
            },
          },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const body = request.body as {
        token: string;
        name: string;
        series?: string;
        description?: string;
        personality?: string;
        gender?: Gender;
        photos?: string[];
        customization?: any;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(body.token)
        : await webSessionService.validateUserSession(publicId, body.token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const user = await fastify.prisma.user.findUnique({
        where: { id: session.userId },
        select: { id: true, name: true, mythicSlots: true },
      });

      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const currentMythicsCount = await fastify.prisma.character.count({
        where: { creatorUserId: user.id, isMythic: true },
      });

      if (currentMythicsCount >= user.mythicSlots) {
        return reply.status(403).send({
          success: false,
          error: {
            code: 'NO_MYTHIC_SLOTS',
            message: `Você já atingiu o limite de ${user.mythicSlots} personagem(ns) mítico(s). Apoie a Ravena (R$ 50 = 1 slot) para desbloquear mais slots!`,
          },
        });
      }

      const charId = `myt_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const rawPhotos = Array.isArray(body.photos) ? body.photos.filter(Boolean) : [];
      const savedPhotos = await processMythicPhotos(charId, rawPhotos);
      const finalImageUrls = savedPhotos.length > 0 ? savedPhotos : ['/media/characters/default.jpg'];

      const requestedBorderStyle = body.customization?.borderStyle;
      const safeBorderStyle = ALLOWED_BORDER_STYLES.includes(requestedBorderStyle) ? requestedBorderStyle : 'solid';
      const customization = {
        borderColor: body.customization?.borderColor || '#eab308',
        animationType: body.customization?.animationType || 'spin',
        glowColor: body.customization?.glowColor || '#ffd700',
        borderStyle: safeBorderStyle,
      };

      // Cria Character e HaremEntry atomicamente
      const created = await fastify.prisma.$transaction(async (tx) => {
        const character = await tx.character.create({
          data: {
            id: charId,
            name: body.name.trim(),
            series: (body.series && body.series.trim()) || `Lenda de ${user.name}`,
            description: body.description?.trim() || null,
            personality: body.personality?.trim() || null,
            gender: body.gender || 'FEMALE',
            baseRarity: 'RARE',
            isMythic: true,
            creatorUserId: user.id,
            claimCount: 1,
            imageUrls: finalImageUrls,
            mythicCustomization: customization,
            isActive: true,
          },
        });

        await tx.haremEntry.create({
          data: {
            userId: user.id,
            characterId: charId,
            claimedInGroup: 'MYTHIC_CREATION',
            keys: 1,
            pinnedPhoto: finalImageUrls[0],
          },
        });

        return character;
      });

      return reply.send({
        success: true,
        data: {
          id: created.id,
          name: created.name,
          series: created.series,
          description: created.description,
          personality: created.personality,
          gender: created.gender,
          isMythic: true,
          imageUrl: characterService.getRandomImageUrl(created.id, created.imageUrls),
          imageUrls: created.imageUrls.map((img) => characterService.formatImageUrl(created.id, img)),
          mythicCustomization: created.mythicCustomization,
          message: '🔮 Seu personagem mítico foi forjado com sucesso e já habita o seu harém!',
        },
      });
    },
  });

  /**
   * Atualização de dados e customização do personagem mítico
   */
  fastify.put('/api/web/user/:publicId/mythics/:characterId', {
    schema: {
      description: 'Edita um personagem mítico pertencente ao usuário',
      tags: ['Míticos (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['token'],
        properties: {
          token: { type: 'string' },
          name: { type: 'string', minLength: 2, maxLength: 80 },
          series: { type: 'string', maxLength: 80 },
          description: { type: 'string', maxLength: 1000 },
          personality: { type: 'string', maxLength: 360 },
          gender: { type: 'string', enum: ['FEMALE', 'MALE', 'OTHER'] },
          photos: { type: 'array', items: { type: 'string' }, maxItems: MYTHIC_MAX_PHOTOS },
          pinnedPhoto: { type: 'string' },
          customization: {
            type: 'object',
            properties: {
              borderColor: { type: 'string' },
              animationType: { type: 'string', enum: ['spin', 'pulse', 'shimmer', 'flame', 'none'] },
              glowColor: { type: 'string' },
              borderStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'double', 'groove'] },
            },
          },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const body = request.body as {
        token: string;
        name?: string;
        series?: string;
        description?: string;
        personality?: string;
        gender?: Gender;
        photos?: string[];
        pinnedPhoto?: string;
        customization?: any;
      };

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(body.token)
        : await webSessionService.validateUserSession(publicId, body.token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const character = await fastify.prisma.character.findUnique({
        where: { id: characterId },
      });

      if (!character || !character.isMythic || character.creatorUserId !== session.userId) {
        return reply.status(404).send({
          success: false,
          error: { code: 'MYTHIC_NOT_FOUND', message: 'Personagem mítico não encontrado ou você não é o criador.' },
        });
      }

      let updatedPhotos = character.imageUrls;
      if (Array.isArray(body.photos)) {
        const rawPhotos = body.photos.filter(Boolean);
        updatedPhotos = await processMythicPhotos(characterId, rawPhotos);
      }

      const dataToUpdate: any = {};
      if (body.name?.trim()) dataToUpdate.name = body.name.trim();
      if (body.series !== undefined) dataToUpdate.series = body.series.trim() || character.series;
      if (body.description !== undefined) dataToUpdate.description = body.description.trim() || null;
      if (body.personality !== undefined) dataToUpdate.personality = body.personality.trim() || null;
      if (body.gender) dataToUpdate.gender = body.gender;
      if (updatedPhotos.length > 0) dataToUpdate.imageUrls = updatedPhotos;
      if (body.customization) {
        const reqStyle = body.customization.borderStyle;
        const prevStyle = (character.mythicCustomization as any)?.borderStyle;
        const safeStyle = ALLOWED_BORDER_STYLES.includes(reqStyle)
          ? reqStyle
          : (ALLOWED_BORDER_STYLES.includes(prevStyle) ? prevStyle : 'solid');
        dataToUpdate.mythicCustomization = {
          borderColor: body.customization.borderColor || (character.mythicCustomization as any)?.borderColor || '#eab308',
          animationType: body.customization.animationType || (character.mythicCustomization as any)?.animationType || 'spin',
          glowColor: body.customization.glowColor || (character.mythicCustomization as any)?.glowColor || '#ffd700',
          borderStyle: safeStyle,
        };
      }

      const updated = await fastify.prisma.character.update({
        where: { id: characterId },
        data: dataToUpdate,
      });

      if (body.pinnedPhoto) {
        await fastify.prisma.haremEntry.updateMany({
          where: { userId: session.userId, characterId },
          data: { pinnedPhoto: body.pinnedPhoto },
        });
      }

      return reply.send({
        success: true,
        data: {
          id: updated.id,
          name: updated.name,
          series: updated.series,
          description: updated.description,
          personality: updated.personality,
          gender: updated.gender,
          isMythic: true,
          imageUrl: characterService.getRandomImageUrl(updated.id, updated.imageUrls),
          imageUrls: updated.imageUrls.map((img) => characterService.formatImageUrl(updated.id, img)),
          mythicCustomization: updated.mythicCustomization,
          message: '🔮 Personagem mítico atualizado com sucesso!',
        },
      });
    },
  });

  /**
   * Exclui o personagem mítico e devolve o slot livre ao criador
   */
  fastify.delete('/api/web/user/:publicId/mythics/:characterId', {
    schema: {
      description: 'Exclui um personagem mítico liberando o slot para o criador',
      tags: ['Míticos (Web)'],
      params: {
        type: 'object',
        required: ['publicId', 'characterId'],
        properties: {
          publicId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId, characterId } = request.params as { publicId: string; characterId: string };
      const queryToken = (request.query as { token?: string } | undefined)?.token;
      const bodyToken = (request.body as { token?: string } | undefined)?.token;
      const headerAuth = request.headers['authorization'];
      const headerCustomToken = request.headers['token'];
      const headerBearer = typeof headerAuth === 'string' ? headerAuth.replace(/^Bearer\s+/i, '') : undefined;
      const token = queryToken || bodyToken || (typeof headerCustomToken === 'string' ? headerCustomToken : undefined) || headerBearer;

      if (!token) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Token de autenticação não informado.' },
        });
      }

      const session = publicId === 'token-session'
        ? await webSessionService.validateTokenOnly(token)
        : await webSessionService.validateUserSession(publicId, token);

      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const character = await fastify.prisma.character.findUnique({
        where: { id: characterId },
      });

      if (!character || !character.isMythic || character.creatorUserId !== session.userId) {
        return reply.status(404).send({
          success: false,
          error: { code: 'MYTHIC_NOT_FOUND', message: 'Personagem mítico não encontrado ou você não é o criador.' },
        });
      }

      await fastify.prisma.$transaction(async (tx) => {
        await tx.soulmate.deleteMany({ where: { characterId } });
        await tx.haremEntry.deleteMany({ where: { characterId } });
        await tx.character.delete({ where: { id: characterId } });
      });

      const uploadsDir = path.resolve(config.MEDIA_DIR, 'uploads', 'characters', characterId);
      await fs.rm(uploadsDir, { recursive: true, force: true }).catch(() => {});

      const remainingMythics = await fastify.prisma.character.count({
        where: { creatorUserId: session.userId, isMythic: true },
      });

      const user = await fastify.prisma.user.findUnique({
        where: { id: session.userId },
        select: { mythicSlots: true },
      });

      const totalSlots = user?.mythicSlots || 0;
      const availableSlots = Math.max(0, totalSlots - remainingMythics);

      return reply.send({
        success: true,
        data: {
          characterId,
          totalSlots,
          usedSlots: remainingMythics,
          availableSlots,
          message: '🔮 Personagem mítico excluído com sucesso! Seu slot foi liberado para uma nova lenda.',
        },
      });
    },
  });

  /**
   * Deletar a própria conta (Configurações do Harém): divórcio de todos os
   * casados, remoção em cascata e registro de auditoria em account_deletions.
   * Irreversível; voltar ao jogo recria a conta do zero via ensureUser.
   */
  fastify.delete('/api/web/user/:publicId/account', {
    schema: {
      description: 'Remove a conta do próprio usuário (exige token do dono e frase de confirmação)',
      tags: ['Usuário (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      querystring: {
        type: 'object',
        required: ['token', 'confirmPhrase'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          confirmPhrase: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const { token, confirmPhrase } = request.query as { token: string; confirmPhrase: string };

      const user = await fastify.prisma.user.findUnique({
        where: { publicId },
        select: { id: true },
      });
      if (!user) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }

      const session = await webSessionService.validateUserSession(publicId, token);
      if (!session.valid) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }
      if (session.userId !== user.id) {
        return reply.status(403).send({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Apenas o dono pode deletar a própria conta.' },
        });
      }
      if (confirmPhrase !== 'Quero deletar minha conta') {
        return reply.status(400).send({
          success: false,
          error: { code: 'CONFIRM_PHRASE_MISMATCH', message: 'Frase de confirmação incorreta.' },
        });
      }

      const userDataService = new UserDataService(fastify.prisma);
      const result = await userDataService.deleteAccount(user.id, 'self');
      if (!result.deleted) {
        return reply.status(404).send({
          success: false,
          error: { code: 'USER_NOT_FOUND', message: 'Usuário não encontrado.' },
        });
      }
      await webSessionService.invalidateUserSession(token);
      request.log.info({ userId: user.id, freedMarriages: result.freedMarriages }, 'Conta deletada pelo próprio usuário');
      return reply.send({
        success: true,
        data: {
          freedMarriages: result.freedMarriages,
          message: 'Conta deletada. Todos os casamentos foram desfeitos.',
        },
      });
    },
  });

  /**
   * Transcendência: o usuário abre mão de 1 slot mítico (sem volta) para tornar
   * um personagem do próprio harém lendário. Exige frase de confirmação.
   */
  fastify.post('/api/web/user/:publicId/transcend', {
    schema: {
      description:
        'Consome 1 slot mítico (sem volta) e muda o rank de um personagem do harém para LENDARIO',
      tags: ['Míticos (Web)'],
      params: {
        type: 'object',
        required: ['publicId'],
        properties: { publicId: { type: 'string' } },
        additionalProperties: false,
      },
      body: {
        type: 'object',
        required: ['token', 'characterId', 'confirmation'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string' },
          confirmation: { type: 'string', minLength: 5, maxLength: 300 },
        },
      },
    },
    handler: async (request, reply) => {
      const { publicId } = request.params as { publicId: string };
      const body = request.body as {
        token: string;
        characterId: string;
        confirmation: string;
      };

      return withBusinessSpan('mythic transcend', {}, async (span) => {
        const reject = (status: number, code: string, message: string) => {
          setOutcome('rejected', reasonFromCode(code), span);
          return reply.status(status).send({
            success: false,
            error: { code, message },
          });
        };

        const session =
          publicId === 'token-session'
            ? await webSessionService.validateTokenOnly(body.token)
            : await webSessionService.validateUserSession(publicId, body.token);

        if (!session.valid || !session.userId) {
          return reject(401, 'UNAUTHORIZED', 'Sessão inválida ou expirada.');
        }

        setAttrs({ 'waifu.user.id': userIdAttr(session.userId) }, span);

        const user = await fastify.prisma.user.findUnique({
          where: { id: session.userId },
          select: { id: true, name: true, mythicSlots: true },
        });

        if (!user) {
          return reject(404, 'USER_NOT_FOUND', 'Usuário não encontrado.');
        }

        // Slots disponíveis: total menos os míticos já forjados (mesma regra do POST /mythics).
        const usedMythics = await fastify.prisma.character.count({
          where: { creatorUserId: user.id, isMythic: true },
        });
        const availableSlots = Math.max(0, user.mythicSlots - usedMythics);
        if (availableSlots <= 0) {
          return reject(
            403,
            'NO_MYTHIC_SLOTS',
            `Você precisa de pelo menos 1 slot mítico disponível para transcender (${usedMythics} em uso de ${user.mythicSlots}). Doe para a Ravena (R$ 50 = 1 slot) para liberar um!`,
          );
        }

        const entry = await fastify.prisma.haremEntry.findFirst({
          where: { userId: user.id, characterId: body.characterId },
          include: { character: true },
        });

        if (!entry) {
          return reject(
            404,
            'HAREM_CHARACTER_NOT_FOUND',
            'Só é possível transcender personagem que está no seu harém.',
          );
        }

        const character = entry.character;
        setAttrs({ 'waifu.character.rarity': character.baseRarity }, span);

        if (character.isMythic) {
          return reject(
            409,
            'MYTHIC_NOT_ALLOWED',
            'Personagens míticos já são lendários próprios - não precisam transcender.',
          );
        }

        if (character.baseRarity === 'LEGENDARY') {
          return reject(409, 'ALREADY_LEGENDARY', `${character.name} já é Lendária.`);
        }

        // Frase de confirmação: case-insensitive e sem acentos (aceita "mítico" e "miticio").
        if (!transcendConfirmationMatches(character.name, body.confirmation || '')) {
          return reject(
            400,
            'INVALID_CONFIRMATION',
            `A confirmação não corresponde à frase exigida: "${transcendRequiredPhrase(character.name)}"`,
          );
        }

        // Débito do slot com guarda atômica (mythicSlots >= usedMythics + 1), mudança de rank
        // com guarda contra dupla transcendência concorrente e registro de auditoria na mesma transação.
        class TranscendAbort extends Error {
          constructor(public readonly reason: 'NO_MYTHIC_SLOTS' | 'ALREADY_LEGENDARY') {
            super(reason);
          }
        }

        let usedMythicsFinal = usedMythics;
        try {
          await fastify.prisma.$transaction(async (tx) => {
            usedMythicsFinal = await tx.character.count({
              where: { creatorUserId: user.id, isMythic: true },
            });
            const updatedUser = await tx.user.updateMany({
              where: { id: user.id, mythicSlots: { gte: usedMythicsFinal + 1 } },
              data: { mythicSlots: { decrement: 1 } },
            });
            if (updatedUser.count === 0) {
              throw new TranscendAbort('NO_MYTHIC_SLOTS');
            }
            const updatedChar = await tx.character.updateMany({
              where: { id: character.id, isMythic: false, baseRarity: { not: 'LEGENDARY' } },
              data: {
                baseRarity: 'LEGENDARY',
                promotedRarityFloor: 'LEGENDARY',
                rarityRank: null,
              },
            });
            if (updatedChar.count === 0) {
              throw new TranscendAbort('ALREADY_LEGENDARY');
            }
            await tx.mythicAscension.create({
              data: {
                userId: user.id,
                characterId: character.id,
                characterName: character.name,
              },
            });
          });
        } catch (err) {
          if (err instanceof TranscendAbort) {
            if (err.reason === 'NO_MYTHIC_SLOTS') {
              return reject(
                403,
                'NO_MYTHIC_SLOTS',
                'Seus slots míticos acabaram de ser consumidos por outra ação. Tente novamente.',
              );
            }
            return reject(409, 'ALREADY_LEGENDARY', `${character.name} já é Lendária.`);
          }
          throw err;
        }

        const remainingSlots = Math.max(0, user.mythicSlots - 1 - usedMythicsFinal);
        await Promise.all([
          fastify.redis.del(`rarity:total:${character.baseRarity}`, 'rarity:total:LEGENDARY', 'cache:character_stats').catch(() => {}),
          catalogService.refreshPoolIfNeeded(true).catch(() => {}),
        ]);
        setAttrs({ 'waifu.mythic.remaining_slots': remainingSlots }, span);
        return reply.send({
          success: true,
          data: {
            characterId: character.id,
            name: character.name,
            baseRarity: 'LEGENDARY',
            slotsSpent: 1,
            totalSlots: Math.max(0, user.mythicSlots - 1),
            usedSlots: usedMythicsFinal,
            availableSlots: remainingSlots,
            message: `👑 ${character.name} transcendeu e agora é Lendária! O slot mítico foi consumido - sem volta.`,
          },
        });
      });
    },
  });

  // ==================== LOJA (SHOPPING -> LOJINHA) & INVENTÁRIO ====================

  const extractWebToken = (request: any): string => {
    const auth = request.headers?.authorization;
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      return auth.slice(7).trim();
    }
    const qToken = (request.query as any)?.token;
    if (typeof qToken === 'string' && qToken.trim()) return qToken.trim();
    const bToken = (request.body as any)?.token;
    if (typeof bToken === 'string' && bToken.trim()) return bToken.trim();
    return '';
  };

  fastify.get('/api/web/shop', {
    schema: {
      description: 'Lista os itens ativos da Lojinha (com progresso semanal, posse e saldo se token informado)',
      tags: ['Loja (Web)'],
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      let userId: string | undefined;
      if (token) {
        const session = await webSessionService.validateTokenOnly(token);
        if (session.valid && session.userId) {
          userId = session.userId;
        }
      }
      const result = await shopService.listShopForUser(userId);
      return reply.send({ success: true, data: result });
    },
  });

  fastify.post('/api/web/shop/buy', {
    schema: {
      description: 'Compra um item na Lojinha (estético ou consumível) de forma atômica',
      tags: ['Loja (Web)'],
      body: {
        type: 'object',
        required: ['itemId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          itemId: { type: 'string', minLength: 1, maxLength: 100 },
          quantity: { type: 'integer', minimum: 1, maximum: 50, default: 1 },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { itemId, quantity = 1 } = request.body as { itemId: string; quantity?: number };
      try {
        const result = await shopService.buyItem(session.userId, itemId, quantity);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message, details: err.details },
          });
        }
        throw err;
      }
    },
  });

  fastify.get('/api/web/user/inventory', {
    schema: {
      description: 'Retorna o inventário de consumíveis, backgrounds e bordas do usuário autenticado',
      tags: ['Loja (Web)'],
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const result = await shopService.getUserInventory(session.userId);
      return reply.send({ success: true, data: result });
    },
  });

  fastify.post('/api/web/user/inventory/use', {
    schema: {
      description: 'Usa um consumível do inventário do usuário autenticado',
      tags: ['Loja (Web)'],
      body: {
        type: 'object',
        required: ['itemId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          itemId: { type: 'string', minLength: 1, maxLength: 100 },
          characterId: { type: 'string', minLength: 1, maxLength: 100 },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { itemId, characterId } = request.body as { itemId: string; characterId?: string };
      try {
        const result = await shopService.useConsumable(session.userId, itemId, { characterId });
        if ('becameSoulmate' in result && result.becameSoulmate && result.character) {
          const user = await fastify.prisma.user.findUnique({
            where: { id: session.userId },
            select: { name: true },
          });
          notifyRavenaSoulmate({
            character: result.character,
            userName: user?.name || session.userId,
          });
        }
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message, details: err.details },
          });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/shop/equip-background', {
    schema: {
      description: 'Equipa ou remove o plano de fundo do harém público do usuário autenticado',
      tags: ['Loja (Web)'],
      body: {
        type: 'object',
        required: ['itemId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          itemId: { type: ['string', 'null'] },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { itemId } = request.body as { itemId: string | null };
      try {
        const result = await shopService.equipBackground(session.userId, itemId);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/shop/border-ornament', {
    schema: {
      description: 'Liga/desliga o enfeite (bolinhas) da borda equipada de um personagem do harém',
      tags: ['Loja (Web)'],
      body: {
        type: 'object',
        required: ['characterId', 'hide'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string', minLength: 1, maxLength: 100 },
          hide: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { characterId, hide } = request.body as { characterId: string; hide: boolean };
      try {
        const result = await shopService.toggleBorderOrnament(session.userId, characterId, hide);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/shop/equip-border', {
    schema: {
      description: 'Equipa ou remove uma borda do inventário em um personagem (normal ou Soulmate) do harém',
      tags: ['Loja (Web)'],
      body: {
        type: 'object',
        required: ['characterId', 'itemId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          characterId: { type: 'string', minLength: 1, maxLength: 100 },
          itemId: { type: ['string', 'null'] },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { characterId, itemId } = request.body as { characterId: string; itemId: string | null };
      try {
        const result = await shopService.equipBorder(session.userId, characterId, itemId);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/shop/equip-borders-bulk', {
    schema: {
      description: 'Equipa/remove bordas em massa: auto (distribui as melhores bordas aos melhores personagens do escopo), assign (uma borda nos personagens marcados) ou clear (remove do escopo). dryRun retorna o plano sem gravar.',
      tags: ['Loja (Web)'],
      body: {
        type: 'object',
        required: ['mode'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          mode: { type: 'string', enum: ['auto', 'assign', 'clear'] },
          scope: { type: 'string', enum: ['harem', 'collection'], default: 'harem' },
          collectionId: { type: ['string', 'null'] },
          itemId: { type: ['string', 'null'] },
          characterIds: { type: 'array', items: { type: 'string' }, maxItems: 5000 },
          dryRun: { type: 'boolean', default: false },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { mode, scope, collectionId, itemId, characterIds, dryRun } = request.body as {
        mode: 'auto' | 'assign' | 'clear';
        scope?: 'harem' | 'collection';
        collectionId?: string | null;
        itemId?: string | null;
        characterIds?: string[];
        dryRun?: boolean;
      };
      try {
        const result = await shopService.equipBordersBulk(session.userId, {
          mode,
          scope: scope ?? 'harem',
          collectionId: collectionId ?? null,
          itemId: itemId ?? null,
          characterIds,
          dryRun: Boolean(dryRun),
        });
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    },
  });

  fastify.post('/api/web/user/collections/:collectionId/background', {
    schema: {
      description: 'Equipa ou remove um plano de fundo comprado na Loja especificamente para uma coleção do harém',
      tags: ['Loja (Web)'],
      params: {
        type: 'object',
        required: ['collectionId'],
        additionalProperties: false,
        properties: {
          collectionId: { type: 'string', minLength: 1, maxLength: 100 },
        },
      },
      body: {
        type: 'object',
        required: ['itemId'],
        additionalProperties: false,
        properties: {
          token: { type: 'string' },
          itemId: { type: ['string', 'null'] },
        },
      },
    },
    handler: async (request, reply) => {
      const token = extractWebToken(request);
      const session = await webSessionService.validateTokenOnly(token);
      if (!session.valid || !session.userId) {
        return reply.status(401).send({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' },
        });
      }

      const { collectionId } = request.params as { collectionId: string };
      const { itemId } = request.body as { itemId: string | null };
      try {
        const result = await shopService.equipCollectionBackground(session.userId, collectionId, itemId);
        return reply.send({ success: true, data: result });
      } catch (err: any) {
        if (err instanceof DomainError) {
          return reply.status(err.statusCode).send({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        throw err;
      }
    },
  });

  fastify.get('/sobre', async (_request, reply) => {
    return reply.sendFile('sobre.html');
  });
};
