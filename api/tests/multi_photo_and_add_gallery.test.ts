import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import fsPromises from 'node:fs/promises';
import sharp from 'sharp';

const publicDir = path.resolve(process.cwd(), 'public');
const adminSrc = fs.readFileSync(path.join(publicDir, 'js/admin.js'), 'utf8');
const modalSrc = fs.readFileSync(path.join(publicDir, 'js/suggestion-modal.js'), 'utf8');

describe('🖼️ Foto Casamento: + Add Foto (galeria, não casamento)', () => {
  it('acceptMarriagePhotoAsGallery adiciona à galeria e marca como negada p/ o usuário', async () => {
    const { config } = await import('../src/config.js');
    const { SuggestionService } = await import('../src/services/SuggestionService.js');

    const sourceRel = 'suggestions/unit_add_gallery_source.jpg';
    const sourcePath = path.resolve(config.MEDIA_DIR, sourceRel);
    await fsPromises.mkdir(path.dirname(sourcePath), { recursive: true });
    await fsPromises.writeFile(
      sourcePath,
      await sharp({ create: { width: 60, height: 80, channels: 3, background: { r: 10, g: 120, b: 200 } } }).jpeg().toBuffer()
    );

    let charUpdateData: any = null;
    let suggUpdateData: any = null;
    const notifyReview = vi.fn().mockResolvedValue(undefined);
    const mockPrisma: any = {
      character: {
        findUnique: vi.fn().mockResolvedValue({ id: 'char_ag', imageUrls: ['old/photo.jpg'] }),
        update: vi.fn().mockImplementation(async ({ data }: any) => {
          charUpdateData = data;
          return { id: 'char_ag', ...data };
        }),
      },
      characterSuggestion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'sug_ag_1',
          type: 'MARRIAGE_PHOTO',
          status: 'PENDING',
          imageUrl: sourceRel,
          userId: 'u1',
          character: { id: 'char_ag', name: 'Waifu Teste', imageUrls: ['old/photo.jpg'] },
        }),
        update: vi.fn().mockImplementation(async ({ data }: any) => {
          suggUpdateData = data;
          return { id: 'sug_ag_1', ...data };
        }),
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
      updateCharacterScore: vi.fn().mockResolvedValue(undefined),
    };

    const service = new SuggestionService(mockPrisma, mockRedis, mockCharSvc);
    (service as any).notificationService = {
      notifySuggestionReview: notifyReview,
      notifyCharacterModification: vi.fn().mockResolvedValue(undefined),
    };

    const result = await service.acceptMarriagePhotoAsGallery('sug_ag_1', 'admin');

    expect(result.success).toBe(true);
    expect(charUpdateData.imageUrls).toHaveLength(2);
    expect(charUpdateData.imageUrls[0]).toContain('uploads/characters/char_ag/');
    expect(charUpdateData.imageUrls[1]).toBe('old/photo.jpg');
    expect(fs.existsSync(path.resolve(config.MEDIA_DIR, charUpdateData.imageUrls[0]))).toBe(true);
    expect(suggUpdateData.status).toBe('REJECTED');
    expect(suggUpdateData.rejectionReason).toBe('Aceita como foto de personagem');
    expect(notifyReview).toHaveBeenCalledWith('u1', 'Waifu Teste', 'REJECTED', 'MARRIAGE_PHOTO', 'Aceita como foto de personagem');

    await fsPromises.unlink(sourcePath).catch(() => {});
    await fsPromises.unlink(path.resolve(config.MEDIA_DIR, charUpdateData.imageUrls[0])).catch(() => {});
  });

  it('rejeita sugestão que não é MARRIAGE_PHOTO pendente', async () => {
    const { SuggestionService } = await import('../src/services/SuggestionService.js');
    const mockPrisma: any = {
      characterSuggestion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'sug_ag_2', type: 'IMAGE', status: 'PENDING', imageUrl: 'suggestions/x.jpg', userId: 'u1',
          character: { id: 'char_ag', name: 'Waifu Teste', imageUrls: [] },
        }),
      },
    };
    const service = new SuggestionService(mockPrisma, {} as any, {} as any);
    await expect(service.acceptMarriagePhotoAsGallery('sug_ag_2', 'admin')).rejects.toThrow('Apenas sugestões de foto de casamento');
  });

  it('rejeita sugestão já avaliada concorrentemente via guarda atômica updateMany', async () => {
    const { SuggestionService } = await import('../src/services/SuggestionService.js');
    const mockPrisma: any = {
      character: { update: vi.fn() },
      characterSuggestion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'sug_ag_race', type: 'MARRIAGE_PHOTO', status: 'PENDING', imageUrl: 'suggestions/x.jpg', userId: 'u1',
          character: { id: 'char_ag', name: 'Waifu Teste', imageUrls: [] },
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const service = new SuggestionService(mockPrisma, {} as any, {} as any);
    await expect(service.acceptMarriagePhotoAsGallery('sug_ag_race', 'admin')).rejects.toMatchObject({
      code: 'SUGGESTION_ALREADY_REVIEWED',
    });
    expect(mockPrisma.character.update).not.toHaveBeenCalled();
  });

  it('admin renderiza botão + Add Foto e chama accept-as-gallery', () => {
    expect(adminSrc).toContain('+ Add Foto');
    expect(adminSrc).toContain('acceptAsGallerySuggestion');
    expect(adminSrc).toContain('/api/admin/suggestions/${suggestionId}/accept-as-gallery');
    expect(adminSrc).toContain("s.type === 'MARRIAGE_PHOTO' && s.imageUrl");
  });
});

