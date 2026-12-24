import { PrismaClient, Prisma, Rarity } from '@prisma/client';
import { Redis } from 'ioredis';
import { config, activeHostingRates, inactiveHostingRates } from '../config.js';
import { calculateDivorceRefund } from '../utils/rarityCalculator.js';
import { NotificationService } from './NotificationService.js';
import { DivorceService } from './DivorceService.js';
import { withBusinessSpan, setAttrs } from '../telemetry.js';

/** Erro esperado (execução duplicada): `code`/`statusCode` só classificam o span como rejected. */
function runRejected(message: string, code: string): Error {
  return Object.assign(new Error(message), { code, statusCode: 409 });
}

export interface DailyFeeSummary {
  date: string;
  totalUsersEvaluated: number;
  activeUsersCharged: number;
  inactiveUsersCharged: number;
  totalZinthosCollected: number;
  totalWaifusConfiscated: number;
  alreadyChargedToday: number;
  failedUsers: number;
  /** Jogadores cujas haréns pagaram a Taxa de Sobrelotação (> limiar). */
  usersWithOverload: number;
  dryRun: boolean;
}

/** Categorias da hospedagem: as raridades e o Soulmate (cobrado à parte, pela taxa do Lendário x fator). */
export type HostingCategory = Rarity | 'SOULMATE';
type CountByRarity = Record<HostingCategory, number>;

/** Taxas por categoria: as da raridade mais a do Soulmate (Lendário x HOSTING_SOULMATE_MULTIPLIER). */
export function withSoulmateHostingRate(rates: Record<Rarity, number>): Record<HostingCategory, number> {
  return { ...rates, SOULMATE: Math.round(rates.LEGENDARY * config.HOSTING_SOULMATE_MULTIPLIER) };
}

/** Categoria de cobrança de um personagem do harém. */
export function hostingCategoryOf(rarity: Rarity, isSoulmate: boolean): HostingCategory {
  return isSoulmate ? 'SOULMATE' : rarity;
}

/** Taxa de Sobrelotação: acréscimo percentual sobre o total da taxa por personagem além do limite. */
export interface OverloadInfo {
  /** Quantos personagens cobrados passam do limite (0 quando não há sobrecarga). */
  excess: number;
  /** Percentual total de aumento sobre a taxa base (excesso x percentual por waifu). */
  increasePercent: number;
  /** Zinthos extras cobrados (base x increasePercent), 0 quando não há sobrecarga. */
  fee: number;
}

/**
 * Calcula a Taxa de Sobrelotação sobre um total de taxa base.
 * Acima do limite (HOSTING_OVERLOAD_THRESHOLD), cada personagem cobrado excedente
 * soma HOSTING_OVERLOAD_PERCENT_PER_WAIFU% ao total já calculado, independente de raridade.
 */
export function computeOverload(
  chargeableCount: number,
  baseTotal: number,
  threshold: number = config.HOSTING_OVERLOAD_THRESHOLD,
  percentPerWaifu: number = config.HOSTING_OVERLOAD_PERCENT_PER_WAIFU
): OverloadInfo {
  const excess = Math.max(0, chargeableCount - threshold);
  if (excess <= 0) return { excess: 0, increasePercent: 0, fee: 0 };
  const increasePercent = (excess * percentPerWaifu);
  return { excess, increasePercent, fee: Math.round((baseTotal * increasePercent) / 100) };
}

/**
 * Conta e custeia o harém por categoria (Soulmate fora da raridade).
 * `totalCost` inclui a Taxa de Sobrelotação quando o harém passa do limite; `baseCost` é só o
 * somatório por raridade e `overload` detalha o acréscimo (excesso, % de aumento e valor em Zinthos).
 */
export function computeHostingCosts(
  entries: Array<{ rarity: Rarity; isSoulmate: boolean }>,
  rates: Record<Rarity, number>
) {
  const fullRates = withSoulmateHostingRate(rates);
  const counts: Record<HostingCategory, number> = { COMMON: 0, UNCOMMON: 0, RARE: 0, EPIC: 0, LEGENDARY: 0, SOULMATE: 0 };
  for (const e of entries) counts[hostingCategoryOf(e.rarity, e.isSoulmate)]++;
  const costs = Object.fromEntries(
    (Object.keys(counts) as HostingCategory[]).map((k) => [k, counts[k] * fullRates[k]])
  ) as Record<HostingCategory, number>;
  const baseCost = Object.values(costs).reduce((a, b) => a + b, 0);
  const chargeableCount = entries.length;
  const overload = computeOverload(chargeableCount, baseCost);
  return { counts, costs, rates: fullRates, baseCost, overload, totalCost: baseCost + overload.fee };
}

