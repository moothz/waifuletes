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
 * Pity semanal no resumo do harém (card "Casamentos & Harém"):
 * - `GET /api/web/user/:publicId/summary` expõe `pity.legendary` com as semanas
 *   de falta de Lendário, o bônus de roll atual e a chance efetiva de Lendário;
 * - `pity.cota.items` lista as cotas de investimento com pity ativo, com o bônus
 *   de roll por cota/semana (solteira x casada) e o estado do personagem;
 * - usuário sem pity recebe blocos inativos e vazio.
 */
describe('📦 Resumo do harém: pity semanal (lendário e cotas) — Waifuletes', () => {
  const stamp = Date.now();
  const pityUserId = `test_summary_pity_${stamp}`;
  const cleanUserId = `test_summary_nopity_${stamp}`;

  let pityPublicId = '';
  let pityToken = '';
  let cleanPublicId = '';
  let cleanToken = '';
  let characterId = '';

  beforeAll(async () => {
    for (const userId of [pityUserId, cleanUserId]) {
      const res = await fetch(`${BASE_URL}/user/ensure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, groupId: 'test_group_summary_pity', name: `Resumo Pity Teste ${userId.slice(-6)}` }),
      });
      expect(res.ok).toBe(true);
    }

    for (const [userId, target] of [[pityUserId, 'pity'], [cleanUserId, 'clean']] as const) {
      const sessionRes = await fetch(`${BASE_URL}/user/session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const sessionJson = await sessionRes.json();
      if (target === 'pity') {
        pityPublicId = sessionJson.data.publicId;
        pityToken = sessionJson.data.token;
      } else {
        cleanPublicId = sessionJson.data.publicId;
        cleanToken = sessionJson.data.token;
      }
    }

    // Personagem real para a cota de investimento do usuário de teste
    const character = await prisma.character.findFirst({
      where: { isActive: true },
      select: { id: true },
      orderBy: { addedAt: 'asc' },
    });
    expect(character).not.toBeNull();
    characterId = character!.id;

    // Estado de pity: 2 semanas sem Lendário solteiro + 3 semanas de pity na cota (2 cotas)
    await prisma.user.update({
      where: { id: pityUserId },
      data: { legendaryPityWeeks: 2 },
    });
    await prisma.characterInvestment.create({
      data: {
        userId: pityUserId,
        characterId,
        shares: 2,
        totalZinthos: 1000,
        pityWeeks: 3,
      },
    });
  });

  afterAll(async () => {
    await prisma.characterInvestment.deleteMany({
      where: { userId: { in: [pityUserId, cleanUserId] } },
    });
    await prisma.user.updateMany({
      where: { id: { in: [pityUserId, cleanUserId] } },
      data: { legendaryPityWeeks: 0, legendaryPityUpdatedCycle: null, rolledFreeLegendaryInCycle: null },
    });
    await cleanupUser(BASE_URL, API_KEY, pityUserId);
    await cleanupUser(BASE_URL, API_KEY, cleanUserId);
    await prisma.$disconnect();
    await cleanupTestDatabase(BASE_URL, API_KEY);
  });

  it('summary traz pity de lendário com semanas, bônus de roll e chance efetiva', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(pityPublicId)}/summary?token=${encodeURIComponent(pityToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    const leg = json.data.pity?.legendary;
    expect(leg).toBeDefined();
    expect(leg.active).toBe(true);
    expect(leg.weeks).toBe(2);
    expect(leg.maxWeeks).toBeGreaterThanOrEqual(2);
    // +50% por semana → 2 semanas = +100% (multiplicador 2.0x)
    expect(leg.bonusPercent).toBe(100);
    expect(leg.multiplier).toBe(2);
    expect(leg.baseCapPercent).toBeGreaterThan(0);
    // Teto efetivo: base × multiplicador, limitado pelo teto de pity (2%)
    expect(leg.effectiveCapPercent).toBeCloseTo(
      Math.min(leg.baseCapPercent * leg.multiplier, leg.pityCapPercent),
      3
    );
  });

  it('summary traz pity de cota com personagem, cotas, semanas e bônus de roll', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(pityPublicId)}/summary?token=${encodeURIComponent(pityToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    const cota = json.data.pity?.cota;
    expect(cota).toBeDefined();
    expect(cota.active).toBe(true);
    expect(cota.items.length).toBe(1);

    const item = cota.items[0];
    expect(item.characterId).toBe(characterId);
    expect(item.name).toBeTruthy();
    expect(item.shares).toBe(2);
    expect(item.weeks).toBe(3);
    expect(item.maxWeeks).toBeGreaterThanOrEqual(3);
    expect(item.isOwner).toBe(false); // personagem não casado com o jogador
    // +50% por cota por semana (solteira): 3 semanas × 2 cotas × 50% = +300%
    expect(item.bonusPercent).toBe(300);
  });

  it('summary de usuário sem pity traz blocos inativos e lista de cotas vazia', async () => {
    const res = await fetch(
      `${BASE_URL}/api/web/user/${encodeURIComponent(cleanPublicId)}/summary?token=${encodeURIComponent(cleanToken)}`
    );
    expect(res.ok).toBe(true);
    const json = await res.json();
    expect(json.success).toBe(true);

    expect(json.data.pity.legendary.active).toBe(false);
    expect(json.data.pity.legendary.weeks).toBe(0);
    expect(json.data.pity.cota.active).toBe(false);
    expect(json.data.pity.cota.items).toEqual([]);
  });
});