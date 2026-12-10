import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { config } from '../config.js';
import { CooldownService } from './CooldownService.js';
import { withBusinessSpan, setAttrs } from '../telemetry.js';

export interface WeeklyRollPitySummary {
  cycleStart: string;
  prevCycleStart: string;
  inactivityCutoff: string;
  skipped: boolean;
  skipReason?: string;
  usersIncremented: number;
  usersMarkedEvaluated: number;
  investmentsIncremented: number;
  investmentsMarkedEvaluated: number;
}

/**
 * Avalia o bônus semanal (pity) de rolls na virada do ciclo semanal (segunda-feira 04:00 BRT).
 *
 * Regras:
 * - Jogadores com atividade recente (inatividade < ROLL_PITY_INACTIVITY_DAYS, padrão 5 dias) na hora do reset:
 *   - Se não sortearam nenhum Lendário solteiro na semana anterior: +1 semana em `users.legendary_pity_weeks` (teto ROLL_LEGENDARY_PITY_MAX_WEEKS).
 *   - Para cada `character_investments` criado antes do reset e não sorteado na semana anterior: +1 semana em `pity_weeks` (teto ROLL_COTA_PITY_MAX_WEEKS).
 * - Jogadores com 5+ dias de inatividade na hora do reset não ganham o bônus daquela semana.
 * - Idempotente por ciclo semanal (tanto via coluna `*_updated_cycle` quanto via lock Redis).
 */
export class RollPityService {
  private cooldownService: CooldownService;

  constructor(
    private prisma: PrismaClient,
    private redis?: Redis
  ) {
    this.cooldownService = new CooldownService(redis as Redis);
  }

  private cycleLockKey(cycleStart: Date): string {
    return `pity:weekly:lock:${cycleStart.toISOString().slice(0, 10)}`;
  }

  private cycleDoneKey(cycleStart: Date): string {
    return `pity:weekly:done:${cycleStart.toISOString().slice(0, 10)}`;
  }

  async isCycleProcessed(now: Date = new Date()): Promise<boolean> {
    if (!this.redis) return false;
    const cycle = this.cooldownService.getWeeklyCycleInfo(now);
    const val = await this.redis.get(this.cycleDoneKey(cycle.currentCycleStart));
    return val === '1';
  }

