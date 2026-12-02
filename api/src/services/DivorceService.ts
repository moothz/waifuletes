import { PrismaClient, Prisma, Rarity, ListingStatus } from '@prisma/client';
import { Redis } from 'ioredis';
import { DomainError } from '../errors/DomainError.js';
import { calculateDivorceRefund, getDailyDivorceRate, calculateRankMultiplier } from '../utils/rarityCalculator.js';
import { config } from '../config.js';
import { withBusinessSpan, withSpan, userIdAttr, addEvent, setAttrs } from '../telemetry.js';
import { MarketInvestmentService, BASE_MONEY_SUPPLY, INFLATION_ALPHA } from './MarketInvestmentService.js';
import { rejectPendingOffersForListings } from './MarketService.js';

export class DivorceService {
  constructor(
    private prisma: PrismaClient,
    private marketInvestmentService?: MarketInvestmentService,
    private redis?: Redis
  ) {}

  /**
   * Retorna informações sobre o ciclo de reset diário (04:00 BRT / 07:00 UTC)
   */
  getDailyCycleInfo(date: Date = new Date()): { currentCycleStart: Date; nextReset: Date; secondsUntilReset: number } {
    const resetHourUtc = config.DAILY_RESET_HOUR_UTC ?? 7;
    const resetMinuteUtc = config.DAILY_RESET_MINUTE_UTC ?? 0;
    const todayReset = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), resetHourUtc, resetMinuteUtc, 0, 0)
    );

    let currentCycleStart: Date;
    let nextReset: Date;

    if (date.getTime() < todayReset.getTime()) {
      nextReset = todayReset;
      currentCycleStart = new Date(todayReset.getTime() - 24 * 60 * 60 * 1000);
    } else {
      currentCycleStart = todayReset;
      nextReset = new Date(todayReset.getTime() + 24 * 60 * 60 * 1000);
    }

    const secondsUntilReset = Math.max(1, Math.ceil((nextReset.getTime() - date.getTime()) / 1000));
    return { currentCycleStart, nextReset, secondsUntilReset };
  }

  private dailyDivorceKey(userId: string, rarity: string): string {
    return `divorce:daily:${userId}:${rarity.toUpperCase()}`;
  }

  /**
   * Consulta a contagem diária de divórcios do usuário para uma determinada raridade.
   * Utiliza Redis prioritariamente; se indisponível ou em cache miss, recorre ao histórico em PostgreSQL.
   */
  async getDailyDivorceCount(userId: string, rarity: Rarity | string): Promise<number> {
    const normRarity = String(rarity).toUpperCase();
    const cycle = this.getDailyCycleInfo();

    if (this.redis) {
      try {
        const key = this.dailyDivorceKey(userId, normRarity);
        const val = await this.redis.get(key);
        if (val !== null) {
          return Math.max(0, parseInt(val, 10) || 0);
        }
      } catch {
        // Fallback para PostgreSQL caso o Redis falhe momentaneamente
      }
    }

    // Fallback: consulta auditoria de transações do PostgreSQL no ciclo diário atual
    try {
      const countResult = await this.prisma.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*) as count
        FROM kakera_transactions
        WHERE "userId" = ${userId}
          AND "reason" = 'DIVORCE'::"KakeraReason"
          AND "createdAt" >= ${cycle.currentCycleStart}
          AND UPPER(COALESCE(metadata->>'rarity', '')) = ${normRarity}
      `;
      const countFromDb = Number(countResult[0]?.count || 0);

      // Reabastece o Redis com o TTL até o reset
      if (this.redis) {
        try {
          const key = this.dailyDivorceKey(userId, normRarity);
          await this.redis.set(key, String(countFromDb), 'EX', cycle.secondsUntilReset);
        } catch {
          // Ignora falhas de escrita de cache
        }
      }

      return countFromDb;
    } catch {
      return 0;
    }
  }

  /**
   * Incrementa atomicamente a contagem diária de divórcio para a raridade no Redis
   */
  async incrementDailyDivorceCount(userId: string, rarity: Rarity | string): Promise<number> {
    const normRarity = String(rarity).toUpperCase();
    const cycle = this.getDailyCycleInfo();

    if (this.redis) {
      try {
        const key = this.dailyDivorceKey(userId, normRarity);
        const exists = await this.redis.exists(key);
        if (!exists) {
          const prior = await this.getDailyDivorceCount(userId, normRarity);
          const next = prior + 1;
          await this.redis.set(key, String(next), 'EX', cycle.secondsUntilReset);
          return next;
        }
        return await this.redis.incr(key);
      } catch {
        // Ignora erros de cache
      }
    }
    return 1;
  }

  /**
   * Remove (cancela) os anúncios ativos do personagem nos classificados quando o usuário perde a posse.
   * Mantém o histórico para auditoria: o status vai para CANCELLED, e as ofertas pendentes são
   * canceladas com notificação para os compradores no próximo roll (buyerNotifiedStatus).
   * Deve rodar dentro da mesma transação do divórcio para garantir consistência.
   */
  async cancelCharacterListings(
    tx: Prisma.TransactionClient,
    userId: string,
    characterId: string,
    _cancelReason?: string
  ): Promise<number> {
    const listings = await tx.marketListing.findMany({
      where: { userId, characterId, status: ListingStatus.ACTIVE },
      select: { id: true },
    });

    if (listings.length === 0) {
      return 0;
    }

    const listingIds = listings.map((l) => l.id);

    await rejectPendingOffersForListings(tx, listingIds);

    await tx.marketListing.updateMany({
      where: { id: { in: listingIds } },
      data: { status: ListingStatus.CANCELLED },
    });

    return listingIds.length;
  }

  async getInflationMultiplier(): Promise<number> {
    if (this.marketInvestmentService) {
      try {
        const stats = await this.marketInvestmentService.getMacroStats();
        return stats.inflationMultiplier || 1.0;
      } catch {
        // Fallback para cálculo direto se o serviço falhar
      }
    }

    try {
      const kakeraSumResult = await this.prisma.user.aggregate({
        _sum: { kakera: true },
        where: { id: { not: 'test_web_user_1' } },
      });
      const circulatingKakera = kakeraSumResult._sum.kakera ?? BASE_MONEY_SUPPLY;
      const ratioMoney = Math.max(1, circulatingKakera / BASE_MONEY_SUPPLY);
      return Number((1 + INFLATION_ALPHA * Math.log(ratioMoney)).toFixed(4));
    } catch {
      return 1.0;
    }
  }

  /**
   * Obtém a posição (rank) do personagem dentro de sua categoria (raridade) e o total de personagens da raridade
   */
  async getCharacterRarityRankAndTotal(
    character: { id: string; baseRarity: Rarity; rarityRank?: number | null; rank?: number | null; popularityScore?: number | null; claimCount?: number | null }
  ): Promise<{ position: number; total: number; multiplier: number }> {
    const rarity = character.baseRarity;

    // Total de personagens na raridade (com cache em Redis se disponível)
    let total = 0;
    const totalKey = `rarity:total:${rarity}`;
    if (this.redis) {
      const cachedTotal = await this.redis.get(totalKey).catch(() => null);
      if (cachedTotal) total = parseInt(cachedTotal, 10);
    }
    if (!total) {
      if (typeof this.prisma?.character?.count === 'function') {
        try {
          total = await this.prisma.character.count({ where: { baseRarity: rarity, isActive: true } });
        } catch {
          total = 1000;
        }
      } else {
        total = 1000;
      }
      if (this.redis && total > 0) {
        await this.redis.set(totalKey, String(total), 'EX', 3600).catch(() => {});
      }
    }
    if (total <= 0) total = 1000;

    // Posição do personagem na raridade
    let position = character.rarityRank ?? null;
    if (!position) {
      try {
        if (typeof this.prisma?.$queryRaw !== 'function') {
          throw new Error('No queryRaw');
        }
        const countResult = await this.prisma.$queryRaw<{ count: bigint }[]>`
          SELECT COUNT(*) as count
          FROM characters
          WHERE "baseRarity" = ${rarity}::"Rarity"
            AND "isActive" = true
            AND (
              (rank IS NOT NULL AND ${character.rank ?? null} IS NOT NULL AND rank < ${character.rank})
              OR (${character.rank ?? null} IS NULL AND rank IS NOT NULL)
              OR (
                (rank = ${character.rank ?? null} OR (rank IS NULL AND ${character.rank ?? null} IS NULL))
                AND "popularityScore" > ${character.popularityScore ?? 0}
              )
              OR (
                (rank = ${character.rank ?? null} OR (rank IS NULL AND ${character.rank ?? null} IS NULL))
                AND "popularityScore" = ${character.popularityScore ?? 0}
                AND "claimCount" > ${character.claimCount ?? 0}
              )
              OR (
                (rank = ${character.rank ?? null} OR (rank IS NULL AND ${character.rank ?? null} IS NULL))
                AND "popularityScore" = ${character.popularityScore ?? 0}
                AND "claimCount" = ${character.claimCount ?? 0}
                AND id < ${character.id}
              )
            )
        `;
        position = Number(countResult[0]?.count || 0) + 1;
      } catch {
        position = Math.max(1, Math.round(total / 2));
      }
    }

    const multiplier = calculateRankMultiplier(position, total);
    return { position, total, multiplier };
  }

  /**
   * Resolve a entrada do harém priorizando estritamente match exato de ID antes de buscar por nome.
   * Evita que um ID curto (ex.: "asta") colida com o nome de outro personagem no harém (ex.: "asta-black-clover" com name="Asta").
   */
  private async resolveHaremEntry(userId: string, characterId: string) {
    const trimmed = (characterId || '').trim();
    if (!trimmed) {
      return {
        entry: null,
        ambiguous: false as const,
        matches: [] as Array<{ id: string; name: string; series: string }>,
      };
    }

    // 1. Match exato pela chave composta (userId, characterId)
    let haremEntry = await this.prisma.haremEntry.findUnique({
      where: {
        userId_characterId: {
          userId,
          characterId: trimmed,
        },
      },
      include: {
        character: true,
        collection: true,
      },
    });

    if (haremEntry) {
      return {
        entry: haremEntry,
        ambiguous: false as const,
        matches: [] as Array<{ id: string; name: string; series: string }>,
      };
    }

    // 2. Match pelo ID normalizado em lowercase (ex.: usuário digitou ID com maiúsculas)
    const lower = trimmed.toLowerCase();
    if (lower !== trimmed) {
      haremEntry = await this.prisma.haremEntry.findUnique({
        where: {
          userId_characterId: {
            userId,
            characterId: lower,
          },
        },
        include: {
          character: true,
          collection: true,
        },
      });

      if (haremEntry) {
        return {
          entry: haremEntry,
          ambiguous: false as const,
          matches: [] as Array<{ id: string; name: string; series: string }>,
        };
      }
    }

    // 3. Fallback por nome exato (case-insensitive) apenas se nenhum ID exato existir no harém
    const nameMatches = await this.prisma.haremEntry.findMany({
      where: {
        userId,
        character: {
          name: { equals: trimmed, mode: 'insensitive' },
        },
      },
      include: {
        character: true,
        collection: true,
      },
      take: 5,
    });

    if (nameMatches.length === 1) {
      return {
        entry: nameMatches[0],
        ambiguous: false as const,
        matches: [] as Array<{ id: string; name: string; series: string }>,
      };
    }

    if (nameMatches.length > 1) {
      return {
        entry: null,
        ambiguous: true as const,
        matches: nameMatches.map((m) => ({
          id: m.character.id,
          name: m.character.name,
          series: m.character.series,
        })),
      };
    }

    return {
      entry: null,
      ambiguous: false as const,
      matches: [] as Array<{ id: string; name: string; series: string }>,
    };
  }

  /**
   * Consulta a estimativa de reembolso de divórcio antes da confirmação
   */
  async previewDivorce(userId: string, characterId: string) {
    const resolved = await this.resolveHaremEntry(userId, characterId);
    if (resolved.ambiguous) {
      const options = resolved.matches.map((m) => `${m.id} (${m.series})`).join(', ');
      throw new DomainError(
        'AMBIGUOUS_CHARACTER_NAME',
        `Você possui mais de um personagem com esse nome. Informe o ID exato: ${options}.`
      );
    }
    const haremEntry = resolved.entry;

    if (!haremEntry) {
      throw new DomainError('CHARACTER_NOT_IN_HAREM', 'Você não possui este personagem no seu harém.');
    }

    const isLocked = Boolean(haremEntry.isLocked || haremEntry.collection?.isLocked);
    const lockReason = haremEntry.isLocked
      ? 'Este personagem está bloqueado contra divórcio. Desbloqueie-o nas opções do card.'
      : haremEntry.collection?.isLocked
      ? `Este personagem pertence à coleção "${haremEntry.collection.name}", que está bloqueada contra divórcio.`
      : undefined;

    const { character, keys } = haremEntry;
    if (character.isMythic) {
      throw new DomainError('CANNOT_DIVORCE_MYTHIC', 'Personagens Míticos são criações perpétuas e não podem ser divorciados no jogo tradicional.');
    }
    const soulmateRecord = await this.prisma.soulmate.findUnique({
      where: {
        userId_characterId: {
          userId,
          characterId: character.id,
        },
      },
    });

    const isSoulmate = keys >= (config.SOULMATE_KEYS_REQUIRED ?? 10) || Boolean(soulmateRecord);
    const inflationMultiplier = await this.getInflationMultiplier();

    // Posição no rank da raridade e multiplicador correspondente (1x a 7x)
    const { position: rarityPosition, total: rarityTotal, multiplier: rankMultiplier } =
      await withSpan('divorce rank.lookup', {}, () => this.getCharacterRarityRankAndTotal(character));

    // Soft Limite diário por raridade
    const previousDailyDivorces = await this.getDailyDivorceCount(userId, character.baseRarity);
    const projectedDivorceNumber = previousDailyDivorces + 1;
    const refundRate = getDailyDivorceRate(projectedDivorceNumber);
    const nextTierRefundRate = getDailyDivorceRate(projectedDivorceNumber + 1);

    const refund = calculateDivorceRefund(character.baseRarity, keys, {
      isSoulmate,
      inflationMultiplier,
      dailyDivorceRate: refundRate,
      rankMultiplier,
      payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
    });

    const cycle = this.getDailyCycleInfo();

    return {
      refundedKakera: refund.netKakera,
      fullRefundKakera: refund.fullNetKakera,
      rawValue: refund.rawValue,
      keysBonus: refund.keysBonus,
      baseValue: refund.baseValue,
      keysLost: keys - refund.remainingKeys,
      currentKeys: keys,
      isSoulmate,
      isLocked,
      lockReason,
      inflationMultiplier,
      rankMultiplier,
      rarityPosition,
      rarityTotal,
      dailyDivorceCount: previousDailyDivorces,
      divorceTier: projectedDivorceNumber,
      refundRate,
      refundRatePercent: `${Math.round(refundRate * 100)}%`,
      nextTierRefundRate,
      secondsUntilReset: cycle.secondsUntilReset,
      character: {
        id: character.id,
        name: character.name,
        series: character.series,
        rarity: character.baseRarity,
      },
    };
  }

  async divorce(userId: string, characterId: string) {
    return withBusinessSpan('divorce', { 'waifu.user.id': userIdAttr(userId) }, () => this.divorceImpl(userId, characterId));
  }

  private async divorceImpl(userId: string, characterId: string) {
    // 1. Localizar o personagem priorizando estritamente ID exato antes de nome
    const resolved = await this.resolveHaremEntry(userId, characterId);
    if (resolved.ambiguous) {
      const options = resolved.matches.map((m) => `${m.id} (${m.series})`).join(', ');
      return {
        success: false,
        error: {
          code: 'AMBIGUOUS_CHARACTER_NAME',
          message: `Você possui mais de um personagem com esse nome. Informe o ID exato: ${options}.`,
        },
      };
    }
    const haremEntry = resolved.entry;

    if (!haremEntry) {
      return {
        success: false,
        error: {
          code: 'CHARACTER_NOT_IN_HAREM',
          message: 'Você não possui este personagem no seu harém.',
        },
      };
    }

    if (haremEntry.isLocked) {
      return {
        success: false,
        error: {
          code: 'CHARACTER_LOCKED',
          message: 'Este personagem está bloqueado contra divórcio. Desbloqueie-o nas opções do card.',
        },
      };
    }

    if (haremEntry.collection?.isLocked) {
      return {
        success: false,
        error: {
          code: 'COLLECTION_LOCKED',
          message: `Este personagem pertence à coleção "${haremEntry.collection.name}", que está bloqueada contra divórcio.`,
        },
      };
    }

    const { character, keys } = haremEntry;
    if (character.isMythic) {
      throw new DomainError('CANNOT_DIVORCE_MYTHIC', 'Personagens Míticos são criações perpétuas e não podem ser divorciados no jogo tradicional.');
    }

    // 2. Verificar se o personagem é Soulmate (10+ chaves ou na tabela soulmates)
    const soulmateRecord = await this.prisma.soulmate.findUnique({
      where: {
        userId_characterId: {
          userId,
          characterId: character.id,
        },
      },
    });

    const isSoulmate = keys >= (config.SOULMATE_KEYS_REQUIRED ?? 10) || Boolean(soulmateRecord);
    const inflationMultiplier = await this.getInflationMultiplier();

    // Posição no rank da raridade e multiplicador correspondente (1x a 7x)
    const { position: rarityPosition, total: rarityTotal, multiplier: rankMultiplier } =
      await withSpan('divorce rank.lookup', {}, () => this.getCharacterRarityRankAndTotal(character));

    // 3. Consultar Soft Limite diário por raridade
    const previousDailyDivorces = await this.getDailyDivorceCount(userId, character.baseRarity);
    const currentDivorceNumber = previousDailyDivorces + 1;
    const refundRate = getDailyDivorceRate(currentDivorceNumber);
    const nextTierRefundRate = getDailyDivorceRate(currentDivorceNumber + 1);

    // 4. Calcular reembolso de Kakera com penalidade base e taxa de soft limite
    const refund = calculateDivorceRefund(character.baseRarity, keys, {
      isSoulmate,
      inflationMultiplier,
      dailyDivorceRate: refundRate,
      rankMultiplier,
      payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
    });
    setAttrs({
      'waifu.character.rarity': character.baseRarity,
      'waifu.divorce.soulmate': isSoulmate,
      'waifu.divorce.daily_number': currentDivorceNumber,
      'waifu.divorce.soft_limit_applied': refundRate < 1.0,
      'waifu.divorce.rank_multiplier': rankMultiplier,
      'waifu.divorce.rarity_position': rarityPosition,
      'waifu.divorce.rarity_total': rarityTotal,
    });

    // 5. Executar transação atômica
    let cancelledListings = 0;

    const result = await this.prisma.$transaction(async (tx) => {
      // Remove do harém
      await tx.haremEntry.delete({
        where: { id: haremEntry.id },
      });

      // Remove de soulmate se existir vínculo
      if (soulmateRecord) {
        await tx.soulmate.delete({
          where: { id: soulmateRecord.id },
        });
      }

      // Apaga o anúncio do personagem nos classificados (o usuário não é mais o dono)
      cancelledListings = await this.cancelCharacterListings(
        tx,
        userId,
        character.id,
        'O divórcio encerrou o anúncio: o vendedor não possui mais este personagem.'
      );

      // Decrementa claimCount de forma segura evitando valores negativos
      await tx.$executeRaw`
        UPDATE characters
        SET "claimCount" = GREATEST(0, "claimCount" - 1)
        WHERE id = ${character.id}
      `;

      // Credita Kakera ao usuário
      const updatedUser = await tx.user.update({
        where: { id: userId },
        data: {
          kakera: { increment: refund.netKakera },
        },
      });

      // Registra no extrato com metadados completos de soft limit
      await tx.kakeraTransaction.create({
        data: {
          userId,
          amount: refund.netKakera,
          reason: 'DIVORCE',
          metadata: {
            characterId: character.id,
            characterName: character.name,
            rarity: character.baseRarity,
            keysAccumulated: keys,
            rawValue: refund.rawValue,
            rawBeforeInflation: refund.rawBeforeInflation,
            inflationMultiplier,
            rankMultiplier,
            rarityPosition,
            rarityTotal,
            penaltyRate: '5%',
            isSoulmate,
            dailyDivorceNumber: currentDivorceNumber,
            refundRate,
            fullRefundKakera: refund.fullNetKakera,
            softLimitApplied: refundRate < 1.0,
          },
        },
      });

      return updatedUser;
    });

    addEvent('tx.commit', { 'waifu.market.cancelled_listings': cancelledListings });

    // 6. Incrementa contador no Redis
    await this.incrementDailyDivorceCount(userId, character.baseRarity).catch(() => {});

    const cycle = this.getDailyCycleInfo();

    return {
      success: true,
      data: {
        message: isSoulmate
          ? `💖 Divórcio Dourado! Você se separou de ${character.name} (Soulmate). Recebeu ${refund.netKakera} ${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}! 💔`
          : `Você se divorciou de ${character.name}. Recebeu ${refund.netKakera} ${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}! 💔`,
        refundedKakera: refund.netKakera,
        fullRefundKakera: refund.fullNetKakera,
        keysLost: keys - refund.remainingKeys,
        newKakeraBalance: result.kakera,
        cancelledListings,
        isSoulmate,
        inflationMultiplier,
        rankMultiplier,
        rarityPosition,
        rarityTotal,
        dailyDivorceCount: currentDivorceNumber,
        refundRate,
        refundRatePercent: `${Math.round(refundRate * 100)}%`,
        nextTierRefundRate,
        secondsUntilReset: cycle.secondsUntilReset,
        character: {
          id: character.id,
          name: character.name,
          series: character.series,
          rarity: character.baseRarity,
        },
      },
    };
  }

  /**
   * Compensa o dono quando o admin aprova uma denúncia que remove o personagem do catálogo.
   * O personagem sai do harém (como um divórcio) e o dono recebe o valor cheio do divórcio
   * (sem o soft limite diário) vezes REPORT_REMOVAL_COMPENSATION_MULTIPLIER (20x), ou vezes
   * REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER (30x) se foi o próprio dono quem denunciou.
   * Épico e Lendário usam as variantes _HIGH (15x / 20x).
   * Não conta no limite diário de divórcios. Deve rodar antes de desativar o personagem,
   * para que a posição no rank da raridade ainda o considere.
   * Retorna null se ninguém for casado com o personagem.
   */
  async compensateReportRemoval(characterId: string, reporterUserId?: string | null) {
    return withBusinessSpan('divorce report_compensation', {}, () =>
      this.compensateReportRemovalImpl(characterId, reporterUserId)
    );
  }

  private async compensateReportRemovalImpl(characterId: string, reporterUserId?: string | null) {
    const haremEntry = await this.prisma.haremEntry.findUnique({
      where: { characterId },
      include: { character: true },
    });

    if (!haremEntry) {
      setAttrs({ 'waifu.divorce.report_compensated': false });
      return null;
    }

    const { character, keys, userId } = haremEntry;
    setAttrs({ 'waifu.user.id': userIdAttr(userId) });

    const soulmateRecord = await this.prisma.soulmate.findUnique({
      where: { userId_characterId: { userId, characterId: character.id } },
    });
    const isSoulmate = keys >= (config.SOULMATE_KEYS_REQUIRED ?? 10) || Boolean(soulmateRecord);
    const inflationMultiplier = await this.getInflationMultiplier();
    const { position: rarityPosition, total: rarityTotal, multiplier: rankMultiplier } =
      await withSpan('divorce rank.lookup', {}, () => this.getCharacterRarityRankAndTotal(character));

    const refund = calculateDivorceRefund(character.baseRarity, keys, {
      isSoulmate,
      inflationMultiplier,
      dailyDivorceRate: 1.0,
      rankMultiplier,
      payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
    });

    const selfReported = Boolean(reporterUserId && reporterUserId === userId);
    const highRarity = character.baseRarity === 'EPIC' || character.baseRarity === 'LEGENDARY';
    const compensationMultiplier = highRarity
      ? (selfReported ? config.REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER_HIGH : config.REPORT_REMOVAL_COMPENSATION_MULTIPLIER_HIGH)
      : (selfReported ? config.REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER : config.REPORT_REMOVAL_COMPENSATION_MULTIPLIER);
    const compensation = Math.max(0, Math.round(refund.fullNetKakera * compensationMultiplier));

    setAttrs({
      'waifu.divorce.report_compensated': true,
      'waifu.character.rarity': character.baseRarity,
      'waifu.divorce.soulmate': isSoulmate,
      'waifu.divorce.rank_multiplier': rankMultiplier,
      'waifu.divorce.self_reported': selfReported,
      'waifu.divorce.compensation_multiplier': compensationMultiplier,
      'waifu.divorce.base_value': refund.fullNetKakera,
      'waifu.kakera.amount': compensation,
    });

    let cancelledListings = 0;
    const updatedUser = await this.prisma.$transaction(async (tx) => {
      // Apagar pelo id garante que duas aprovações simultâneas não paguem duas vezes (a segunda falha aqui)
      await tx.haremEntry.delete({ where: { id: haremEntry.id } });

      await tx.soulmate.deleteMany({ where: { userId, characterId: character.id } });

      cancelledListings = await this.cancelCharacterListings(
        tx,
        userId,
        character.id,
        'O personagem foi removido do catálogo por denúncia.'
      );

      await tx.$executeRaw`
        UPDATE characters
        SET "claimCount" = GREATEST(0, "claimCount" - 1)
        WHERE id = ${character.id}
      `;

      const user = await tx.user.update({
        where: { id: userId },
        data: { kakera: { increment: compensation } },
      });

      await tx.kakeraTransaction.create({
        data: {
          userId,
          amount: compensation,
          reason: 'ADMIN_GRANT',
          metadata: {
            source: 'report_removal_compensation',
            characterId: character.id,
            characterName: character.name,
            rarity: character.baseRarity,
            keysAccumulated: keys,
            isSoulmate,
            inflationMultiplier,
            rankMultiplier,
            rarityPosition,
            rarityTotal,
            divorceValue: refund.fullNetKakera,
            compensationMultiplier,
            selfReported,
          },
        },
      });

      return user;
    });

    addEvent('tx.commit', { 'waifu.market.cancelled_listings': cancelledListings });

    return {
      userId,
      characterId: character.id,
      characterName: character.name,
      divorceValue: refund.fullNetKakera,
      compensationMultiplier,
      compensation,
      selfReported,
      isSoulmate,
      cancelledListings,
      newKakeraBalance: updatedUser.kakera,
    };
  }

  /**
   * Reembolsa todas as cotas compradas em um personagem removido por denúncia/deduplicação,
   * devolvendo o valor investido com bônus (padrão: +5%, config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE).
   * Aplica-se tanto a investidores terceiros quanto ao próprio dono casado.
   */
  async refundReportRemovalInvestments(characterId: string) {
    return withBusinessSpan('divorce report_investment_refund', {}, () =>
      this.refundReportRemovalInvestmentsImpl(characterId)
    );
  }

  private async refundReportRemovalInvestmentsImpl(characterId: string) {
    if (typeof (this.prisma as any).characterInvestment?.findMany !== 'function') {
      setAttrs({ 'waifu.divorce.investments_refunded_count': 0 });
      return [];
    }

    const investments = await this.prisma.characterInvestment.findMany({
      where: { characterId },
      include: {
        character: { select: { id: true, name: true } },
      },
    });

    if (investments.length === 0) {
      setAttrs({ 'waifu.divorce.investments_refunded_count': 0 });
      return [];
    }

    const refundRate = config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE;
    const refunded: Array<{
      userId: string;
      characterId: string;
      characterName: string;
      shares: number;
      totalInvested: number;
      refundAmount: number;
      bonusAmount: number;
      refundRate: number;
    }> = [];

    let totalRefunded = 0;

    await this.prisma.$transaction(async (tx) => {
      for (const inv of investments) {
        // Apagar pelo id garante idempotência caso duas aprovações ocorram simultaneamente
        await tx.characterInvestment.delete({ where: { id: inv.id } });

        const refundAmount = Math.max(0, Math.round(inv.totalZinthos * refundRate));
        const bonusAmount = refundAmount - inv.totalZinthos;
        const characterName = inv.character?.name || characterId;

        if (refundAmount > 0) {
          await tx.user.update({
            where: { id: inv.userId },
            data: { kakera: { increment: refundAmount } },
          });

          await tx.kakeraTransaction.create({
            data: {
              userId: inv.userId,
              amount: refundAmount,
              reason: 'MARKET_REFUND',
              metadata: {
                source: 'report_removal_investment_refund',
                characterId,
                characterName,
                shares: inv.shares,
                totalInvested: inv.totalZinthos,
                refundRate,
                bonusAmount,
                refundAmount,
              },
            },
          });
        }

        totalRefunded += refundAmount;
        refunded.push({
          userId: inv.userId,
          characterId,
          characterName,
          shares: inv.shares,
          totalInvested: inv.totalZinthos,
          refundAmount,
          bonusAmount,
          refundRate,
        });
      }
    });

    setAttrs({
      'waifu.divorce.investments_refunded_count': refunded.length,
      'waifu.divorce.investment_refund_rate': refundRate,
      'waifu.kakera.amount': totalRefunded,
    });
    addEvent('tx.commit', { 'waifu.divorce.investments_refunded_count': refunded.length });

    return refunded;
  }

  async forceDivorce(userId: string, characterId: string) {
    const resolved = await this.resolveHaremEntry(userId, characterId);
    if (resolved.ambiguous) {
      const options = resolved.matches.map((m) => `${m.id} (${m.series})`).join(', ');
      return {
        success: false,
        error: {
          code: 'AMBIGUOUS_CHARACTER_NAME',
          message: `Mais de um personagem corresponde a "${characterId}" no harém de ${userId}. Use o ID exato: ${options}.`,
        },
      };
    }
    const haremEntry = resolved.entry;

    if (!haremEntry) {
      return {
        success: false,
        error: {
          code: 'CHARACTER_NOT_IN_HAREM',
          message: `Personagem ${characterId} não está no harém de ${userId}.`,
        },
      };
    }

    let cancelledListings = 0;

    await this.prisma.$transaction(async (tx) => {
      await tx.haremEntry.delete({
        where: { id: haremEntry.id },
      });

      await tx.soulmate.deleteMany({
        where: {
          userId,
          characterId: haremEntry.characterId,
        },
      });

      // Apaga o anúncio do personagem nos classificados (o usuário não é mais o dono)
      cancelledListings = await this.cancelCharacterListings(
        tx,
        userId,
        haremEntry.characterId,
        'O anúncio foi encerrado: o vendedor não possui mais este personagem.'
      );

      await tx.$executeRaw`
        UPDATE characters
        SET "claimCount" = GREATEST(0, "claimCount" - 1)
        WHERE id = ${haremEntry.characterId}
      `;
    });

    return {
      success: true,
      data: {
        message: `Personagem ${haremEntry.characterId} foi removido à força do harém de ${userId}.`,
        cancelledListings,
      },
    };
  }
}