interface UserFeeResult {
  charged: boolean;
  alreadyCharged: boolean;
  isInactive: boolean;
  totalFee: number;
  debited: number;
  finalBalance: number;
  counts: CountByRarity;
  costs: Record<string, number>;
  waifusCount: number;
  confiscated: Array<{ id: string; name: string; rarity: string; recoveredValue: number }>;
  multiplier?: number;
  extraDays?: number;
  baseCost?: number;
  overload?: OverloadInfo;
}

const RARITY_PRIORITY: Record<Rarity, number> = {
  COMMON: 1,
  UNCOMMON: 2,
  RARE: 3,
  EPIC: 4,
  LEGENDARY: 5,
};

const RARITY_LABEL: Record<HostingCategory, string> = {
  COMMON: 'Comum',
  UNCOMMON: 'Incomum',
  RARE: 'Raro',
  EPIC: 'Épico',
  LEGENDARY: 'Lendário',
  SOULMATE: 'Soulmate',
};

const RUN_LOCK_TTL_SECONDS = 60 * 60; // trava de execução em andamento
const DONE_LOCK_TTL_SECONDS = 23 * 3600; // marca de "já executado hoje"
const TX_TIMEOUT_MS = 30_000;

/**
 * Calcula o multiplicador EXPONENCIAL da taxa de inatividade com base no tempo offline além da carência.
 * A cada 24h extras após a carência (72h), o multiplicador é multiplicado por (1 + dailySurchargePercent/100)
 * — ex.: 25% ao dia => 1,25^diasExtras (padrão 25). Possui teto configurável por maxMultiplier (padrão 30.0).
 */
export function calculateInactiveMultiplier(
  offlineMs: number,
  graceMs: number,
  dailySurchargePercent: number = config.HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT ?? 25,
  maxMultiplier: number = config.HOSTING_INACTIVE_MAX_MULTIPLIER ?? 30
): number {
  if (offlineMs <= graceMs) return 1.0;
  const extraMs = offlineMs - graceMs;
  const extraDays = Math.floor(extraMs / (24 * 3600 * 1000));
  const multiplier = Math.pow(1 + Math.max(0, dailySurchargePercent) / 100, extraDays);
  return Math.min(maxMultiplier, multiplier);
}

export class HostingFeeService {
  constructor(
    private prisma: PrismaClient,
    private redis?: Redis,
    private notificationService?: NotificationService,
    private divorceService?: DivorceService
  ) {}

  /**
   * Executa a cobrança diária de taxa de hospedagem para todos os jogadores com harém.
   *
   * Garantias:
   * - Uma execução por vez (SET NX) e uma por dia, a menos que `force` seja usado.
   * - Idempotente por jogador e por dia: a cobrança registra `feeDate` nas transações de kakera e é
   *   pulada se já existir — mesmo com `force` ou após uma execução interrompida no meio.
   * - Saldo e harém são relidos dentro da transação com a linha do usuário travada (FOR UPDATE), e o
   *   débito é relativo (decrement), nunca uma gravação de saldo absoluto calculado fora da transação.
   * - Falha de um jogador não interrompe os demais.
   * - Personagens Míticos não pagam taxa nem são confiscados (assim como não podem ser divorciados).
   */
  async runDailyFee(
    options: { dryRun?: boolean; force?: boolean; targetDate?: Date; skipNotifications?: boolean } = {}
  ): Promise<DailyFeeSummary> {
    return withBusinessSpan(
      'hosting_fee run',
      {
        'waifu.hosting.dry_run': Boolean(options.dryRun),
        'waifu.hosting.force': Boolean(options.force),
        'waifu.hosting.retroactive': Boolean(options.targetDate),
      },
      async () => {
        const summary = await this.runDailyFeeImpl(options);
        setAttrs({
          'waifu.hosting.users_evaluated': summary.totalUsersEvaluated,
          'waifu.hosting.users_charged': summary.activeUsersCharged + summary.inactiveUsersCharged,
          'waifu.hosting.users_with_overload': summary.usersWithOverload,
          'waifu.hosting.already_charged': summary.alreadyChargedToday,
          'waifu.hosting.failed_users': summary.failedUsers,
          'waifu.hosting.waifus_confiscated': summary.totalWaifusConfiscated,
        });
        return summary;
      }
    );
  }

