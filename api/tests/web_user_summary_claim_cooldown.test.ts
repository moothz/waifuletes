import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Redis from 'ioredis';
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
const REDIS_URL = process.env.REDIS_URL;

/**
 * CD de casamento por raridade no Resumo (feedback #108):
 * - `GET /api/web/user/:publicId/summary` expõe `claimCooldowns.byRarity`
 *   com o shape completo (active, remainingSeconds, retryAfter, cooldownSeconds);
 * - raridade em CD (chave Redis ativa) vem ativa com restante e horário de
 *   liberação; raridade sem chave vem livre com a duração total configurada.
 */
describe.skipIf(!REDIS_URL)('📦 Resumo do harém: CD de casamento por raridade — Waifuletes', () => {
  const stamp = Date.now();
  const cdUserId = `test_summary_cd_${stamp}`;
  const cleanUserId = `test_summary_nocd_${stamp}`;

  let cdPublicId = '';
  let cdToken = '';
  let cleanPublicId = '';
  let cleanToken = '';
  let redis: Redis;

  beforeAll(async () => {
    redis = new Redis(REDIS_URL!);
    for (const userId of [cdUserId, cleanUserId]) {
      const res = await fetch(`${BASE_URL}/user/ensure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, groupId: 'test_group_summary_cd', name: `Resumo CD Teste ${userId.slice(-6)}` }),
      });
      expect(res.ok).toBe(true);
    }

    for (const [userId, target] of [[cdUserId, 'cd'], [cleanUserId, 'clean']] as const) {
      const sessionRes = await fetch(`${BASE_URL}/user/session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const sessionJson = await sessionRes.json();
      if (target === 'cd') {
        cdPublicId = sessionJson.data.publicId;
        cdToken = sessionJson.data.token;
      } else {
        cleanPublicId = sessionJson.data.publicId;
        cleanToken = sessionJson.data.token;
      }
    }

    // Épico com 600s de CD e Comum com 120s; as demais raridades livres
    await redis.set(`cooldown:claim:${cdUserId}:EPIC`, '1', 'EX', 600);
    await redis.set(`cooldown:claim:${cdUserId}:COMMON`, '1', 'EX', 120);
  });

  afterAll(async () => {
    if (redis) {
      for (const rarity of ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']) {
        await redis.del(`cooldown:claim:${cdUserId}:${rarity}`, `cooldown:claim:${cleanUserId}:${rarity}`);
      }
      await redis.del(`cooldown:claim:${cdUserId}`, `cooldown:claim:${cleanUserId}`);
      await redis.quit();
    }
    await cleanupUser(BASE_URL, API_KEY, cdUserId);
    await cleanupUser(BASE_URL, API_KEY, cleanUserId);
    await cleanupTestDatabase(BASE_URL, API_KEY);
  });

  it('summary traz claimCooldowns ativo com restante e retryAfter por raridade', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(cdPublicId)}/summary?token=${encodeURIComponent(cdToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    const claim = json.data.claimCooldowns;
    expect(claim).toBeDefined();
    expect(Object.keys(claim.byRarity).sort()).toEqual(['COMMON', 'EPIC', 'LEGENDARY', 'RARE', 'UNCOMMON']);

    const epic = claim.byRarity.EPIC;
    expect(epic.active).toBe(true);
    expect(epic.remainingSeconds).toBeGreaterThan(590);
    expect(epic.remainingSeconds).toBeLessThanOrEqual(600);
    expect(epic.cooldownSeconds).toBe(5400);
    expect(new Date(epic.retryAfter).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(epic.retryAfter).getTime()).toBeLessThanOrEqual(Date.now() + 600_000);

    const common = claim.byRarity.COMMON;
    expect(common.active).toBe(true);
    expect(common.remainingSeconds).toBeGreaterThan(110);
    expect(common.remainingSeconds).toBeLessThanOrEqual(120);

    // Raridades sem chave ficam livres, mas com a duração total configurada
    for (const rarity of ['UNCOMMON', 'RARE', 'LEGENDARY']) {
      expect(claim.byRarity[rarity].active).toBe(false);
      expect(claim.byRarity[rarity].remainingSeconds).toBe(0);
      expect(claim.byRarity[rarity].retryAfter).toBeNull();
      expect(claim.byRarity[rarity].cooldownSeconds).toBeGreaterThan(0);
    }
    expect(claim.byRarity.LEGENDARY.cooldownSeconds).toBeGreaterThan(claim.byRarity.COMMON.cooldownSeconds);
  });

  it('summary de usuário sem CD traz as 5 raridades livres', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(cleanPublicId)}/summary?token=${encodeURIComponent(cleanToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    const claim = json.data.claimCooldowns;
    expect(claim).toBeDefined();
    expect(claim.active).toBe(false);
    for (const rarity of ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']) {
      expect(claim.byRarity[rarity].active).toBe(false);
      expect(claim.byRarity[rarity].remainingSeconds).toBe(0);
      expect(claim.byRarity[rarity].retryAfter).toBeNull();
      expect(claim.byRarity[rarity].cooldownSeconds).toBeGreaterThan(0);
    }
  });
});
