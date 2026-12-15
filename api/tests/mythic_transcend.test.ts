import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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

describe('👑 Transcendência (POST /api/web/user/:publicId/transcend)', () => {
  let server: any;
  let webSession: any;
  let adminToken = '';

  const suffix = Date.now();
  const userComSlotId = `test_transcend_user_${suffix}`;
  const userSemSlotId = `test_transcend_zero_${suffix}`;
  const charEpicId = `test_transcend_char_${suffix}`;
  const charLegendId = `test_transcend_legend_${suffix}`;
  const charMythicId = `test_transcend_mythic_${suffix}`;
  const charForaDoHaremId = `test_transcend_fora_${suffix}`;
  const charNovaId = `test_transcend_nova_${suffix}`;

  let userComSlotPublicId = '';
  let userSemSlotPublicId = '';

  async function transcender(publicId: string, payload: Record<string, unknown>) {
    const res = await server.inject({
      method: 'POST',
      url: `/api/web/user/${encodeURIComponent(publicId)}/transcend`,
      payload,
    });
    return { status: res.statusCode, body: JSON.parse(res.body) };
  }

  beforeAll(async () => {
    // Imports dinâmicos: o config.ts lê DATABASE_URL na carga do módulo, então o rewrite
    // para o banco de teste (127.0.0.1:5433) precisa acontecer antes.
    const { buildServer } = await import('../src/server.js');
    const { WebSessionService } = await import('../src/services/WebSessionService.js');
    server = await buildServer();
    await server.ready();
    webSession = new WebSessionService(server.redis, server.prisma);

    // Sessão admin para validar a auditoria depois
    const loginRes = await server.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: process.env.ADMIN_PASSWORD || 'waifupass123' },
    });
    adminToken = JSON.parse(loginRes.body).data?.token || '';

    // Usuário com 2 slots míticos: 1 ocupado pela mítiva própria abaixo e 1 livre para transcender
    const u1 = await server.prisma.user.create({
      data: { id: userComSlotId, name: 'Transcende Teste', platform: 'WHATSAPP', mythicSlots: 2 },
    });
    userComSlotPublicId = u1.publicId;

    // Usuário sem slot algum
    const u2 = await server.prisma.user.create({
      data: { id: userSemSlotId, name: 'Sem Slot Teste', platform: 'WHATSAPP', mythicSlots: 0 },
    });
    userSemSlotPublicId = u2.publicId;

    // Personagens
    await server.prisma.character.createMany({
      data: [
        {
          id: charEpicId,
          name: 'Épica Transcendente',
          series: 'Teste Transcendência',
          baseRarity: 'EPIC',
          gender: 'FEMALE',
        },
        {
          id: charLegendId,
          name: 'Lendária Existente',
          series: 'Teste Transcendência',
          baseRarity: 'LEGENDARY',
          gender: 'FEMALE',
        },
        {
          id: charMythicId,
          name: 'Mítica Própria',
          series: 'Teste Transcendência',
          baseRarity: 'RARE',
          gender: 'FEMALE',
          isMythic: true,
          creatorUserId: userComSlotId,
        },
        {
          id: charForaDoHaremId,
          name: 'Fora Do Harém',
          series: 'Teste Transcendência',
          baseRarity: 'RARE',
          gender: 'FEMALE',
        },
      ],
    });

    // Harém do usuário com slot: épica, lendária e a própria mítiva
    await server.prisma.haremEntry.createMany({
      data: [
        {
          userId: userComSlotId,
          characterId: charEpicId,
          claimedInGroup: 'test_group_transcend',
          keys: 1,
        },
        {
          userId: userComSlotId,
          characterId: charLegendId,
          claimedInGroup: 'test_group_transcend',
          keys: 1,
        },
        {
          userId: userComSlotId,
          characterId: charMythicId,
          claimedInGroup: 'MYTHIC_CREATION',
          keys: 1,
        },
      ],
    });
  });

  afterAll(async () => {
    if (server?.prisma) {
      await server.prisma.mythicAscension.deleteMany({
        where: { userId: { in: [userComSlotId, userSemSlotId] } },
      });
      await server.prisma.haremEntry.deleteMany({
        where: { userId: { in: [userComSlotId, userSemSlotId] } },
      });
      await server.prisma.character.deleteMany({
        where: {
          id: { in: [charEpicId, charLegendId, charMythicId, charForaDoHaremId, charNovaId] },
        },
      });
      await server.prisma.user.deleteMany({
        where: { id: { in: [userComSlotId, userSemSlotId] } },
      });
    }
    if (server) await server.close();
  });

  it('rejeita sem token de sessão', async () => {
    const { status, body } = await transcender(userComSlotPublicId, {
      token: 'token-invalido',
      characterId: charEpicId,
      confirmation: 'qualquer coisa',
    });
    expect(status).toBe(401);
    expect(body.success).toBe(false);
  });

  it('rejeita personagem que não está no harém', async () => {
    const session = await webSession.createUserSession(userComSlotId);
    const { status, body } = await transcender(session.publicId, {
      token: session.token,
      characterId: charForaDoHaremId,
      confirmation: 'frase qualquer de teste',
    });
    expect(status).toBe(404);
    expect(body.error?.code).toBe('HAREM_CHARACTER_NOT_FOUND');
  });

  it('rejeita personagem mítico', async () => {
    const session = await webSession.createUserSession(userComSlotId);
    const { status, body } = await transcender(session.publicId, {
      token: session.token,
      characterId: charMythicId,
      confirmation: 'frase qualquer de teste',
    });
    expect(status).toBe(409);
    expect(body.error?.code).toBe('MYTHIC_NOT_ALLOWED');
  });

  it('rejeita personagem que já é lendário', async () => {
    const session = await webSession.createUserSession(userComSlotId);
    const { status, body } = await transcender(session.publicId, {
      token: session.token,
      characterId: charLegendId,
      confirmation: 'frase qualquer de teste',
    });
    expect(status).toBe(409);
    expect(body.error?.code).toBe('ALREADY_LEGENDARY');
  });

  it('rejeita quem não tem slot mítico disponível', async () => {
    const session = await webSession.createUserSession(userSemSlotId);
    // Coloca uma personagem no harém do usuário sem slot para passar do 404
    await server.prisma.haremEntry.create({
      data: {
        userId: userSemSlotId,
        characterId: charForaDoHaremId,
        claimedInGroup: 'test_group_transcend',
        keys: 1,
      },
    });
    const { status, body } = await transcender(session.publicId, {
      token: session.token,
      characterId: charForaDoHaremId,
      confirmation: 'frase qualquer de teste',
    });
    expect(status).toBe(403);
    expect(body.error?.code).toBe('NO_MYTHIC_SLOTS');
  });

  it('rejeita frase de confirmação incorreta', async () => {
    const session = await webSession.createUserSession(userComSlotId);
    const { status, body } = await transcender(session.publicId, {
      token: session.token,
      characterId: charEpicId,
      confirmation: 'cederei o slot para a epica',
    });
    expect(status).toBe(400);
    expect(body.error?.code).toBe('INVALID_CONFIRMATION');
  });

  it('transcende com a frase certa em caixa diferente, consome o slot e registra auditoria', async () => {
    const session = await webSession.createUserSession(userComSlotId);

    // Caixa diferente e acento trocado de propósito: a validação é case-insensitive
    const { status, body } = await transcender(session.publicId, {
      token: session.token,
      characterId: charEpicId,
      confirmation: 'CEDEREI O SLOT MITICO PARA QUE ÉPICA TRANSCENDENTE TRANSCENDA!',
    });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.baseRarity).toBe('LEGENDARY');
    expect(body.data.totalSlots).toBe(1);
    expect(body.data.availableSlots).toBe(0);

    // Rank mudou no banco
    const char = await server.prisma.character.findUnique({ where: { id: charEpicId } });
    expect(char?.baseRarity).toBe('LEGENDARY');

    // Slot mítico debitado
    const user = await server.prisma.user.findUnique({ where: { id: userComSlotId } });
    expect(user?.mythicSlots).toBe(1);

    // Registro de auditoria criado
    const ascension = await server.prisma.mythicAscension.findFirst({
      where: { userId: userComSlotId, characterId: charEpicId },
    });
    expect(ascension).not.toBeNull();
    expect(ascension?.characterName).toBe('Épica Transcendente');

    // Aparece na auditoria do usuário no painel admin
    const auditRes = await server.inject({
      method: 'GET',
      url: `/api/admin/users/${userComSlotId}/audit?days=30&type=ASCENSIONS&page=1&limit=10`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(auditRes.statusCode).toBe(200);
    const auditBody = JSON.parse(auditRes.body);
    expect(auditBody.success).toBe(true);
    expect(auditBody.data.summary.ascensionsCount).toBeGreaterThanOrEqual(1);
    const item = auditBody.data.items.find((i: any) => i.category === 'ASCENSION');
    expect(item).toBeDefined();
    expect(item.badge.label).toBe('Transcendência');
    expect(item.character.name).toBe('Épica Transcendente');
  });

  it('nega nova transcendência depois que o slot acabou', async () => {
    // O usuário transcender uma vez: restou 1 slot total, 1 mítico próprio usado → 0 livres
    await server.prisma.character.create({
      data: {
        id: charNovaId,
        name: 'Nova Épica',
        series: 'Teste Transcendência',
        baseRarity: 'EPIC',
        gender: 'FEMALE',
      },
    });
    try {
      await server.prisma.haremEntry.create({
        data: {
          userId: userComSlotId,
          characterId: charNovaId,
          claimedInGroup: 'test_group_transcend',
          keys: 1,
        },
      });

      const session = await webSession.createUserSession(userComSlotId);
      const { status, body } = await transcender(session.publicId, {
        token: session.token,
        characterId: charNovaId,
        confirmation: 'Cederei o slot mítico para que Nova Épica transcenda!',
      });
      expect(status).toBe(403);
      expect(body.error?.code).toBe('NO_MYTHIC_SLOTS');
    } finally {
      // Limpeza garantida da personagem extra mesmo em caso de falha de asserção
      await server.prisma.haremEntry.deleteMany({ where: { characterId: charNovaId } }).catch(() => {});
      await server.prisma.character.deleteMany({ where: { id: charNovaId } }).catch(() => {});
    }
  });
});