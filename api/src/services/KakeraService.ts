import { PrismaClient, KakeraReason } from '@prisma/client';
import { CooldownService } from './CooldownService.js';
import {
  config,
  parseDailyPercents,
  DAILY_STREAK_DAYS,
  DEFAULT_DAILY_STREAK_BONUS_PERCENTS,
  DEFAULT_DAILY_HOSTING_BONUS_PERCENTS,
} from '../config.js';
import { DomainError } from '../errors/DomainError.js';
import { setAttrs } from '../telemetry.js';

/** Dias máximos da sequência do daily (a partir daí o bônus fica no do último dia). */
export const DAILY_STREAK_MAX_DAYS = DAILY_STREAK_DAYS;

/** Bônus percentual sobre a base do daily por dia de sequência (.env DAILY_STREAK_BONUS_PERCENTS). */
export const DAILY_STREAK_BONUS_PERCENT: Record<number, number> = parseDailyPercents(
  config.DAILY_STREAK_BONUS_PERCENTS,
  DEFAULT_DAILY_STREAK_BONUS_PERCENTS
);

/**
 * Bônus do daily atrelado à hospedagem: percentual da última taxa de hospedagem paga (ativa),
 * por dia de sequência (.env DAILY_HOSTING_BONUS_PERCENTS).
 */
export const DAILY_HOSTING_BONUS_PERCENT: Record<number, number> = parseDailyPercents(
  config.DAILY_HOSTING_BONUS_PERCENTS,
  DEFAULT_DAILY_HOSTING_BONUS_PERCENTS
);

/** Cada dia sem resgate desconta isto da sequência (nunca abaixo de 0) em vez de zerar. */
export const DAILY_STREAK_MISS_PENALTY = 3;

/** Piso do valor base do daily (depois da variância). */
export const DAILY_MIN_BASE_AMOUNT = 100;

/** Bônus da wishlist no daily: cada item soma base / WISHLIST_DAILY_BONUS_DIVISOR (+0,1% por item). */
export const WISHLIST_DAILY_BONUS_DIVISOR = 1000;

/** Teto do multiplicador da wishlist informado na resposta do daily (2x com 1000 itens). */
export const WISHLIST_DAILY_MULTIPLIER_CAP = 2.0;

export class KakeraService {
  constructor(
    private prisma: PrismaClient,
    private cooldownService: CooldownService
  ) {}

  /**
   * Sequência do resgate de hoje: +1 sobre a anterior, descontando DAILY_STREAK_MISS_PENALTY
   * por dia sem resgate (nunca abaixo de 0), até DAILY_STREAK_MAX_DAYS.
   */
  nextStreak(lastDailyTx: { createdAt: Date; metadata: unknown }, currentCycleStart: Date): number {
    const lastCycleStart = this.cooldownService.getDailyCycleInfo(new Date(lastDailyTx.createdAt)).currentCycleStart;
    const cyclesSince = Math.round((currentCycleStart.getTime() - lastCycleStart.getTime()) / (24 * 3600 * 1000));
    const missedDays = Math.max(0, cyclesSince - 1);
    const prevMeta = lastDailyTx.metadata as any;
    const prevStreak = typeof prevMeta?.streak === 'number' ? prevMeta.streak : 1;
    const afterMisses = Math.max(0, prevStreak - missedDays * DAILY_STREAK_MISS_PENALTY);
    return Math.min(DAILY_STREAK_MAX_DAYS, afterMisses + 1);
  }

