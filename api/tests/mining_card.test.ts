import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { RollService } from '../src/services/RollService.js';
import { CooldownService } from '../src/services/CooldownService.js';
import { config } from '../src/config.js';

describe('Zinthos de Mineração — backend', () => {
  it('getRollPoolRemaining: chave ausente = pool intacta; valor lido do Redis', async () => {
    const redis: any = { get: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('499000') };
    const svc = new CooldownService(redis);
    await expect(svc.getRollPoolRemaining('u1')).resolves.toMatchObject({
      poolLimit: config.ROLL_DAILY_POOL,
      remaining: config.ROLL_DAILY_POOL,
      collected: 0,
      percentRemaining: 100,
      exhausted: false,
    });
    await expect(svc.getRollPoolRemaining('u1')).resolves.toMatchObject({ remaining: 499000, collected: 1000 });
  });

  it('getAllUserCooldowns expõe mining (intacta, parcial, esgotada) e é fail-soft', async () => {
    const svc: any = new CooldownService({} as any);
    svc.getRollCooldown = vi.fn().mockResolvedValue({ availableRolls: 3, maxRolls: 9 });
    svc.getAllClaimCooldowns = vi.fn().mockResolvedValue({ active: false });
    svc.getDailyCooldown = vi.fn().mockResolvedValue({ active: false });
    svc.getDailyMarryStatus = vi.fn().mockResolvedValue({});

    svc.getRollPoolRemaining = vi.fn().mockResolvedValue({
      poolLimit: config.ROLL_DAILY_POOL, remaining: config.ROLL_DAILY_POOL, collected: 0, percentRemaining: 100, exhausted: false,
    });
    await expect(svc.getAllUserCooldowns('u1')).resolves.toMatchObject({
      roll: { availableRolls: 3 }, mining: { remaining: config.ROLL_DAILY_POOL, exhausted: false },
    });

    svc.getRollPoolRemaining = vi.fn().mockResolvedValue({
      poolLimit: config.ROLL_DAILY_POOL, remaining: 100000, collected: config.ROLL_DAILY_POOL - 100000, percentRemaining: 20, exhausted: false,
    });
    await expect(svc.getAllUserCooldowns('u1')).resolves.toMatchObject({
      mining: { remaining: 100000, percentRemaining: 20, exhausted: false },
    });

    svc.getRollPoolRemaining = vi.fn().mockResolvedValue({
      poolLimit: config.ROLL_DAILY_POOL, remaining: 0, collected: config.ROLL_DAILY_POOL, percentRemaining: 0, exhausted: true,
    });
    await expect(svc.getAllUserCooldowns('u1')).resolves.toMatchObject({ mining: { remaining: 0, exhausted: true } });

    // Falha de Redis na pool não derruba o agregado: cai para pool cheia.
    svc.getRollPoolRemaining = vi.fn().mockRejectedValue(new Error('redis down'));
    await expect(svc.getAllUserCooldowns('u1')).resolves.toMatchObject({
      roll: { availableRolls: 3 }, mining: { remaining: config.ROLL_DAILY_POOL, exhausted: false },
    });
  });

  it('getRollRewardPreview: streak 15 → 5,0x, base média e wishlist', async () => {
    const cycleStartOf = (date: Date) => {
      const today = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 7, 0, 0, 0));
      return date.getTime() < today.getTime() ? new Date(today.getTime() - 86400000) : today;
    };
    const yesterdayCycle = new Date(cycleStartOf(new Date()).getTime() - 86400000);
    const prisma: any = {
      kakeraTransaction: {
        findFirst: vi.fn().mockResolvedValue({ createdAt: yesterdayCycle, metadata: { streak: 14 } }),
      },
      wishlistEntry: { count: vi.fn().mockResolvedValue(500) },
    };
    const cooldown: any = {
      getDailyCycleInfo: vi.fn((date: Date = new Date()) => {
        const start = cycleStartOf(date);
        return { currentCycleStart: start, nextReset: new Date(start.getTime() + 86400000), secondsUntilReset: 3600 };
      }),
      getUserRolls: vi.fn().mockResolvedValue({ availableRolls: 9, maxRolls: 9 }),
    };
    const svc = new RollService(prisma, cooldown, {} as any);
    const preview = await svc.getRollRewardPreview('u1');
    expect(preview.streak).toBe(15);
    expect(preview.streakMultiplier).toBe(5);
    expect(preview.baseAvg).toBe(175);
    expect(preview.wishlistMultiplier).toBe(1.5);
    expect(preview.scrapBonus).toBe(2); // floor(9 * 0.3)
    expect(preview.expectedPerRoll).toBe(Math.round((175 + 2) * 5 * 1.5));
    expect(preview.rarityBonuses).toEqual({ COMMON: 0, UNCOMMON: 0, RARE: 35, EPIC: 100, LEGENDARY: 250 });
  });
});

