import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

import sharp from 'sharp';

/**
 * Gera um JPEG real (válido para o sharp) para os testes de upload.
 */
async function makeJpeg(seedR: number): Promise<Buffer> {
  return sharp({
    create: { width: 120, height: 160, channels: 3, background: { r: seedR, g: 72, b: 153 } },
  })
    .jpeg()
    .toBuffer();
}

/**
 * Monta um corpo multipart/form-data manual para o fastify.inject().
 */
function buildMultipart(
  fields: Record<string, string>,
  fileField: string,
  fileName: string,
  fileBuffer: Buffer,
  contentType = 'image/jpeg'
): { body: Buffer; contentType: string } {
  const boundary = `----vitestBoundary${Date.now()}${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`)
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`
    )
  );
  parts.push(fileBuffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

// ─────────────────────────────────────────────────────────────────────────────
// Testes unitários (Prisma/Redis mockados) — regras de negócio do MARRIAGE_PHOTO
// ─────────────────────────────────────────────────────────────────────────────

describe('💍 Sugestão de Foto de Casamento (MARRIAGE_PHOTO) — regras de negócio', () => {
  it('rejeita envio de jogador que não é casado com o personagem (NOT_IN_HAREM)', async () => {
    const { SuggestionService } = await import('../src/services/SuggestionService.js');

    const mockPrisma: any = {
      user: { findFirst: vi.fn().mockResolvedValue({ id: 'u1', name: 'Tester' }) },
      haremEntry: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const mockRedis: any = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
    };
    const mockCharSvc: any = {
      findCharacter: vi.fn().mockResolvedValue({
        id: 'char_mp_unit',
        name: 'Waifu Teste',
        series: 'Série Teste',
        baseRarity: 'RARE',
        imageUrls: [],
        tags: [],
      }),
    };

    const service = new SuggestionService(mockPrisma, mockRedis, mockCharSvc);

    await expect(
      service.submitMarriagePhotoSuggestion('u1', 'char_mp_unit', Buffer.from('qualquer-coisa'))
    ).rejects.toThrow('casado com este personagem');
  });

  it('rejeita envio sem imagem (IMAGE_REQUIRED)', async () => {
    const { SuggestionService } = await import('../src/services/SuggestionService.js');

    const mockPrisma: any = {
      user: { findFirst: vi.fn().mockResolvedValue({ id: 'u1', name: 'Tester' }) },
      haremEntry: { findFirst: vi.fn().mockResolvedValue({ id: 'he1' }) },
    };
    const mockRedis: any = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
    };
    const mockCharSvc: any = {
      findCharacter: vi.fn().mockResolvedValue({
        id: 'char_mp_unit',
        name: 'Waifu Teste',
        series: 'Série Teste',
        baseRarity: 'RARE',
        imageUrls: [],
        tags: [],
      }),
    };

    const service = new SuggestionService(mockPrisma, mockRedis, mockCharSvc);

    await expect(service.submitMarriagePhotoSuggestion('u1', 'char_mp_unit', null)).rejects.toThrow(
      'Buffer de imagem não fornecido ou vazio'
    );
  });

  it('cria sugestão MARRIAGE_PHOTO pendente e salva a imagem em media/suggestions', async () => {
    const { config } = await import('../src/config.js');
    const { SuggestionService } = await import('../src/services/SuggestionService.js');

    const jpeg = await makeJpeg(200);
    let createdData: any = null;

    const mockPrisma: any = {
      user: { findFirst: vi.fn().mockResolvedValue({ id: 'u1', name: 'Tester' }) },
      haremEntry: {
        findFirst: vi.fn().mockResolvedValue({ id: 'he1' }),
        findUnique: vi.fn().mockResolvedValue({
          id: 'he1',
          user: { id: 'u1', name: 'Tester', publicId: 'pub-u1' },
        }),
      },
      characterSuggestion: {
        create: vi.fn().mockImplementation(async ({ data }: any) => {
          createdData = data;
          return { id: data.id || 'sug_mp_unit_1', ...data };
        }),
      },
    };
    const mockRedis: any = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
    };
    const mockCharSvc: any = {
      findCharacter: vi.fn().mockResolvedValue({
        id: 'char_mp_unit',
        name: 'Waifu Teste',
        series: 'Série Teste',
        baseRarity: 'RARE',
        imageUrls: [],
        tags: [],
      }),
      getRandomImageUrl: () => 'default.png',
    };

    const service = new SuggestionService(mockPrisma, mockRedis, mockCharSvc);
    const suggestion = await service.submitMarriagePhotoSuggestion('u1', 'char_mp_unit', jpeg, 'Combina mais comigo');

    expect(createdData).not.toBeNull();
    expect(createdData.type).toBe('MARRIAGE_PHOTO');
    expect(createdData.status).toBe('PENDING');
    expect(createdData.characterId).toBe('char_mp_unit');
    expect(createdData.userId).toBe('u1');
    expect(createdData.imageUrl).toContain('suggestions/');
    expect(suggestion.id).toBeTruthy();

    // O arquivo otimizado foi gravado de verdade em media/suggestions
    const savedPath = path.resolve(config.MEDIA_DIR, createdData.imageUrl);
    expect(fsSync.existsSync(savedPath)).toBe(true);
    await fs.unlink(savedPath).catch(() => {});
  });

  it('aprovação aplica a foto em media/marriages/<characterId>.jpg', async () => {
    const { config } = await import('../src/config.js');
    const { SuggestionService } = await import('../src/services/SuggestionService.js');

    const suggestionsDir = path.resolve(config.MEDIA_DIR, 'suggestions');
    const sourceRel = 'suggestions/unit_mp_source.webp';
    const sourcePath = path.resolve(config.MEDIA_DIR, sourceRel);
    const targetPath = path.resolve(config.MEDIA_DIR, 'marriages', 'char_mp_unit.jpg');

    await fs.mkdir(suggestionsDir, { recursive: true });
    const webpBuf = await sharp(await makeJpeg(120)).webp().toBuffer();
    await fs.writeFile(sourcePath, webpBuf);
    await fs.rm(targetPath, { force: true });

    const mockPrisma: any = {
      characterSuggestion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'sug_mp_approve_1',
          type: 'MARRIAGE_PHOTO',
          status: 'PENDING',
          imageUrl: sourceRel,
          description: null,
          character: { id: 'char_mp_unit', name: 'Waifu Teste', imageUrls: [] },
        }),
        update: vi.fn().mockResolvedValue({ id: 'sug_mp_approve_1', status: 'APPROVED' }),
      },
    };
    const mockRedis: any = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
      keys: vi.fn().mockResolvedValue([]),
    };
    const mockCharSvc: any = {
      getRandomImageUrl: () => 'default.png',
      formatImageUrl: (_id: string, img: string) => img,
      updateCharacterScore: vi.fn().mockResolvedValue(undefined),
    };

    const service = new SuggestionService(mockPrisma, mockRedis, mockCharSvc);
    const result = await service.approveSuggestion('sug_mp_approve_1', 'admin');

    expect(result.success).toBe(true);
    expect(result.data.message).toContain('Foto de casamento');
    expect(fsSync.existsSync(targetPath)).toBe(true);
    const savedBytes = await fs.readFile(targetPath);
    expect(savedBytes[0]).toBe(0xff);
    expect(savedBytes[1]).toBe(0xd8);

    await fs.unlink(sourcePath).catch(() => {});
    await fs.unlink(targetPath).catch(() => {});
  });

  it('filtro MARRIAGE_PHOTO em listSuggestions retorna apenas sugestões desse tipo', async () => {
    const { SuggestionService } = await import('../src/services/SuggestionService.js');

    const rows = [
      { id: 'sug_mp_1', type: 'MARRIAGE_PHOTO', status: 'PENDING', userId: 'u1', characterId: 'c1', imageUrl: 'suggestions/a.webp', reason: null, createdAt: new Date(), character: null, user: null },
      { id: 'sug_img_1', type: 'IMAGE', status: 'PENDING', userId: 'u1', characterId: 'c1', imageUrl: 'suggestions/b.webp', description: '{"action":"ADD"}', reason: null, createdAt: new Date(), character: null, user: null },
    ];

    const mockPrisma: any = {
      characterSuggestion: {
        count: vi.fn().mockImplementation(async ({ where }: any) =>
          rows.filter((r) => !where?.type || r.type === where.type).length
        ),
        findMany: vi.fn().mockImplementation(async (args: any) =>
          rows.filter((r) => !args?.where?.type || r.type === args.where.type)
        ),
      },
    };
    const mockRedis: any = { mget: vi.fn().mockResolvedValue([]) };
    const mockCharSvc: any = {
      getRandomImageUrl: vi.fn().mockReturnValue('/media/chars/x.jpg'),
      formatImageUrl: vi.fn().mockImplementation((_id: string, img: string) => `/media/${img}`),
    };

    const service = new SuggestionService(mockPrisma, mockRedis, mockCharSvc);
    const result = await service.listSuggestions({ status: 'PENDING', type: 'MARRIAGE_PHOTO' });

    expect(result.total).toBe(1);
    expect(result.data.map((i: any) => i.id)).toEqual(['sug_mp_1']);
    expect(result.data[0].type).toBe('MARRIAGE_PHOTO');
  });
});

describe('💍 Notificação Telegram de Foto de Casamento', () => {
  it('gera título, ação proposta e botões Aceitar/Rejeitar para MARRIAGE_PHOTO', async () => {
    const { TelegramNotificationService } = await import('../src/services/TelegramNotificationService.js');

    const service = new TelegramNotificationService();
    (service as any).botToken = 'mock_token';
    (service as any).chatId = 'mock_chat';
    let sentPayload: any = null;

    (service as any).sendPhotoWithBuffer = async (_buf: Buffer, caption: string, replyMarkup: any) => {
      sentPayload = { caption, replyMarkup };
      return { messageId: 301, chatId: 'test_chat' };
    };
    (service as any).sendMessage = async (text: string, replyMarkup: any) => {
      sentPayload = { caption: text, replyMarkup };
      return { messageId: 302, chatId: 'test_chat' };
    };
    (service as any).resolveImageBuffer = async () => Buffer.from('foto_casamento_bytes');

    await service.notifySuggestion({
      id: 'sug_mp_tg_1',
      type: 'MARRIAGE_PHOTO',
      characterId: 'char_mp_tg',
      imageUrl: 'suggestions/x.webp',
      forceNotificationForTest: true,
      reason: 'Quero essa como foto oficial',
      character: {
        id: 'char_mp_tg',
        name: 'Rem',
        series: 'Re:Zero',
        baseRarity: 'LEGENDARY',
      },
    });

    expect(sentPayload).not.toBeNull();
    expect(sentPayload.caption).toContain('Sugestão de Foto de Casamento');
    expect(sentPayload.caption).toContain('foto oficial do casamento');

    const flatButtons = sentPayload.replyMarkup.inline_keyboard.flat();
    const approveBtn = flatButtons.find((b: any) => b.callback_data === 'sug_app:sug_mp_tg_1');
    const rejectBtn = flatButtons.find((b: any) => b.callback_data === 'sug_rej:sug_mp_tg_1');
    expect(approveBtn).toBeDefined();
    expect(approveBtn.text).toContain('Aceitar e Aplicar');
    expect(rejectBtn).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Teste de integração (buildServer + inject, banco/Redis reais do ambiente de teste)
// ─────────────────────────────────────────────────────────────────────────────

describe('💍 Fluxo completo Foto de Casamento (rotas HTTP reais)', () => {
  const ts = Date.now();
  const testUserId = `test_mp_${ts}`;
  const testCharId = `test-mp-${ts}`;
  const otherCharId = `test-mp2-${ts}`;

  let app: any;
  let adminToken = '';
  let userToken = '';
  let userPublicId = '';
  let suggestionId = '';
  let suggestionId2 = '';
  const createdSuggestionFiles: string[] = [];

  beforeAll(async () => {
    const { config } = await import('../src/config.js');
    await fs.mkdir(path.resolve(config.MEDIA_DIR), { recursive: true });

    const { buildServer } = await import('../src/server.js');
    app = await buildServer();
    await app.ready();

    await app.prisma.user.create({
      data: { id: testUserId, name: 'Tester Foto Casamento', platform: 'WHATSAPP' },
    });
    await app.prisma.character.create({
      data: { id: testCharId, name: 'Test MP Waifu', series: 'Test MP', baseRarity: 'RARE', imageUrls: [] },
    });
    await app.prisma.character.create({
      data: { id: otherCharId, name: 'Test MP Other', series: 'Test MP', baseRarity: 'RARE', imageUrls: [] },
    });
    await app.prisma.haremEntry.create({
      data: { userId: testUserId, characterId: testCharId, claimedInGroup: 'test-mp-group' },
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { password: config.ADMIN_PASSWORD },
    });
    adminToken = loginRes.json().data.token;

    const apiKey = config.API_KEY || (config.API_KEYS ? config.API_KEYS.split(',')[0].trim() : '');
    const sessRes = await app.inject({
      method: 'POST',
      url: '/user/session',
      headers: { Authorization: `Bearer ${apiKey}` },
      payload: { userId: testUserId },
    });
    userToken = sessRes.json().data.token;
    userPublicId = sessRes.json().data.publicId;
  });

  afterAll(async () => {
    const { config } = await import('../src/config.js');
    try {
      await app.prisma.characterSuggestion.deleteMany({ where: { userId: testUserId } });
      await app.prisma.haremEntry.deleteMany({ where: { userId: testUserId } });
      await app.prisma.character.deleteMany({ where: { id: { in: [testCharId, otherCharId] } } });
      await app.prisma.user.delete({ where: { id: testUserId } });
    } catch (_) {}
    for (const rel of createdSuggestionFiles) {
      await fs.rm(path.resolve(config.MEDIA_DIR, rel), { force: true });
    }
    await fs.rm(path.resolve(config.MEDIA_DIR, 'marriages', `${testCharId}.jpg`), { force: true });
    if (app) await app.close();
  });

  it('jogador casado envia foto pelo modal → sugestão MARRIAGE_PHOTO pendente', async () => {
    const { config } = await import('../src/config.js');
    const jpeg = await makeJpeg(236);
    const { body, contentType } = buildMultipart(
      {
        token: userToken,
        type: 'MARRIAGE_PHOTO',
        characterId: testCharId,
        reason: 'Tenho uma foto que combina mais com o casal',
      },
      'image',
      'foto_casamento.jpg',
      jpeg
    );

    const res = await app.inject({
      method: 'POST',
      url: `/api/web/user/${encodeURIComponent(userPublicId)}/suggestions`,
      headers: { 'content-type': contentType },
      payload: body,
    });

    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.success).toBe(true);
    expect(json.data.suggestion.type).toBe('MARRIAGE_PHOTO');
    expect(json.data.suggestion.status).toBe('PENDING');
    expect(json.data.suggestion.imageUrl).toContain('suggestions/');
    suggestionId = json.data.suggestion.id;
    createdSuggestionFiles.push(json.data.suggestion.imageUrl);

    expect(fsSync.existsSync(path.resolve(config.MEDIA_DIR, json.data.suggestion.imageUrl))).toBe(true);
  });

  it('jogador não casado com o personagem recebe NOT_IN_HAREM', async () => {
    const jpeg = await makeJpeg(100);
    const { body, contentType } = buildMultipart(
      { token: userToken, type: 'MARRIAGE_PHOTO', characterId: otherCharId },
      'image',
      'foto.jpg',
      jpeg
    );

    const res = await app.inject({
      method: 'POST',
      url: `/api/web/user/${encodeURIComponent(userPublicId)}/suggestions`,
      headers: { 'content-type': contentType },
      payload: body,
    });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_IN_HAREM');
  });

  it('admin filtra por MARRIAGE_PHOTO e vê apenas sugestões desse tipo', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/suggestions?status=PENDING&type=MARRIAGE_PHOTO&limit=100',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(Array.isArray(data.data)).toBe(true);
    expect(data.data.every((s: any) => s.type === 'MARRIAGE_PHOTO')).toBe(true);
    expect(data.data.some((s: any) => s.id === suggestionId)).toBe(true);
  });

  it('aprovar no admin grava a foto em media/marriages e o proxy passa a servir local-first', async () => {
    const { config } = await import('../src/config.js');

    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/admin/suggestions/${suggestionId}/approve`,
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: {},
    });

    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().success).toBe(true);

    const marriageFile = path.resolve(config.MEDIA_DIR, 'marriages', `${testCharId}.jpg`);
    expect(fsSync.existsSync(marriageFile)).toBe(true);

    const photoRes = await app.inject({ method: 'GET', url: `/api/web/marriage-photo/${testCharId}` });
    expect(photoRes.statusCode).toBe(200);
    expect(String(photoRes.headers['content-type'])).toContain('image/jpeg');
    const payload = Buffer.from(photoRes.rawPayload);
    expect(payload.length).toBe(fsSync.readFileSync(marriageFile).length);
    // Garante que o arquivo final foi salvo como JPEG real (magic bytes FF D8), e não WebP disfarçado
    expect(payload[0]).toBe(0xff);
    expect(payload[1]).toBe(0xd8);
  });

  it('recusar no admin marca a sugestão como REJECTED', async () => {
    const jpeg = await makeJpeg(50);
    const { body, contentType } = buildMultipart(
      { token: userToken, type: 'MARRIAGE_PHOTO', characterId: testCharId, reason: 'Segunda tentativa' },
      'image',
      'foto2.jpg',
      jpeg
    );

    const submitRes = await app.inject({
      method: 'POST',
      url: `/api/web/user/${encodeURIComponent(userPublicId)}/suggestions`,
      headers: { 'content-type': contentType },
      payload: body,
    });
    expect(submitRes.statusCode).toBe(200);
    suggestionId2 = submitRes.json().data.suggestion.id;
    createdSuggestionFiles.push(submitRes.json().data.suggestion.imageUrl);

    const rejectRes = await app.inject({
      method: 'POST',
      url: `/api/admin/suggestions/${suggestionId2}/reject`,
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { rejectionReason: 'Foto inadequada' },
    });
    expect(rejectRes.statusCode).toBe(200);
    expect(rejectRes.json().success).toBe(true);

    const checkRes = await app.inject({
      method: 'GET',
      url: '/api/admin/suggestions?status=REJECTED&type=MARRIAGE_PHOTO&limit=100',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(checkRes.json().data.data.some((s: any) => s.id === suggestionId2)).toBe(true);
  });
});