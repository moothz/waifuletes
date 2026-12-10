import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';
import { cleanupUser, cleanupTestDatabase } from './helpers/testCleanup.js';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}

const BASE_URL = process.env.TEST_API_URL || 'http://127.0.0.1:3030';
const API_KEY = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');
const prisma = new PrismaClient();

/**
 * Card do diário (!mu-diario) no resumo do harém:
 * - `GET /api/web/user/:publicId/summary` expõe `dailyReward` com o resgate de
 *   hoje (valor + memória de cálculo gravada no metadata da transação);
 * - a projeção do próximo resgate (streak, faixa de base, bônus e estimativa)
 *   é consistente com as constantes de economia expostas em `dailyReward.config`.
 */
describe('📦 Resumo do harém: card do diário (!mu-diario) — Waifuletes', () => {
  const stamp = Date.now();
  const claimedUserId = `test_summary_daily_claimed_${stamp}`;
  const freshUserId = `test_summary_daily_fresh_${stamp}`;

  let claimedPublicId = '';
  let claimedToken = '';
  let freshPublicId = '';
  let freshToken = '';

  beforeAll(async () => {
    for (const userId of [claimedUserId, freshUserId]) {
      const res = await fetch(`${BASE_URL}/user/ensure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, groupId: 'test_group_summary_daily', name: `Resumo Diario Teste ${userId.slice(-6)}` }),
      });
      expect(res.ok).toBe(true);
    }

    for (const [userId, target] of [[claimedUserId, 'claimed'], [freshUserId, 'fresh']] as const) {
      const sessionRes = await fetch(`${BASE_URL}/user/session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const sessionJson = await sessionRes.json();
      if (target === 'claimed') {
        claimedPublicId = sessionJson.data.publicId;
        claimedToken = sessionJson.data.token;
      } else {
        freshPublicId = sessionJson.data.publicId;
        freshToken = sessionJson.data.token;
      }
    }

    // Resgate diário já feito no ciclo atual (createdAt = agora garante isso),
    // com a memória de cálculo que o claimDaily grava no metadata.
    await prisma.kakeraTransaction.create({
      data: {
        userId: claimedUserId,
        amount: 1234,
        reason: 'DAILY_REWARD',
        metadata: {
          streak: 5,
          baseAmount: 900,
          streakBonusAmount: 90,
          bonusPercent: 10,
          wishlistCount: 3,
          wishlistMultiplier: 1.003,
          wishlistBonusAmount: 3,
          hostingFeePaid: 0,
          hostingBonusPercent: 0,
          hostingBonusAmount: 0,
        },
        createdAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await prisma.kakeraTransaction.deleteMany({
      where: { userId: { in: [claimedUserId, freshUserId] } },
    });
    await cleanupUser(BASE_URL, API_KEY, claimedUserId);
    await cleanupUser(BASE_URL, API_KEY, freshUserId);
    await prisma.$disconnect();
    await cleanupTestDatabase(BASE_URL, API_KEY);
  });

  it('summary traz dailyReward com resgate de hoje e memória de cálculo', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(claimedPublicId)}/summary?token=${encodeURIComponent(claimedToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    const daily = json.data.dailyReward;
    expect(daily).toBeDefined();
    expect(daily.claimedToday).toBe(true);
    expect(daily.claimedAt).toBeTruthy();

    // Memória de cálculo do resgate de hoje (vinda do metadata da transação)
    expect(daily.lastClaim.amount).toBe(1234);
    expect(daily.lastClaim.streak).toBe(5);
    expect(daily.lastClaim.baseAmount).toBe(900);
    expect(daily.lastClaim.streakBonusAmount).toBe(90);
    expect(daily.lastClaim.bonusPercent).toBe(10);
    expect(daily.lastClaim.wishlistCount).toBe(3);
    expect(daily.lastClaim.wishlistBonusAmount).toBe(3);

    // Projeção do próximo resgate: streak avança +1 sobre o último
    const next = daily.nextClaim;
    expect(next.streak).toBe(6);
    expect(next.maxStreak).toBe(15);
    expect(next.baseMid).toBe(Math.max(daily.config.minBase, Math.round(daily.config.dailyAmount)));
    expect(next.baseMin).toBeLessThanOrEqual(next.baseMid);
    expect(next.baseMax).toBeGreaterThanOrEqual(next.baseMid);
    expect(next.wishlistCount).toBe(0); // usuário de teste sem wishlist
    expect(next.estimatedMid).toBe(
      next.baseMid + next.streakBonusAmount + next.wishlistBonusAmount + next.hostingBonusAmount
    );
    expect(next.estimatedMin).toBe(
      next.baseMin
      + Math.round(next.baseMin * (next.streakBonusPercent / 100))
      + next.hostingBonusAmount
    );
    expect(next.estimatedMax).toBe(
      next.baseMax
      + Math.round(next.baseMax * (next.streakBonusPercent / 100))
      + next.hostingBonusAmount
    );
  });

  it('summary de usuário sem resgate diário projeta streak 1 e claimedToday false', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(freshPublicId)}/summary?token=${encodeURIComponent(freshToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    const daily = json.data.dailyReward;
    expect(daily.claimedToday).toBe(false);
    expect(daily.claimedAt).toBeNull();
    expect(daily.lastClaim).toBeNull();
    expect(daily.nextClaim.streak).toBe(1);
    expect(daily.nextClaim.wishlistCount).toBe(0);
    expect(daily.config.dailyAmount).toBeGreaterThan(0);
    expect(daily.config.variance).toBeGreaterThanOrEqual(0);
  });
});