  async runWeeklyRollPity(now: Date = new Date(), options: { bypassRedisLock?: boolean } = {}): Promise<WeeklyRollPitySummary> {
    return withBusinessSpan('pity weekly.evaluate', {}, async () => {
      const cycle = this.cooldownService.getWeeklyCycleInfo(now);
      const currentCycleStart = cycle.currentCycleStart;
      const prevCycleStart = new Date(currentCycleStart.getTime() - 7 * 24 * 60 * 60 * 1000);
      const inactivityMs = config.ROLL_PITY_INACTIVITY_DAYS * 24 * 60 * 60 * 1000;
      const inactivityCutoff = new Date(currentCycleStart.getTime() - inactivityMs);

      const maxLegWeeks = config.ROLL_LEGENDARY_PITY_MAX_WEEKS;
      const maxCotaWeeks = config.ROLL_COTA_PITY_MAX_WEEKS;

      let lockAcquired = false;
      const lockKey = this.cycleLockKey(currentCycleStart);
      const doneKey = this.cycleDoneKey(currentCycleStart);

      if (this.redis && !options.bypassRedisLock) {
        const alreadyDone = await this.redis.get(doneKey);
        if (alreadyDone === '1') {
          setAttrs({ 'waifu.pity.skipped': true, 'waifu.pity.skip_reason': 'already_done' });
          return {
            cycleStart: currentCycleStart.toISOString(),
            prevCycleStart: prevCycleStart.toISOString(),
            inactivityCutoff: inactivityCutoff.toISOString(),
            skipped: true,
            skipReason: 'already_done',
            usersIncremented: 0,
            usersMarkedEvaluated: 0,
            investmentsIncremented: 0,
            investmentsMarkedEvaluated: 0,
          };
        }

        const res = await this.redis.set(lockKey, '1', 'EX', 300, 'NX');
        if (res !== 'OK') {
          setAttrs({ 'waifu.pity.skipped': true, 'waifu.pity.skip_reason': 'already_running' });
          return {
            cycleStart: currentCycleStart.toISOString(),
            prevCycleStart: prevCycleStart.toISOString(),
            inactivityCutoff: inactivityCutoff.toISOString(),
            skipped: true,
            skipReason: 'already_running',
            usersIncremented: 0,
            usersMarkedEvaluated: 0,
            investmentsIncremented: 0,
            investmentsMarkedEvaluated: 0,
          };
        }
        lockAcquired = true;
      }

      try {
        // 1. Incrementa pity de lendário para usuários ativos na janela (< 5d de inatividade no reset)
        //    que existiam antes do ciclo e não sortearam lendário solteiro na semana anterior.
        const usersIncremented = await this.prisma.$executeRaw`
          UPDATE users
          SET
            legendary_pity_weeks = LEAST(${maxLegWeeks}::int, legendary_pity_weeks + 1),
            legendary_pity_updated_cycle = ${currentCycleStart}
          WHERE
            (legendary_pity_updated_cycle IS NULL OR legendary_pity_updated_cycle < ${currentCycleStart})
            AND "createdAt" < ${currentCycleStart}
            AND COALESCE(last_active_at, "updatedAt") >= ${inactivityCutoff}
            AND (rolled_free_legendary_in_cycle IS NULL OR rolled_free_legendary_in_cycle < ${prevCycleStart})
        `;

        // 2. Marca os demais usuários como avaliados neste ciclo (inativos ou que sortearam lendário solteiro na semana anterior)
        const usersMarkedEvaluated = await this.prisma.$executeRaw`
          UPDATE users
          SET legendary_pity_updated_cycle = ${currentCycleStart}
          WHERE legendary_pity_updated_cycle IS NULL OR legendary_pity_updated_cycle < ${currentCycleStart}
        `;

        // 3. Incrementa pity por personagem com cota (qualquer raridade) para donos de cotas ativos
        //    cujo investimento já existia antes do reset e que não sortearam esse personagem na semana anterior.
        const investmentsIncremented = await this.prisma.$executeRaw`
          UPDATE character_investments ci
          SET
            pity_weeks = LEAST(${maxCotaWeeks}::int, ci.pity_weeks + 1),
            pity_updated_cycle = ${currentCycleStart}
          FROM users u
          WHERE
            u.id = ci."userId"
            AND (ci.pity_updated_cycle IS NULL OR ci.pity_updated_cycle < ${currentCycleStart})
            AND ci."createdAt" < ${currentCycleStart}
            AND COALESCE(u.last_active_at, u."updatedAt") >= ${inactivityCutoff}
            AND (ci.rolled_in_cycle IS NULL OR ci.rolled_in_cycle < ${prevCycleStart})
        `;

        // 4. Marca os demais investimentos como avaliados neste ciclo
        const investmentsMarkedEvaluated = await this.prisma.$executeRaw`
          UPDATE character_investments
          SET pity_updated_cycle = ${currentCycleStart}
          WHERE pity_updated_cycle IS NULL OR pity_updated_cycle < ${currentCycleStart}
        `;

        if (this.redis && !options.bypassRedisLock) {
          // Mantém flag até o fim do ciclo semanal (+1 dia de margem)
          const ttl = Math.max(3600, cycle.secondsUntilReset + 86400);
          await this.redis.set(doneKey, '1', 'EX', ttl);
        }

        setAttrs({
          'waifu.pity.skipped': false,
          'waifu.pity.users_incremented': Number(usersIncremented),
          'waifu.pity.investments_incremented': Number(investmentsIncremented),
        });

        return {
          cycleStart: currentCycleStart.toISOString(),
          prevCycleStart: prevCycleStart.toISOString(),
          inactivityCutoff: inactivityCutoff.toISOString(),
          skipped: false,
          usersIncremented: Number(usersIncremented),
          usersMarkedEvaluated: Number(usersMarkedEvaluated),
          investmentsIncremented: Number(investmentsIncremented),
          investmentsMarkedEvaluated: Number(investmentsMarkedEvaluated),
        };
      } finally {
        if (lockAcquired && this.redis) {
          await this.redis.del(lockKey).catch(() => {});
        }
      }
    });
  }
}
