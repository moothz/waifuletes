import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { config } from '../config.js';
import { CharacterService } from '../services/CharacterService.js';
import { MudaeRankSyncService } from '../services/MudaeRankSyncService.js';
import { nextDailyResetAt, SchedulerHandle } from './hostingFeeScheduler.js';

interface LoggerLike {
  info: (obj: any, msg?: string) => void;
  warn: (obj: any, msg?: string) => void;
  error: (obj: any, msg?: string) => void;
}

const DAILY_RECALC_DONE_PREFIX = 'waifu:rank_recalc:done:';
const MUDAE_LAST_SCHEDULED_KEY = 'mudae:rank_sync:last_scheduled_at';

function dayKeyUtc(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Agenda duas rotinas automáticas dentro da própria API:
 * 1. Recálculo diário do rank interno (`waifuRank`, `popularityScore`, `rarity_rank`) às 04:15 BRT (07:15 UTC).
 * 2. Sincronização periódica com o Mudae (a cada `MUDAE_SYNC_INTERVAL_DAYS` dias, às 04:30 BRT / 07:30 UTC),
 *    atualizando ranks, promovendo raridades dentro das faixas oficiais e recalculando o rank interno.
 */
export function startRankSyncScheduler(deps: {
  prisma: PrismaClient;
  redis: Redis;
  mudaeRankSyncService: MudaeRankSyncService;
  logger?: LoggerLike;
}): SchedulerHandle {
  const characterService = new CharacterService(deps.prisma, deps.redis);

  let dailyTimer: NodeJS.Timeout | null = null;
  let mudaeTimer: NodeJS.Timeout | null = null;
  let stopped = false;

  const baseHourUtc = config.DAILY_RESET_HOUR_UTC ?? 7;
  const baseMinuteUtc = config.DAILY_RESET_MINUTE_UTC ?? 0;

  const addMinutes = (hour: number, minute: number, delta: number) => {
    const total = (hour * 60 + minute + delta + 1440) % 1440;
    return { hour: Math.floor(total / 60), minute: total % 60 };
  };

  const dailySlot = addMinutes(baseHourUtc, baseMinuteUtc, 15); // 04:15 BRT
  const mudaeSlot = addMinutes(baseHourUtc, baseMinuteUtc, 30); // 04:30 BRT

  const scheduleDailyRecalc = () => {
    if (stopped) return;
    const now = new Date();
    const nextRun = nextDailyResetAt(now, dailySlot.hour, dailySlot.minute);
    const delayMs = Math.max(1000, nextRun.getTime() - now.getTime());

    deps.logger?.info(
      { nextRunAt: nextRun.toISOString(), delayMs },
      'Agendamento diário de recálculo do rank interno (waifuRank/rarityRank) armado'
    );

    dailyTimer = setTimeout(async () => {
      if (stopped) return;
      try {
        const key = `${DAILY_RECALC_DONE_PREFIX}${dayKeyUtc()}`;
        const claimed = await deps.redis.set(key, '1', 'EX', 60 * 60 * 26, 'NX').catch(() => 'OK');
        if (claimed === 'OK') {
          const updated = await characterService.recalculateAllWaifuRanks();
          deps.logger?.info({ updated }, 'Recálculo diário do rank interno concluído');
        }
      } catch (err: any) {
        deps.logger?.error({ err: err?.message || err }, 'Falha no recálculo diário do rank interno');
      } finally {
        scheduleDailyRecalc();
      }
    }, delayMs);

    dailyTimer.unref();
  };

  const scheduleMudaeSync = () => {
    if (stopped || !config.MUDAE_SYNC_ENABLED) return;
    const now = new Date();
    const nextRun = nextDailyResetAt(now, mudaeSlot.hour, mudaeSlot.minute);
    const delayMs = Math.max(1000, nextRun.getTime() - now.getTime());

    deps.logger?.info(
      {
        nextCheckAt: nextRun.toISOString(),
        intervalDays: config.MUDAE_SYNC_INTERVAL_DAYS,
        updateRarity: config.MUDAE_SYNC_UPDATE_RARITY,
      },
      'Verificação periódica do sincronizador de ranks Mudae armada'
    );

    mudaeTimer = setTimeout(async () => {
      if (stopped) return;
      try {
        const intervalMs = Math.max(1, config.MUDAE_SYNC_INTERVAL_DAYS) * 24 * 60 * 60 * 1000;
        const lastRaw = await deps.redis.get(MUDAE_LAST_SCHEDULED_KEY).catch(() => null);
        const lastTs = lastRaw ? Number(lastRaw) : 0;
        const elapsed = Date.now() - lastTs;

        if (!lastTs || elapsed >= intervalMs) {
          deps.logger?.info(
            { intervalDays: config.MUDAE_SYNC_INTERVAL_DAYS },
            'Iniciando sincronização periódica agendada de ranks do Mudae'
          );
          const summary = await deps.mudaeRankSyncService.runSync({
            mode: 'full',
            dryRun: false,
            onlyMissing: false,
            updateRarity: config.MUDAE_SYNC_UPDATE_RARITY,
            allowDowngrade: false,
            maxPages: config.MUDAE_SYNC_MAX_PAGES,
            includeTargetedLookup: true,
            maxTargetedLookups: config.MUDAE_SYNC_MAX_TARGETED,
          });
          if (summary.pagesProcessed > 0 || summary.targetedFound > 0) {
            await deps.redis
              .set(MUDAE_LAST_SCHEDULED_KEY, String(Date.now()), 'EX', 60 * 60 * 24 * 90)
              .catch(() => {});
          }
          deps.logger?.info({ summary }, 'Sincronização periódica de ranks do Mudae concluída');
        }
      } catch (err: any) {
        if (err?.code === 'MUDAE_SYNC_ALREADY_RUNNING') {
          deps.logger?.info({ code: err.code }, 'Sincronização do Mudae já em execução; pulando disparo agendado');
        } else {
          deps.logger?.error({ err: err?.message || err }, 'Falha na sincronização periódica de ranks do Mudae');
        }
      } finally {
        scheduleMudaeSync();
      }
    }, delayMs);

    mudaeTimer.unref();
  };

  scheduleDailyRecalc();
  scheduleMudaeSync();

  return {
    stop: () => {
      stopped = true;
      if (dailyTimer) {
        clearTimeout(dailyTimer);
        dailyTimer = null;
      }
      if (mudaeTimer) {
        clearTimeout(mudaeTimer);
        mudaeTimer = null;
      }
    },
  };
}