  async claimDaily(userId: string) {
    const cycleInfo = this.cooldownService.getDailyCycleInfo();

    // 1. Reserva atômica do cooldown diário no Redis com SET ... NX até as 04:00
    const lockAcquired = await this.cooldownService.acquireDailyLock(userId, cycleInfo.secondsUntilReset);
    if (!lockAcquired) {
      const cooldown = await this.cooldownService.getDailyCooldown(userId);
      const hours = Math.floor(cooldown.remainingSeconds / 3600);
      const mins = Math.ceil((cooldown.remainingSeconds % 3600) / 60);
      return {
        success: false,
        error: {
          code: 'DAILY_COOLDOWN_ACTIVE',
          message: `Você já resgatou sua recompensa diária hoje! O próximo resgate reseta às 04:00 (em ${hours > 0 ? `${hours}h ` : ''}${mins}min).`,
          remainingSeconds: cooldown.remainingSeconds,
          retryAfter: cooldown.retryAfter || cycleInfo.nextReset,
        },
      };
    }

    // 2. Consulta última transação de recompensa diária para calcular streak e double-check de segurança
    const lastDailyTx = await this.prisma.kakeraTransaction.findFirst({
      where: { userId, reason: 'DAILY_REWARD' },
      orderBy: { createdAt: 'desc' },
    });

    // Se o banco já tiver transação no ciclo atual (ex: caso o Redis tenha sido resetado), bloqueia e restaura cooldown
    if (lastDailyTx && new Date(lastDailyTx.createdAt).getTime() >= cycleInfo.currentCycleStart.getTime()) {
      await this.cooldownService.setDailyCooldown(userId, cycleInfo.secondsUntilReset);
      const cooldown = await this.cooldownService.getDailyCooldown(userId);
      const hours = Math.floor(cooldown.remainingSeconds / 3600);
      const mins = Math.ceil((cooldown.remainingSeconds % 3600) / 60);
      return {
        success: false,
        error: {
          code: 'DAILY_COOLDOWN_ACTIVE',
          message: `Você já resgatou sua recompensa diária hoje! O próximo resgate reseta às 04:00 (em ${hours > 0 ? `${hours}h ` : ''}${mins}min).`,
          remainingSeconds: cooldown.remainingSeconds,
          retryAfter: cooldown.retryAfter || cycleInfo.nextReset,
        },
      };
    }

    const currentStreak = lastDailyTx
      ? this.nextStreak(lastDailyTx, cycleInfo.currentCycleStart)
      : 1;

    // Bônus percentual por dia de sequência (DAILY_STREAK_BONUS_PERCENT)
    const bonusPercent = DAILY_STREAK_BONUS_PERCENT[currentStreak] ?? 0;

    // Calcula recompensa diária com variância, bônus de streak e bônus da wishlist
    const variance = (Math.random() * 2 - 1) * config.DAILY_KAKERA_VARIANCE;
    const baseAmount = Math.max(DAILY_MIN_BASE_AMOUNT, Math.round(config.DAILY_KAKERA_AMOUNT + variance));
    const streakBonusAmount = Math.round(baseAmount * (bonusPercent / 100));

    // Bônus proporcional da Wishlist: cada item na wishlist adiciona 1/1000 (+0.1%), dobrando o valor ao atingir 1000 itens (2.0x)
    const wishlistCount = await this.prisma.wishlistEntry.count({ where: { userId } });
    const wishlistMultiplier = Math.min(WISHLIST_DAILY_MULTIPLIER_CAP, 1 + wishlistCount / WISHLIST_DAILY_BONUS_DIVISOR);
    const wishlistBonusAmount = Math.round(baseAmount * (wishlistCount / WISHLIST_DAILY_BONUS_DIVISOR));

    // Bônus da hospedagem: % da última taxa paga desde o ciclo anterior. Taxa de inativo (inflada) não conta.
    const hostingBonusPercent = DAILY_HOSTING_BONUS_PERCENT[currentStreak] ?? 0;
    let hostingFeePaid = 0;
    if (hostingBonusPercent > 0) {
      const lastHostingTx = await this.prisma.kakeraTransaction.findFirst({
        where: { userId, reason: 'HOSTING_FEE', createdAt: { gte: cycleInfo.previousCycleStart } },
        orderBy: { createdAt: 'desc' },
        select: { amount: true, metadata: true },
      });
      const isInactiveFee = Boolean((lastHostingTx?.metadata as any)?.isInactive);
      if (lastHostingTx && !isInactiveFee) {
        hostingFeePaid = Math.max(0, -lastHostingTx.amount);
      }
    }
    const hostingBonusAmount = Math.round(hostingFeePaid * (hostingBonusPercent / 100));

    const amount = baseAmount + streakBonusAmount + wishlistBonusAmount + hostingBonusAmount;
    setAttrs({
      'waifu.daily.streak': currentStreak,
      'waifu.daily.amount': amount,
      'waifu.daily.hosting_bonus': hostingBonusAmount,
      'waifu.daily.hosting_bonus_percent': hostingBonusPercent,
    });

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const updatedUser = await tx.user.update({
          where: { id: userId },
          data: {
            kakera: { increment: amount },
          },
        });

        await tx.kakeraTransaction.create({
          data: {
            userId,
            amount,
            reason: 'DAILY_REWARD',
            metadata: {
              streak: currentStreak,
              baseAmount,
              streakBonusAmount,
              bonusPercent,
              wishlistCount,
              wishlistMultiplier,
              wishlistBonusAmount,
              hostingFeePaid,
              hostingBonusPercent,
              hostingBonusAmount,
            },
          },
        });

        return updatedUser;
      });

      const nextDailyAt = cycleInfo.nextReset;

      let msg = currentStreak > 1
        ? `Você recebeu ${amount} ${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}! 🔥 Sequência Diária: Dia ${currentStreak}/${DAILY_STREAK_MAX_DAYS} (+${bonusPercent}% bônus)!`
        : `Você recebeu ${amount} ${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}! Volte amanhã após as 04:00 para manter sua sequência!`;

      if (wishlistBonusAmount > 0) {
        msg += ` 🌟 (+${wishlistBonusAmount} de Bônus Wishlist: ${wishlistCount}/${WISHLIST_DAILY_BONUS_DIVISOR})`;
      }

      return {
        success: true,
        data: {
          amount,
          baseAmount,
          streak: {
            current: currentStreak,
            bonusPercent,
            bonusAmount: streakBonusAmount,
            maxStreak: DAILY_STREAK_MAX_DAYS,
          },
          wishlist: {
            count: wishlistCount,
            bonusAmount: wishlistBonusAmount,
            multiplier: wishlistMultiplier,
          },
          currency: config.CURRENCY_NAME,
          currencyEmoji: config.CURRENCY_EMOJI,
          newBalance: result.kakera,
          nextDailyAt,
          message: msg,
        },
      };
    } catch (err) {
      // Em caso de falha na persistência, estorna o lock de cooldown diário
      await this.cooldownService.resetCooldown(userId, 'daily');
      throw err;
    }
  }

  async getBalance(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        kakera: true,
      },
    });

    if (!user) return null;

    return {
      userId: user.id,
      name: user.name,
      balance: user.kakera,
      currency: config.CURRENCY_NAME,
      currencyEmoji: config.CURRENCY_EMOJI,
    };
  }

  async getHistory(userId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;

    const [total, transactions] = await Promise.all([
      this.prisma.kakeraTransaction.count({ where: { userId } }),
      this.prisma.kakeraTransaction.findMany({
        where: { userId },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      data: transactions,
    };
  }

  async adminModifyKakera(params: {
    userId: string;
    amount: number;
    reason: KakeraReason;
    metadata?: any;
  }) {
    const { userId, amount, reason, metadata } = params;

    let user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      if (amount > 0) {
        user = await this.prisma.user.create({
          data: {
            id: userId,
            name: metadata?.name || metadata?.donorName || userId,
            platform: 'WHATSAPP',
            kakera: 0,
          },
        });
      } else {
        throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
      }
    }

    if (amount < 0) {
      // Débito atômico garantindo que kakera >= -amount
      const result = await this.prisma.$transaction(async (tx) => {
        const updateResult = await tx.user.updateMany({
          where: {
            id: userId,
            kakera: { gte: -amount },
          },
          data: {
            kakera: { increment: amount },
          },
        });

        if (updateResult.count === 0) {
          throw new DomainError('INSUFFICIENT_KAKERA', 'Saldo de Kakera insuficiente para realizar o débito.');
        }

        await tx.kakeraTransaction.create({
          data: {
            userId,
            amount,
            reason,
            metadata,
          },
        });

        const updated = await tx.user.findUnique({
          where: { id: userId },
          select: { id: true, kakera: true },
        });

        return updated!;
      });

      return {
        userId: result.id,
        newBalance: result.kakera,
        amountModified: amount,
      };
    }

    // Crédito normal
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: {
          kakera: { increment: amount },
        },
      });

      await tx.kakeraTransaction.create({
        data: {
          userId,
          amount,
          reason,
          metadata,
        },
      });

      return updated;
    });

    return {
      userId: result.id,
      newBalance: result.kakera,
      amountModified: amount,
    };
  }
}
