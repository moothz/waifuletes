import type { PrismaClient } from '@prisma/client';
import type { Redis } from 'ioredis';
import { HaremMessageService } from '../services/HaremMessageService.js';
import { nextDailyResetAt } from './hostingFeeScheduler.js';

export interface SchedulerHandle {
  stop: () => void;
}

interface LoggerLike {
  info: (obj: any, msg?: string) => void;
  warn: (obj: any, msg?: string) => void;
  error: (obj: any, msg?: string) => void;
}

export function startHaremMessagesScheduler(deps: {
  prisma: PrismaClient;
  redis: Redis;
  logger?: LoggerLike;
}): SchedulerHandle {
  const service = new HaremMessageService(deps.prisma, deps.redis as any);

  const runDaily = async () => {
    try {
      const users = await service.generateDaily(new Date());
      deps.logger?.info({ users }, 'Mensagens do harém geradas para o ciclo atual');
    } catch (err: any) {
      deps.logger?.error({ err: err?.message || err }, 'Falha ao gerar mensagens do harém');
    }
  };

  const runRetry = async () => {
    try {
      const retried = await service.retryPending(new Date());
      if (retried > 0) deps.logger?.info({ retried }, 'Mensagens do harém em retry processadas');
    } catch (err: any) {
      deps.logger?.error({ err: err?.message || err }, 'Falha no retry de mensagens do harém');
    }
  };

  // Catch-up: se o servidor subiu depois do reset e o ciclo ainda não rodou,
  // o lock por usuário (Redis) + upsert idempotente tornam a repetição segura.
  setImmediate(() => {
    runDaily().catch(() => undefined);
  });

  const retryTimer = setInterval(() => {
    runRetry().catch(() => undefined);
  }, 15 * 60 * 1000);
  retryTimer.unref();

  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const scheduleNext = () => {
    if (stopped) return;
    const now = new Date();
    const nextRun = nextDailyResetAt(now);
    const delayMs = Math.max(1000, nextRun.getTime() - now.getTime());
    deps.logger?.info(
      { nextRunAt: nextRun.toISOString(), delayMs },
      'Agendamento de mensagens do harém armado para o próximo reset (04:00 BRT)'
    );
    timer = setTimeout(async () => {
      if (stopped) return;
      await runDaily();
      scheduleNext();
    }, delayMs);
    timer.unref();
  };
  scheduleNext();

  return {
    stop: () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      clearInterval(retryTimer);
    },
  };
}
