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

const DRAGONBALL_KEYWORDS = ['dragonball', 'dragon ball gt', 'dragon ball super'];

describe('📂 Regras de série para coleções (preenchimento automático) — Waifuletes', () => {
  let server: any;
  const stamp = Date.now();
  const testUserId = `test_colrule_user_${stamp}`;
  const testGroupId = `test_group_colrule_${stamp}`;
  const collectionName = `Col Dragonball ${stamp}`;
  const otherCollectionName = `Col Outra ${stamp}`;

  // Personagens de teste
  const charGokuId = `test_colrule_goku_${stamp}`; // Dragon Ball Z (casa por substring compacta)
  const charGtId = `test_colrule_gt_${stamp}`; // Dragon Ball GT (casa por palavra-chave exata)
  const charSuperId = `test_colrule_super_${stamp}`; // Dragon Ball Super (outra série)
  const charNarutoId = `test_colrule_naruto_${stamp}`; // Naruto (não casa)
  const charMythicId = `test_colrule_mythic_${stamp}`; // Mítico Dragon Ball (deve ser ignorado)

  const authHeaders = { Authorization: `Bearer ${API_KEY}` };
  let collectionId = '';
  let otherCollectionId = '';

  beforeAll(async () => {
    const { buildServer } = await import('../src/server.js');
    server = await buildServer();
    await server.ready();

    const ensureRes = await server.inject({
      method: 'POST',
      url: '/user/ensure',
      headers: authHeaders,
      payload: { userId: testUserId, groupId: testGroupId, name: 'Jogador Regra Coleção' },
    });
    expect(ensureRes.statusCode).toBe(200);

    await prisma.character.createMany({
      data: [
        {
          id: charGokuId,
          name: `Goku Teste ${stamp}`,
          series: 'Dragon Ball Z',
          baseRarity: 'LEGENDARY',
          gender: 'MALE',
          isActive: true,
        },
        {
          id: charGtId,
          name: `Vegeta GT Teste ${stamp}`,
          series: 'Dragon Ball Z',
          otherSeries: ['Dragon Ball GT'],
          baseRarity: 'EPIC',
          gender: 'MALE',
          isActive: true,
        },
        {
          id: charSuperId,
          name: `Bulma Super Teste ${stamp}`,
          series: 'Dragon Ball Super',
          baseRarity: 'RARE',
          gender: 'FEMALE',
          isActive: true,
        },
        {
          id: charNarutoId,
          name: `Naruto Teste ${stamp}`,
          series: 'Naruto Shippuden',
          baseRarity: 'EPIC',
          gender: 'MALE',
          isActive: true,
        },
        {
          id: charMythicId,
          name: `Mítico Saiyan Teste ${stamp}`,
          series: 'Dragon Ball Z',
          baseRarity: 'LEGENDARY',
          gender: 'MALE',
          isActive: true,
          isMythic: true,
        },
      ],
    });

    // Coleções
    const colRes = await server.inject({
      method: 'POST',
      url: `/user/${encodeURIComponent(testUserId)}/collections`,
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      payload: { name: collectionName },
    });
    expect(colRes.statusCode).toBe(200);
    collectionId = colRes.json().data.id;

    const otherColRes = await server.inject({
      method: 'POST',
      url: `/user/${encodeURIComponent(testUserId)}/collections`,
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      payload: { name: otherCollectionName },
    });
    expect(otherColRes.statusCode).toBe(200);
    otherCollectionId = otherColRes.json().data.id;

    // Entradas no harém criadas diretamente (sem incrementar claimCount)
    for (const characterId of [charGokuId, charGtId, charSuperId, charNarutoId, charMythicId]) {
      await prisma.haremEntry.create({
        data: { userId: testUserId, characterId, claimedInGroup: testGroupId },
      });
    }

    // Naruto já está em outra coleção: a regra não pode "puxar" personagem de outra pasta
    await prisma.haremEntry.update({
      where: { userId_characterId: { userId: testUserId, characterId: charNarutoId } },
      data: { collectionId: otherCollectionId },
    });
  });

  afterAll(async () => {
    try {
      await prisma.userCollection.deleteMany({ where: { userId: testUserId } });
      await prisma.haremEntry.deleteMany({ where: { userId: testUserId } });
      await prisma.character.deleteMany({
        where: { id: { in: [charGokuId, charGtId, charSuperId, charNarutoId, charMythicId] } },
      });
      await prisma.group.deleteMany({ where: { id: testGroupId } });
      await prisma.user.delete({ where: { id: testUserId } });
    } catch (err) {
      console.error('[collection_series_rules] limpeza falhou:', err);
    }
    await prisma.$disconnect();
    if (server) await server.close();
  });

  describe('unit: normalizeSeriesText / seriesMatchesKeyword', () => {
    it('casa keyword compacta sem espaços com série com espaços', async () => {
      const { seriesMatchesKeyword } = await import('../src/services/CollectionService.js');
      expect(seriesMatchesKeyword('Dragon Ball Z', 'dragonball')).toBe(true);
      expect(seriesMatchesKeyword('Dragon Ball Z', 'Dragonball')).toBe(true);
    });

    it('casa palavras fora de ordem', async () => {
      const { seriesMatchesKeyword } = await import('../src/services/CollectionService.js');
      expect(seriesMatchesKeyword('Dragon Ball Z', 'ball dragon')).toBe(true);
      expect(seriesMatchesKeyword('Naruto Shippuden', 'shippuden naruto')).toBe(true);
    });

    it('ignora acentos e pontuação', async () => {
      const { seriesMatchesKeyword } = await import('../src/services/CollectionService.js');
      expect(seriesMatchesKeyword('Dragon Ball — Z', 'dragon ball')).toBe(true);
      expect(seriesMatchesKeyword('Cavaleiros do Zodíaco', 'cavaleiros do zodíaco')).toBe(true);
      expect(seriesMatchesKeyword('Cavaleiros do Zodiacos', 'zodiaco')).toBe(true);
    });

    it('não casa séries diferentes', async () => {
      const { seriesMatchesKeyword } = await import('../src/services/CollectionService.js');
      expect(seriesMatchesKeyword('Naruto Shippuden', 'dragonball')).toBe(false);
      expect(seriesMatchesKeyword('', 'dragonball')).toBe(false);
      expect(seriesMatchesKeyword('Dragon Ball Z', '')).toBe(false);
    });

    it('normaliza minúsculas, acentos e pontuação', async () => {
      const { normalizeSeriesText } = await import('../src/services/CollectionService.js');
      expect(normalizeSeriesText('Dragon  Ball— Z!')).toBe('dragon ball z');
      expect(normalizeSeriesText('Zodíaco')).toBe('zodiaco');
    });
  });

  describe('PATCH /user/:userId/collections/:collectionId/rules', () => {
    it('define a regra e aplica retroativamente ao harém (sem mover quem já tem pasta, sem míticos)', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/user/${encodeURIComponent(testUserId)}/collections/${collectionId}/rules`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { series: DRAGONBALL_KEYWORDS },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.seriesKeywords).toEqual(DRAGONBALL_KEYWORDS);
      const addedIds = data.retroactiveAdded.map((c: any) => c.id).sort();
      expect(addedIds).toEqual([charGokuId, charGtId, charSuperId].sort());

      // Confere no banco: as três entraram na pasta; Naruto continuou na outra; mítico fora
      const goku = await prisma.haremEntry.findUnique({
        where: { userId_characterId: { userId: testUserId, characterId: charGokuId } },
      });
      expect(goku?.collectionId).toBe(collectionId);
      const naruto = await prisma.haremEntry.findUnique({
        where: { userId_characterId: { userId: testUserId, characterId: charNarutoId } },
      });
      expect(naruto?.collectionId).toBe(otherCollectionId);
      const mythic = await prisma.haremEntry.findUnique({
        where: { userId_characterId: { userId: testUserId, characterId: charMythicId } },
      });
      expect(mythic?.collectionId).toBeNull();
    });

    it('lista a regra em GET /user/:userId/collections (seriesKeywords)', async () => {
      const res = await server.inject({
        method: 'GET',
        url: `/user/${encodeURIComponent(testUserId)}/collections`,
        headers: authHeaders,
      });
      expect(res.statusCode).toBe(200);
      const col = res.json().data.find((c: any) => c.id === collectionId);
      expect(col.seriesKeywords).toEqual(DRAGONBALL_KEYWORDS);
    });

    it('rejeita mais de 20 palavras-chave', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/user/${encodeURIComponent(testUserId)}/collections/${collectionId}/rules`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { series: Array.from({ length: 21 }, (_, i) => `Serie ${i}`) },
      });
      expect(res.statusCode).toBe(400);
    });

    it('remove propriedade extra do payload e processa a regra (removeAdditional do Fastify)', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/user/${encodeURIComponent(testUserId)}/collections/${collectionId}/rules`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { series: ['dragonball'], extra: true },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.seriesKeywords).toEqual(['dragonball']);
    });

    it('limpa a regra com lista vazia', async () => {
      const res = await server.inject({
        method: 'PATCH',
        url: `/user/${encodeURIComponent(testUserId)}/collections/${collectionId}/rules`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { series: [] },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.seriesKeywords).toEqual([]);
    });
  });

  describe('casamento com alocação automática', () => {
    it('adminMarry coloca o personagem na coleção quando a série casa com a regra', async () => {
      // ReDefine a regra (foi limpa no teste anterior)
      const ruleRes = await server.inject({
        method: 'PATCH',
        url: `/user/${encodeURIComponent(testUserId)}/collections/${collectionId}/rules`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { series: DRAGONBALL_KEYWORDS },
      });
      expect(ruleRes.statusCode).toBe(200);

      // Tira Goku da pasta para simular um casamento novo
      await prisma.haremEntry.update({
        where: { userId_characterId: { userId: testUserId, characterId: charGokuId } },
        data: { collectionId: null },
      });
      // Libera o personagem (remove o dono) para que adminMarry possa casá-lo
      await prisma.haremEntry.delete({
        where: { userId_characterId: { userId: testUserId, characterId: charGokuId } },
      });

      const marryRes = await server.inject({
        method: 'POST',
        url: '/admin/marry',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { userId: testUserId, characterId: charGokuId, groupId: testGroupId },
      });
      expect(marryRes.statusCode).toBe(200);
      const data = marryRes.json().data;
      expect(data.autoCollection).toEqual({ id: collectionId, name: collectionName });
      expect(data.message).toContain(collectionName);

      const entry = await prisma.haremEntry.findUnique({
        where: { userId_characterId: { userId: testUserId, characterId: charGokuId } },
      });
      expect(entry?.collectionId).toBe(collectionId);
    });

    it('criar coleção já com seriesKeywords aplica a regra na hora', async () => {
      const newColName = `Col Nova Regra ${stamp}`;
      const res = await server.inject({
        method: 'POST',
        url: `/user/${encodeURIComponent(testUserId)}/collections`,
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        payload: { name: newColName, seriesKeywords: ['naruto'] },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.seriesKeywords).toEqual(['naruto']);
      // Naruto já estava em outra pasta, então nada retroativo; mas a regra vale para o futuro
      expect(data.retroactiveAdded).toEqual([]);

      await prisma.userCollection.delete({ where: { id: data.id } });
    });
  });
});