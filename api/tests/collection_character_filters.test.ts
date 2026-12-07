import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}

const API_KEY = process.env.API_KEY || (process.env.API_KEYS ? process.env.API_KEYS.split(',')[0].trim() : '');
const prisma = new PrismaClient();

describe('🔎 Filtro de personagens dentro de coleções (GET /user/:userId/collections) — Waifuletes', () => {
  let server: any;
  const stamp = Date.now();
  const testUserId = `test_colfilter_user_${stamp}`;
  const testGroupId = `test_group_colfilter_${stamp}`;
  const collectionName = `Col Filtro ${stamp}`;

  const charAlphaId = `test_colfilter_alpha_${stamp}`;
  const charBravoId = `test_colfilter_bravo_${stamp}`;
  const charCharlieId = `test_colfilter_charlie_${stamp}`;

  const authHeaders = { Authorization: `Bearer ${API_KEY}` };

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const ensureRes = await server.inject({
      method: 'POST',
      url: '/user/ensure',
      headers: authHeaders,
      payload: { userId: testUserId, groupId: testGroupId, name: 'Jogador Filtro Coleção' },
    });
    expect(ensureRes.statusCode).toBe(200);

    await prisma.character.createMany({
      data: [
        {
          id: charAlphaId,
          name: `Alpha ${stamp}`,
          series: 'Filtro Serie Um',
          otherSeries: ['Serie Alternativa Alpha'],
          baseRarity: 'RARE',
          gender: 'FEMALE',
          isActive: true,
        },
        {
          id: charBravoId,
          name: `Bravo ${stamp}`,
          series: 'Filtro Serie Dois',
          baseRarity: 'EPIC',
          gender: 'MALE',
          isActive: true,
        },
        {
          id: charCharlieId,
          name: `Charlie ${stamp}`,
          series: 'Filtro Serie Um',
          baseRarity: 'COMMON',
          gender: 'FEMALE',
          isActive: true,
        },
      ],
    });

    // Entradas no harém criadas diretamente (sem incrementar claimCount, sem efeito em dados reais)
    for (const characterId of [charAlphaId, charBravoId, charCharlieId]) {
      await prisma.haremEntry.create({
        data: { userId: testUserId, characterId, claimedInGroup: testGroupId },
      });
    }

    const colRes = await server.inject({
      method: 'POST',
      url: `/user/${encodeURIComponent(testUserId)}/collections`,
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      payload: { name: collectionName, description: 'Coleção de teste de filtros' },
    });
    expect(colRes.statusCode).toBe(200);
    const collectionId = colRes.json().data.id;

    for (const characterId of [charAlphaId, charBravoId, charCharlieId]) {
      const addRes = await server.inject({
        method: 'POST',
        url: `/user/${encodeURIComponent(testUserId)}/collections/${collectionId}/characters`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { characterId },
      });
      expect(addRes.statusCode).toBe(200);
    }

    // Marca Alpha como favorita
    await prisma.haremEntry.update({
      where: { userId_characterId: { userId: testUserId, characterId: charAlphaId } },
      data: { isFavorite: true },
    });
  });

  afterAll(async () => {
    try {
      await prisma.userCollection.deleteMany({ where: { userId: testUserId } });
      await prisma.haremEntry.deleteMany({ where: { userId: testUserId } });
      await prisma.character.deleteMany({
        where: { id: { in: [charAlphaId, charBravoId, charCharlieId] } },
      });
      await prisma.group.deleteMany({ where: { id: testGroupId } });
      await prisma.user.delete({ where: { id: testUserId } });
    } catch (err) {
      console.error('[collection_character_filters] limpeza falhou:', err);
    }
    await prisma.$disconnect();
    if (server) await server.close();
  });

  const fetchCollections = async (query = '') => {
    const res = await server.inject({
      method: 'GET',
      url: `/user/${encodeURIComponent(testUserId)}/collections${query}`,
      headers: authHeaders,
    });
    return res;
  };

  const findTestCollection = (data: any[]) => data.find((col) => col.name === collectionName);

  it('sem filtro devolve todos os personagens com matchedCount = characterCount', async () => {
    const res = await fetchCollections();
    expect(res.statusCode).toBe(200);
    const col = findTestCollection(res.json().data);
    expect(col).toBeDefined();
    expect(col.characterCount).toBe(3);
    expect(col.matchedCount).toBe(3);
    expect(col.filtered).toBe(false);
    expect(col.characters).toHaveLength(3);
  });

  it('filtra por nome com q (case-insensitive)', async () => {
    const res = await fetchCollections(`?q=alpha`);
    expect(res.statusCode).toBe(200);
    const col = findTestCollection(res.json().data);
    expect(col.matchedCount).toBe(1);
    expect(col.filtered).toBe(true);
    expect(col.characterCount).toBe(3);
    expect(col.characters).toHaveLength(1);
    expect(col.characters[0].id).toBe(charAlphaId);
  });

  it('filtra por série com q', async () => {
    const res = await fetchCollections(`?q=Filtro+Serie+Um`);
    expect(res.statusCode).toBe(200);
    const col = findTestCollection(res.json().data);
    expect(col.matchedCount).toBe(2);
    const ids = col.characters.map((c: any) => c.id);
    expect(ids).toContain(charAlphaId);
    expect(ids).toContain(charCharlieId);
  });

  it('filtra por raridade (case-insensitive)', async () => {
    const resEpic = await fetchCollections(`?rarity=EPIC`);
    expect(resEpic.statusCode).toBe(200);
    let col = findTestCollection(resEpic.json().data);
    expect(col.matchedCount).toBe(1);
    expect(col.characters[0].id).toBe(charBravoId);

    const resLower = await fetchCollections(`?rarity=epic`);
    expect(resLower.statusCode).toBe(200);
    col = findTestCollection(resLower.json().data);
    expect(col.matchedCount).toBe(1);
  });

  it('filtra por gênero', async () => {
    const res = await fetchCollections(`?gender=MALE`);
    expect(res.statusCode).toBe(200);
    const col = findTestCollection(res.json().data);
    expect(col.matchedCount).toBe(1);
    expect(col.characters[0].id).toBe(charBravoId);
  });

  it('filtra por favoritos', async () => {
    const res = await fetchCollections(`?favorite=true`);
    expect(res.statusCode).toBe(200);
    const col = findTestCollection(res.json().data);
    expect(col.matchedCount).toBe(1);
    expect(col.characters[0].id).toBe(charAlphaId);
  });

  it('combina filtros (q + rarity)', async () => {
    const resMatch = await fetchCollections(`?q=alpha&rarity=RARE`);
    expect(resMatch.statusCode).toBe(200);
    let col = findTestCollection(resMatch.json().data);
    expect(col.matchedCount).toBe(1);

    const resNoMatch = await fetchCollections(`?q=alpha&rarity=EPIC`);
    expect(resNoMatch.statusCode).toBe(200);
    col = findTestCollection(resNoMatch.json().data);
    expect(col.matchedCount).toBe(0);
    expect(col.characterCount).toBe(3);
  });

  it('rejeita raridade ou gênero inválidos com 400', async () => {
    const res = await fetchCollections(`?rarity=MYTHIC`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('INVALID_CHARACTER_FILTER');

    const resGender = await fetchCollections(`?gender=INVALID`);
    expect(resGender.statusCode).toBe(400);
    expect(resGender.json().error.code).toBe('INVALID_CHARACTER_FILTER');
  });

  it('filtra por série alternativa (otherSeries) com q e por não favoritas com favorite=false', async () => {
    const resOther = await fetchCollections(`?q=Alternativa+Alpha`);
    expect(resOther.statusCode).toBe(200);
    let col = findTestCollection(resOther.json().data);
    expect(col.matchedCount).toBe(1);
    expect(col.characters[0].id).toBe(charAlphaId);

    const resNonFav = await fetchCollections(`?favorite=false`);
    expect(resNonFav.statusCode).toBe(200);
    col = findTestCollection(resNonFav.json().data);
    expect(col.matchedCount).toBe(2);
    expect(col.filtered).toBe(true);
    expect(col.characters.map((c: any) => c.id)).not.toContain(charAlphaId);
  });

  it('ignora parâmetro de query desconhecido (Fastify removeAdditional)', async () => {
    const res = await fetchCollections(`?foo=1`);
    expect(res.statusCode).toBe(200);
    const col = findTestCollection(res.json().data);
    expect(col.matchedCount).toBe(3);
    expect(col.filtered).toBe(false);
  });
});