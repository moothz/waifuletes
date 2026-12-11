import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';
import { cleanupUser, forceDivorce, cleanupTestDatabase } from './helpers/testCleanup.js';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}

const BASE_URL = process.env.TEST_API_URL || 'http://127.0.0.1:3030';
const API_KEY = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');
const prisma = new PrismaClient();

/**
 * Cobre a correção do painel web lento em contas grandes (issue #127):
 * - `GET /api/web/user/:publicId?slim=1` devolve contagens em vez dos arrays de harém/wishlist;
 * - `GET /api/web/user/:publicId/harem` e `/wishlist` paginam os dados do dono sob demanda;
 * - o perfil completo (sem `slim`) continua funcionando como antes (retrocompatibilidade).
 */
describe('📦 Painel web slim + harém/wishlist paginados (issue #127) — Waifuletes', () => {
  const stamp = Date.now();
  const ownerUserId = `test_panelslim_owner_${stamp}`;
  const otherUserId = `test_panelslim_other_${stamp}`;
  const charMarried1Id = `test_panelslim_char1_${stamp}`;
  const charMarried2Id = `test_panelslim_char2_${stamp}`;
  const charWishId = `test_panelslim_charwish_${stamp}`;

  let ownerPublicId = '';
  let ownerToken = '';
  let otherToken = '';

  beforeAll(async () => {
    for (const userId of [ownerUserId, otherUserId]) {
      const res = await fetch(`${BASE_URL}/user/ensure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, groupId: 'test_group_panelslim', name: `Painel Slim Teste ${userId.slice(-6)}` }),
      });
      expect(res.ok).toBe(true);
    }

    for (const charId of [charMarried1Id, charMarried2Id, charWishId]) {
      await prisma.character.create({
        data: {
          id: charId,
          name: `Painel Slim ${charId.slice(-6)}`,
          series: 'Test Series Painel Slim',
          baseRarity: 'COMMON',
          gender: 'FEMALE',
          isActive: true,
        },
      });
    }

    const adminLoginRes = await fetch(`${BASE_URL}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD || process.env.ADMIN_WEB_PASSWORD || 'waifuletes_admin_secret' }),
    });
    const adminToken = (await adminLoginRes.json()).data?.token;

    for (const charId of [charMarried1Id, charMarried2Id]) {
      const res = await fetch(`${BASE_URL}/api/admin/users/${encodeURIComponent(ownerUserId)}/marry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId: charId }),
      });
      expect(res.ok).toBe(true);
    }

    for (const [userId, target] of [[ownerUserId, 'owner'], [otherUserId, 'other']] as const) {
      const sessionRes = await fetch(`${BASE_URL}/user/session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      const sessionJson = await sessionRes.json();
      if (target === 'owner') {
        ownerPublicId = sessionJson.data.publicId;
        ownerToken = sessionJson.data.token;
      } else {
        otherToken = sessionJson.data.token;
      }
    }

    // Wishlist: um personagem solteiro
    const wishRes = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/wishlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: ownerToken, characterId: charWishId }),
    });
    expect(wishRes.ok).toBe(true);
  });

  afterAll(async () => {
    if (ownerPublicId) {
      for (const charId of [charMarried1Id, charMarried2Id]) {
        await forceDivorce(BASE_URL, API_KEY, ownerUserId, charId);
      }
      await cleanupUser(BASE_URL, API_KEY, ownerUserId);
    }
    await cleanupUser(BASE_URL, API_KEY, otherUserId);
    await prisma.character.deleteMany({
      where: { id: { in: [charMarried1Id, charMarried2Id, charWishId] } },
    });
    await prisma.$disconnect();
    await cleanupTestDatabase(BASE_URL, API_KEY);
  });

  it('perfil slim do dono traz contagens, sem os arrays de harém/wishlist', async () => {
    const res = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}?token=${encodeURIComponent(ownerToken)}&slim=1`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.isAdmin).toBe(true);
    expect(json.data.slim).toBe(true);
    expect(json.data.totalHarem).toBe(2);
    expect(json.data.totalWishlist).toBe(1);
    expect(json.data.harem).toBeUndefined();
    expect(json.data.wishlist).toBeUndefined();
    // Campos leves que o painel e a página de personagem continuam usando
    expect(Array.isArray(json.data.covetedCharacterIds)).toBe(true);
    expect(Array.isArray(json.data.listedCharacterIds)).toBe(true);
    expect(typeof json.data.hostingCost?.totalCost).toBe('number');
    expect(json.data.hostingCost.totalWaifus).toBe(2);
  });

  it('perfil completo (sem slim) continua trazendo os arrays (retrocompatibilidade)', async () => {
    const res = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}?token=${encodeURIComponent(ownerToken)}`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(Array.isArray(json.data.harem)).toBe(true);
    expect(json.data.harem).toHaveLength(2);
    expect(Array.isArray(json.data.wishlist)).toBe(true);
    expect(json.data.wishlist).toHaveLength(1);
    expect(json.data.totalWishlist).toBe(1);
  });

  it('GET /harem exige token e só responde ao dono', async () => {
    const semToken = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/harem`);
    expect(semToken.status).toBe(400); // querystring exige token

    const deOutro = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/harem?token=${encodeURIComponent(otherToken)}`);
    expect(deOutro.status).toBe(403);

    const inexistente = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/harem?token=${encodeURIComponent(ownerToken)}`.replace(ownerPublicId, 'publicId-que-nao-existe'));
    expect(inexistente.status).toBe(404);
  });

  it('GET /harem pagina e enriquece com contagens de covet', async () => {
    const res = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/harem?token=${encodeURIComponent(ownerToken)}&page=1&limit=1`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.total).toBe(2);
    expect(json.data.totalPages).toBe(2);
    expect(json.data.data).toHaveLength(1);
    const entry = json.data.data[0];
    expect(typeof entry.unseenCovetsCount).toBe('number');
    expect(typeof entry.totalCovetsCount).toBe('number');
    expect(typeof entry.activeCovetsCount).toBe('number');
  });

  it('GET /harem?characterId faz a checagem de pertencimento da página de personagem', async () => {
    const dentro = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/harem?token=${encodeURIComponent(ownerToken)}&limit=1&characterId=${encodeURIComponent(charMarried1Id)}`);
    expect(dentro.status).toBe(200);
    const dentroJson = await dentro.json();
    expect(dentroJson.data.total).toBe(1);
    expect(dentroJson.data.data[0].character.id).toBe(charMarried1Id);

    const fora = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/harem?token=${encodeURIComponent(ownerToken)}&limit=1&characterId=${encodeURIComponent(charWishId)}`);
    const foraJson = await fora.json();
    expect(foraJson.data.total).toBe(0);
    expect(foraJson.data.data).toHaveLength(0);
  });

  it('GET /wishlist pagina, filtra por characterId e só responde ao dono', async () => {
    const semToken = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/wishlist`);
    expect(semToken.status).toBe(400);

    const deOutro = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/wishlist?token=${encodeURIComponent(otherToken)}`);
    expect(deOutro.status).toBe(403);

    const res = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/wishlist?token=${encodeURIComponent(ownerToken)}&limit=0`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.total).toBe(1);
    expect(json.data.data).toHaveLength(1);
    expect(json.data.data[0].character.id).toBe(charWishId);

    const porChar = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/wishlist?token=${encodeURIComponent(ownerToken)}&limit=1&characterId=${encodeURIComponent(charWishId)}`);
    const porCharJson = await porChar.json();
    expect(porCharJson.data.total).toBe(1);

    const outroChar = await fetch(`${BASE_URL}/api/web/user/${encodeURIComponent(ownerPublicId)}/wishlist?token=${encodeURIComponent(ownerToken)}&limit=1&characterId=${encodeURIComponent(charMarried1Id)}`);
    const outroCharJson = await outroChar.json();
    expect(outroCharJson.data.total).toBe(0);
  });
});