describe('📸 Sugestão multi-foto (ADD)', () => {
  it('input aceita múltiplos arquivos e há lista de pendentes com Editar', () => {
    expect(modalSrc).toContain('id="suggest-file-input" class="retro-input" accept="image/*" multiple');
    expect(modalSrc).toContain('_renderPendingPhotos');
    expect(modalSrc).toContain('_openPhotoEditor');
    expect(modalSrc).toContain('data-photo-edit');
    expect(modalSrc).toContain('submitPendingPhotos');
    expect(modalSrc).toContain('btn-submit-multi-photos');
  });

  it('envio multi-foto faz um POST por foto (uma sugestão por imagem)', () => {
    const start = modalSrc.indexOf('    async submitPendingPhotos() {');
    const end = modalSrc.indexOf('    async submitPhotoCrop() {', start);
    expect(start).toBeGreaterThan(-1);
    const body = modalSrc.slice(start, end);
    expect(body).toContain('for (const entry of [...this._pendingPhotos])');
    expect(body).toContain("formData.append('image'");
    expect(body).toContain("formData.append('type', 'IMAGE')");
  });

  it('REPLACE continua com foto única no handler de arquivo e limpa fila anterior', () => {
    const start = modalSrc.indexOf("fileInput.addEventListener('change'");
    const end = modalSrc.indexOf('    },', start);
    const body = modalSrc.slice(start, end);
    expect(body).toContain("this._photoAction === 'ADD' ? files : files.slice(0, 1)");
    expect(body).toContain("if (this._photoAction !== 'ADD' && accepted.length > 0)");
    expect(modalSrc).toContain('fileInput.multiple = false;');
    expect(modalSrc).toContain('fileInput.multiple = true;');
  });

  it('rota multipart coleta vários arquivos e valida multi só em ADD', async () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/routes/web/userWebRoutes.ts'), 'utf8');
    expect(src).toContain('const imageBuffers: Buffer[] = []');
    expect(src).toContain('imageBuffers.push(buf)');
    expect(src).toContain("imageBuffers.length > 1 && action !== 'ADD'");
    expect(src).toContain('MULTI_PHOTOS_ADD_ONLY');
    expect(src).toContain('suggestions,');
  });
});