describe('Zinthos de Mineração — card do Resumo (user.js)', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf-8');
  const fnText = src.slice(src.indexOf('function renderMiningCard'), src.indexOf('function renderHaremSummary'));
  const html = fs.readFileSync(path.resolve(process.cwd(), 'public/user.html'), 'utf-8');

  function render(mining: any) {
    const els: Record<string, any> = {};
    const getEl = (id: string) =>
      (els[id] ??= { textContent: '', innerHTML: '', style: {} as Record<string, string> });
    const ctx = vm.createContext({
      document: { getElementById: getEl },
      console,
    });
    vm.runInContext(`${fnText}\nrenderMiningCard(${JSON.stringify(mining)});`, ctx);
    return els;
  }

  it('user.html tem o card com os ids esperados e cachebuster novo', () => {
    expect(html).toContain('Zinthos de Mineração');
    expect(html).toContain('Limite de ganho de zinthos diários ganhados via rolls');
    expect(html).toContain('id="summary-mining-progress-bar"');
    expect(html).toContain('id="summary-mining-per-roll"');
    expect(html).toContain('/js/user.js?v=20261227-foto-referencia-casamento');
  });

  it('barra mostra o restante e diminui com a coleta', () => {
    const els = render({
      pool: { poolLimit: 500000, remaining: 100000, collected: 400000, percentRemaining: 20, exhausted: false },
      preview: {
        baseMin: 100, baseMax: 250, baseAvg: 175, streak: 15, streakBonusPercent: 200,
        effectiveStreakBonusPercent: 400, streakMultiplier: 5, wishlistCount: 500,
        wishlistMultiplier: 1.5, availableRolls: 9, maxRolls: 9, scrapBonus: 2,
        scrapBonusCap: 150, rarityBonuses: { COMMON: 0, UNCOMMON: 0, RARE: 35, EPIC: 100, LEGENDARY: 250 },
        expectedPerRoll: 1328, estimatedDailyMax: 500000,
      },
    });
    expect(els['summary-mining-progress-bar'].style.width).toBe('20%');
    expect(els['summary-mining-progress-bar'].style.background).toBe('#f59e0b');
    expect(els['summary-mining-remaining-text'].textContent).toContain('100.000');
    expect(els['summary-mining-per-roll'].textContent).toBe('1.328');
    expect(els['summary-mining-breakdown'].innerHTML).toContain('Streak do diário (dia 15)');
    expect(els['summary-mining-breakdown'].innerHTML).toContain('5.0×');
  });

  it('pool esgotada vira badge e barra vermelhas', () => {
    const els = render({
      pool: { poolLimit: 500000, remaining: 0, collected: 500000, percentRemaining: 0, exhausted: true },
      preview: null,
    });
    expect(els['summary-mining-status-badge'].textContent).toBe('Esgotado');
    expect(els['summary-mining-progress-bar'].style.width).toBe('0%');
    expect(els['summary-mining-per-roll'].textContent).toBe('--');
  });
});