  private async runDailyFeeImpl(
    options: { dryRun?: boolean; force?: boolean; targetDate?: Date; skipNotifications?: boolean } = {}
  ): Promise<DailyFeeSummary> {
    const { dryRun = false, force = false, targetDate, skipNotifications = false } = options;
    const isRetroactive = Boolean(targetDate);
    const now = targetDate ?? new Date();
    const dateStr = now.toISOString().slice(0, 10);
    const lockKey = `hosting:fee:lock:${dateStr}`;

    let holdsRunLock = false;
    if (this.redis && !dryRun) {
      const acquired = await this.redis.set(lockKey, 'running', 'EX', RUN_LOCK_TTL_SECONDS, 'NX');
      if (!acquired) {
        const state = await this.redis.get(lockKey);
        if (state === 'running') {
          throw runRejected(`A taxa diária de hospedagem para ${dateStr} já está em execução.`, 'ALREADY_RUNNING');
        }
        if (!force) {
          throw runRejected(`A taxa diária de hospedagem para a data ${dateStr} já foi executada.`, 'ALREADY_RAN');
        }
        // force: reexecução permitida; a idempotência por jogador evita cobrança em dobro
        await this.redis.set(lockKey, 'running', 'EX', RUN_LOCK_TTL_SECONDS);
      }
      holdsRunLock = true;
    }

    const summary: DailyFeeSummary = {
      date: dateStr,
      totalUsersEvaluated: 0,
      activeUsersCharged: 0,
      inactiveUsersCharged: 0,
      totalZinthosCollected: 0,
      totalWaifusConfiscated: 0,
      alreadyChargedToday: 0,
      failedUsers: 0,
      usersWithOverload: 0,
      dryRun,
    };

    let completed = false;
    try {
      const graceMs = config.HOSTING_GRACE_HOURS * 3600 * 1000;
      const confiscoRatio = Math.max(0, Number(config.HOSTING_CONFISCO_PERMILLE ?? 3000)) / 10000;
      const inflationMultiplier = this.divorceService
        ? await this.divorceService.getInflationMultiplier().catch(() => 1.0)
        : 1.0;

      // Apenas a lista de candidatos; saldo e harém são relidos dentro da transação de cada jogador.
      const candidates = await this.prisma.user.findMany({
        where: { harem: { some: { character: { isMythic: false } } } },
        select: { id: true, kakera: true, lastActiveAt: true, updatedAt: true },
      });
      summary.totalUsersEvaluated = candidates.length;

      for (const candidate of candidates) {
        try {
          const result = await this.chargeUser(candidate.id, {
            now,
            dateStr,
            graceMs,
            confiscoRatio,
            inflationMultiplier,
            dryRun,
            isRetroactive,
          });

          if (result.alreadyCharged) {
            summary.alreadyChargedToday++;
            continue;
          }
          if (!result.charged) continue;

          if (result.isInactive) summary.inactiveUsersCharged++;
          else summary.activeUsersCharged++;
          if (result.overload && result.overload.fee > 0) summary.usersWithOverload++;
          summary.totalZinthosCollected += result.debited;
          summary.totalWaifusConfiscated += result.confiscated.length;

          if (!dryRun && !skipNotifications) {
            await this.notifyUser(candidate.id, result).catch((err: any) => {
              console.error(`[HostingFee] Falha ao notificar ${candidate.id}:`, err?.message);
            });
          }
        } catch (err: any) {
          summary.failedUsers++;
          console.error(`[HostingFee] Falha ao cobrar ${candidate.id} (${dateStr}):`, err?.message || err);
        }
      }

      completed = true;
      return summary;
    } finally {
      if (this.redis && holdsRunLock) {
        if (completed) {
          await this.redis.set(lockKey, 'done', 'EX', DONE_LOCK_TTL_SECONDS).catch(() => {});
        } else {
          // Execução interrompida: libera para reexecutar (a idempotência por jogador protege quem já pagou)
          await this.redis.del(lockKey).catch(() => {});
        }
      }
    }
  }

