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

describe('📁 Coleções leves na página de harém (GET /api/web/user/:publicId) — Waifuletes', () => {
  const testUserId = `test_webcols_user_${Date.now()}`;
  let testPublicId = '';
  let testSessionToken = '';
  let testChar1Id = '';
  let testChar2Id = '';
  let collectionPrivId = '';
  let collectionPubId = '';

  const stamp = Date.now();
  const seedChar1Id = `test_webcols_char1_${stamp}`;
  const seedChar2Id = `test_webcols_char2_${stamp}`;

  beforeAll(async () => {
    await fetch(`${BASE_URL}/user/ensure`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        userId: testUserId,
        groupId: 'test_group_webcols',
        name: 'Jogador Col Web Teste',
      }),
    });

    testChar1Id = seedChar1Id;
    testChar2Id = seedChar2Id;
    await prisma.character.create({
      data: { id: seedChar1Id, name: 'Test Col Web One', series: 'Test Series Web Cols', baseRarity: 'COMMON', gender: 'FEMALE', isActive: true },
    });
    await prisma.character.create({
      data: { id: seedChar2Id, name: 'Test Col Web Two', series: 'Test Series Web Cols', baseRarity: 'COMMON', gender: 'FEMALE', isActive: true },
    });

    const adminLoginRes = await fetch(`${BASE_URL}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD || process.env.ADMIN_WEB_PASSWORD || 'waifuletes_admin_secret' }),
    });
    const adminLoginJson = await adminLoginRes.json();
    const adminToken = adminLoginJson.data?.token;

    for (const charId of [testChar1Id, testChar2Id]) {
      if (charId && adminToken) {
        await fetch(`${BASE_URL}/api/admin/users/${encodeURIComponent(testUserId)}/marry`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ characterId: charId }),
        });
      }
    }

    const sessionRes = await fetch(`${BASE_URL}/user/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: testUserId }),
    });
    const sessionJson = await sessionRes.json();
    testPublicId = sessionJson.data.publicId;
    testSessionToken = sessionJson.data.token;
  });

  afterAll(async () => {
    if (testChar1Id) await forceDivorce(BASE_URL, API_KEY, testUserId, testChar1Id);
    if (testChar2Id) await forceDivorce(BASE_URL, API_KEY, testUserId, testChar2Id);
    await cleanupUser(BASE_URL, API_KEY, testUserId);
    await prisma.character.deleteMany({ where: { id: { in: [seedChar1Id, seedChar2Id] } } });
    await prisma.$disconnect();
    await cleanupTestDatabase(BASE_URL, API_KEY);
  });

  it('1. Deve criar coleção privada e pública com uma waifu cada', async () => {
    expect(testChar1Id).toBeTruthy();
    expect(testChar2Id).toBeTruthy();

    const mkCol = async (name: string) => {
      const res = await fetch(`${BASE_URL}/api/web/user/${testPublicId}/collections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: testSessionToken, name, description: 'desc teste sintético' }),
      });
      const json = await res.json();
      expect(json.success).toBe(true);
      return json.data.id;
    };

    collectionPrivId = await mkCol(`Cols Privada ${Date.now()}`);
    collectionPubId = await mkCol(`Cols Publica ${Date.now()}`);

    const assign = async (collectionId: string, characterId: string) => {
      const res = await fetch(`${BASE_URL}/api/web/user/${testPublicId}/collections/${collectionId}/characters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: testSessionToken, characterId }),
      });
      const json = await res.json();
      expect(json.success).toBe(true);
    };

    await assign(collectionPrivId, testChar1Id);
    await assign(collectionPubId, testChar2Id);

    const privRes = await fetch(`${BASE_URL}/api/web/user/${testPublicId}/collections/${collectionPrivId}/privacy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: testSessionToken, isPrivate: true }),
    });
    const privJson = await privRes.json();
    expect(privJson.success).toBe(true);
  });

  it('2. Dono deve receber coleções como resumo leve com characterCount e sem personagens embutidos', async () => {
    const res = await fetch(`${BASE_URL}/api/web/user/${testPublicId}?token=${encodeURIComponent(testSessionToken)}`);
    const json = await res.json();
    expect(json.success).toBe(true);

    const cols = json.data.collections;
    expect(Array.isArray(cols)).toBe(true);

    const priv = cols.find((c: any) => c.id === collectionPrivId);
    const pub = cols.find((c: any) => c.id === collectionPubId);
    expect(priv).toBeDefined();
    expect(pub).toBeDefined();

    for (const col of cols) {
      expect(col).toHaveProperty('characterCount');
      expect(typeof col.characterCount).toBe('number');
      expect(col).not.toHaveProperty('haremEntries');
      expect(col).not.toHaveProperty('characters');
      expect(col).not.toHaveProperty('userId');
    }

    expect(priv.characterCount).toBe(1);
    expect(priv.isPrivate).toBe(true);
    expect(pub.characterCount).toBe(1);
    expect(pub.isPrivate).toBe(false);
  });

  it('3. Visita anônima deve ver só a coleção pública, sem PII e sem a coleção privada', async () => {
    const res = await fetch(`${BASE_URL}/api/web/user/${testPublicId}`);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.data.isPrivate).toBe(false);

    const cols = json.data.collections;
    expect(cols.some((c: any) => c.id === collectionPrivId)).toBe(false);
    const pub = cols.find((c: any) => c.id === collectionPubId);
    expect(pub).toBeDefined();
    expect(pub.characterCount).toBe(1);
    expect(pub.description).toBe('desc teste sintético');
    expect(pub).not.toHaveProperty('haremEntries');
    expect(pub).not.toHaveProperty('userId');

    const harem = json.data.harem;
    expect(harem.some((e: any) => e.character.id === testChar1Id)).toBe(false);
    const entry = harem.find((e: any) => e.character.id === testChar2Id);
    expect(entry).toBeDefined();
    expect(entry.collectionId).toBe(collectionPubId);
    for (const item of harem) {
      expect(item).not.toHaveProperty('claimedInGroup');
      expect(item).not.toHaveProperty('platform');
      expect(item).not.toHaveProperty('userId');
      expect(item.character).not.toHaveProperty('owner');
    }
  });
});