  private async chargeUser(
    userId: string,
    ctx: {
      now: Date;
      dateStr: string;
      graceMs: number;
      confiscoRatio: number;
      inflationMultiplier: number;
      dryRun: boolean;
      isRetroactive?: boolean;
    }
  ): Promise<UserFeeResult> {
    const run = async (tx: Prisma.TransactionClient): Promise<UserFeeResult> => {
      // Trava a linha do usuário: serializa com outras operações de saldo durante a cobrança
      const locked = await tx.$queryRaw<
        Array<{ kakera: number; last_active_at: Date | null; updatedAt: Date; createdAt: Date }>
      >`
        SELECT kakera, last_active_at, "updatedAt", "createdAt" FROM users WHERE id = ${userId} FOR UPDATE
      `;
      const userRow = locked[0];
      const empty: UserFeeResult = {
        charged: false,
        alreadyCharged: false,
        isInactive: false,
        totalFee: 0,
        debited: 0,
        finalBalance: 0,
        counts: { COMMON: 0, UNCOMMON: 0, RARE: 0, EPIC: 0, LEGENDARY: 0, SOULMATE: 0 },
        costs: {},
        waifusCount: 0,
        confiscated: [],
      };
      if (!userRow) return empty;
      if (ctx.isRetroactive && new Date(userRow.createdAt) > ctx.now) return empty;

      if (!ctx.dryRun) {
        const already = await tx.kakeraTransaction.findFirst({
          where: {
            userId,
            reason: { in: ['HOSTING_FEE', 'HOSTING_FEE_WAIFU'] },
            metadata: { path: ['feeDate'], equals: ctx.dateStr },
          },
          select: { id: true },
        });
        if (already) return { ...empty, alreadyCharged: true };
      }

      const harem = await tx.haremEntry.findMany({
        where: {
          userId,
          character: { isMythic: false },
          ...(ctx.isRetroactive ? { claimedAt: { lte: ctx.now } } : {}),
        },
        select: {
          id: true,
          characterId: true,
          keys: true,
          claimedAt: true,
          character: { select: { id: true, name: true, baseRarity: true } },
        },
      });
      if (harem.length === 0) return empty;

      // Soulmate (10 chaves ou registro) paga a taxa própria, fora da raridade
      const soulmates = await tx.soulmate.findMany({
        where: { userId, characterId: { in: harem.map((h) => h.characterId) } },
        select: { characterId: true },
      });
      const soulmateIds = new Set(soulmates.map((s) => s.characterId));
      const soulmateKeys = config.SOULMATE_KEYS_REQUIRED ?? 10;
      const isSoulmateEntry = (entry: { keys: number; characterId: string }) =>
        entry.keys >= soulmateKeys || soulmateIds.has(entry.characterId);

      const lastActive = userRow.last_active_at ?? userRow.updatedAt;
      // Se o jogador nunca teve lastActiveAt explícito, congela o updatedAt anterior antes que o débito o sobrescreva.
      const preserveLastActive = userRow.last_active_at === null ? { lastActiveAt: userRow.updatedAt } : {};
      const txTimestamp = ctx.isRetroactive ? { createdAt: ctx.now } : {};
      const offlineMs = Math.max(0, ctx.now.getTime() - new Date(lastActive).getTime());
      const isInactive = offlineMs > ctx.graceMs;
      let multiplier = 1.0;
      let extraDays = 0;
      let rates = activeHostingRates;

      if (isInactive) {
        extraDays = Math.floor((offlineMs - ctx.graceMs) / (24 * 3600 * 1000));
        multiplier = calculateInactiveMultiplier(
          offlineMs,
          ctx.graceMs,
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

      const computed = computeHostingCosts(
        harem.map((entry) => ({ rarity: entry.character.baseRarity, isSoulmate: isSoulmateEntry(entry) })),
        rates
      );
      const counts: CountByRarity = computed.counts;
      const costs = {
        costCommon: computed.costs.COMMON,
        costUncommon: computed.costs.UNCOMMON,
        costRare: computed.costs.RARE,
        costEpic: computed.costs.EPIC,
        costLegendary: computed.costs.LEGENDARY,
        costSoulmate: computed.costs.SOULMATE,
      };
      const totalFee = computed.totalCost;
      if (totalFee <= 0) return { ...empty, counts, costs, waifusCount: harem.length, baseCost: computed.baseCost, overload: computed.overload };

      const balance = Math.max(0, Number(userRow.kakera) || 0);
      const base: UserFeeResult = {
        ...empty,
        charged: true,
        isInactive,
        totalFee,
        counts,
        costs,
        waifusCount: harem.length,
        multiplier,
        extraDays,
        baseCost: computed.baseCost,
        overload: computed.overload,
      };

      if (ctx.dryRun) {
        return { ...base, debited: Math.min(balance, totalFee), finalBalance: Math.max(0, balance - totalFee) };
      }

      const feeMeta = {
        feeDate: ctx.dateStr,
        isInactive,
        multiplier,
        extraDays,
        ratesUsed: computed.rates,
        counts,
        costs,
        totalFee,
        baseCost: computed.baseCost,
        overload: computed.overload,
        waifusCount: harem.length,
      };

      if (balance >= totalFee) {
        const debited = await tx.user.updateMany({
          where: { id: userId, kakera: { gte: totalFee } },
          data: { kakera: { decrement: totalFee }, ...preserveLastActive },
        });
        if (debited.count !== 1) throw new Error('Saldo alterado durante a cobrança');
        await tx.kakeraTransaction.create({
          data: { userId, amount: -totalFee, reason: 'HOSTING_FEE', metadata: feeMeta as any, ...txTimestamp },
        });
        return { ...base, debited: totalFee, finalBalance: balance - totalFee };
      }

      // Saldo insuficiente: debita o que há e quita o restante confiscando waifus (da menos valiosa)
      if (balance > 0) {
        const debited = await tx.user.updateMany({
          where: { id: userId, kakera: { gte: balance } },
          data: { kakera: { decrement: balance }, ...preserveLastActive },
        });
        if (debited.count !== 1) throw new Error('Saldo alterado durante a cobrança');
        await tx.kakeraTransaction.create({
          data: {
            userId,
            amount: -balance,
            reason: 'HOSTING_FEE',
            metadata: { ...feeMeta, partialDeduction: true, shortfall: totalFee - balance } as any,
            ...txTimestamp,
          },
        });
      }

      const sorted = [...harem].sort((a, b) => {
        const pA = RARITY_PRIORITY[a.character.baseRarity];
        const pB = RARITY_PRIORITY[b.character.baseRarity];
        if (pA !== pB) return pA - pB;
        return new Date(a.claimedAt).getTime() - new Date(b.claimedAt).getTime();
      });

      let remainingDebt = totalFee - balance;
      const confiscated: UserFeeResult['confiscated'] = [];

      for (const entry of sorted) {
        if (remainingDebt <= 0) break;

        const isSoulmate = entry.keys >= soulmateKeys || soulmateIds.has(entry.characterId);
        // Valor integral do divórcio (com soulmate e inflação, como no DivorceService), sem soft limit diário
        const refund = calculateDivorceRefund(entry.character.baseRarity, entry.keys, {
          isSoulmate,
          inflationMultiplier: ctx.inflationMultiplier,
          dailyDivorceRate: 1.0,
          payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
        });
        const recoveredValue = Math.max(1, Math.floor(refund.fullNetKakera * ctx.confiscoRatio));

        // Remove somente se a entrada ainda pertence a este jogador (não apaga waifu já trocada/vendida)
        const removed = await tx.haremEntry.deleteMany({ where: { id: entry.id, userId } });
        if (removed.count !== 1) continue;

        await tx.soulmate.deleteMany({ where: { userId, characterId: entry.characterId } });
        await tx.$executeRaw`
          UPDATE characters
          SET "claimCount" = GREATEST(0, "claimCount" - 1)
          WHERE id = ${entry.characterId}
        `;
        if (this.divorceService) {
          await this.divorceService.cancelCharacterListings(
            tx,
            userId,
            entry.characterId,
            'O personagem anunciado foi confiscado pela taxa de hospedagem.'
          );
        }

        const debtBefore = remainingDebt;
        remainingDebt -= recoveredValue;
        confiscated.push({
          id: entry.character.id,
          name: entry.character.name,
          rarity: entry.character.baseRarity,
          recoveredValue,
        });

        await tx.kakeraTransaction.create({
          data: {
            userId,
            amount: recoveredValue,
            reason: 'HOSTING_FEE_WAIFU',
            ...txTimestamp,
            metadata: {
              feeDate: ctx.dateStr,
              characterId: entry.character.id,
              characterName: entry.character.name,
              rarity: entry.character.baseRarity,
              isSoulmate,
              fullNetKakera: refund.fullNetKakera,
              confiscoRatio: ctx.confiscoRatio,
              recoveredValue,
              debtBefore,
              debtAfter: remainingDebt,
            },
          },
        });
      }

      // Se o confisco rendeu mais do que a dívida, a sobra volta ao saldo (relativo ao saldo travado)
      let finalBalance = 0;
      if (remainingDebt < 0) {
        const surplus = Math.abs(remainingDebt);
        await tx.user.update({ where: { id: userId }, data: { kakera: { increment: surplus }, ...preserveLastActive } });
        finalBalance = surplus;
      }

      return { ...base, debited: balance, finalBalance, confiscated };
    };

    if (ctx.dryRun) {
      return this.prisma.$transaction(run, { timeout: TX_TIMEOUT_MS });
    }
    return this.prisma.$transaction(run, { timeout: TX_TIMEOUT_MS, maxWait: 10_000 });
  }

  /**
   * Notificação enviada só depois do commit, com o valor realmente debitado e os confiscos.
   */
  private async notifyUser(userId: string, r: UserFeeResult): Promise<void> {
    if (!this.notificationService) return;

    const breakdownLines = (Object.keys(r.counts) as HostingCategory[])
      .filter((rar) => r.counts[rar] > 0)
      .map((rar) => {
        const costKey = `cost${rar.charAt(0)}${rar.slice(1).toLowerCase()}`;
        return `• ${r.counts[rar]}x ${RARITY_LABEL[rar]} (${r.costs[costKey] ?? 0}z)`;
      })
      .join(' | ');

    const partial = r.debited < r.totalFee;
    const title = r.isInactive
      ? `⚠️ Taxa de Inatividade: -${r.debited} Zinthos`
      : `🏠 Taxa de Hospedagem: -${r.debited} Zinthos`;
    const statusMsg = r.isInactive
      ? (r.extraDays && r.extraDays > 0
          ? `Você está inativo há mais de ${config.HOSTING_GRACE_HOURS}h (+${r.extraDays}d extras: taxa multiplicada por ${Number(r.multiplier ?? 1).toFixed(2).replace('.', ',')}x — acréscimo exponencial de +${config.HOSTING_INACTIVE_DAILY_SURCHARGE_PERCENT ?? 25}% ao dia).`
          : `Você está inativo há mais de ${config.HOSTING_GRACE_HOURS}h.`)
      : `Hospedagem diária do seu harém (${r.waifusCount} waifus).`;

    let message = `${statusMsg} Taxa do dia: ${r.totalFee} Zinthos. Debitado do saldo: ${r.debited} Zinthos.\nDemonstrativo: ${breakdownLines}`;
    if (r.overload && r.overload.fee > 0) {
      message += `\n🏋️ Taxa de Sobrelotação: harém acima de ${config.HOSTING_OVERLOAD_THRESHOLD} waifus (+${r.overload.excess} excedentes: +${r.overload.increasePercent.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% de aumento = +${r.overload.fee} Zinthos).`;
    }
    if (partial && r.confiscated.length > 0) {
      const lost = r.confiscated.map((c) => `${c.name} (${RARITY_LABEL[c.rarity as Rarity] ?? c.rarity}, +${c.recoveredValue}z)`).join(', ');
      message += `\nSaldo insuficiente: ${r.confiscated.length} waifu(s) confiscada(s) para quitar a diferença: ${lost}.`;
    } else if (partial) {
      message += `\nSaldo insuficiente e nenhuma waifu pôde ser confiscada: a diferença foi perdoada hoje.`;
    }
    message += `\nSaldo atual: ${r.finalBalance} Zinthos.`;

    await this.notificationService.createNotification({
      userId,
      type: 'SYSTEM',
      title,
      message,
      // Confisco sempre avisa, mesmo com o tipo mutado
      force: r.confiscated.length > 0,
      metadata: {
        totalFee: r.totalFee,
        baseCost: r.baseCost,
        overload: r.overload,
        debited: r.debited,
        isInactive: r.isInactive,
        breakdown: r.counts,
        costs: r.costs,
        confiscated: r.confiscated,
        newBalance: r.finalBalance,
      },
    });
  }
}
