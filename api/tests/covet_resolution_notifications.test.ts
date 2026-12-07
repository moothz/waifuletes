import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CovetService } from '../src/services/CovetService.js';
import { CovetStatus } from '@prisma/client';

/**
 * Regras de resolução de cobiçadas (issue #121):
 * - Vista (SEEN): quem cobiçou é notificado (COVET_SEEN) e não pode cobiçar de novo.
 * - Ignorada (IGNORED): quem cobiçou é notificado (COVET_IGNORED) e pode re-cobiçar
 *   apenas após COVET_IGNORED_RETRY_DAYS (default 4).
 */
describe('👀 Resolução de cobiçadas — notificações e re-cobiça', () => {
  let mockPrisma: any;
  let mockCharacterService: any;
  let covetService: CovetService;

  const DAYS_MS = 24 * 60 * 60 * 1000;

  beforeEach(() => {
    mockPrisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 'user_coveter', name: 'Cobiçador', publicId: 'pub_coveter' }),
      },
      userNotification: {
        create: vi.fn().mockResolvedValue({}),
      },
      characterCovet: {
        findUnique: vi.fn().mockResolvedValue(null),
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        upsert: vi.fn().mockResolvedValue({ id: 'covet_1', status: CovetStatus.PENDING }),
      },
      haremEntry: {
        findFirst: vi.fn().mockResolvedValue({
          userId: 'user_owner',
          user: { id: 'user_owner', name: 'Dono', publicId: 'pub_owner' },
        }),
      },
      wishlistEntry: {
        upsert: vi.fn().mockResolvedValue({}),
      },
    };

    mockCharacterService = {
      findCharacter: vi.fn().mockResolvedValue({
        id: 'char_1',
        name: 'Makima',
        series: 'Chainsaw Man',
        baseRarity: 'LEGENDARY',
        isMythic: false,
      }),
    };

    covetService = new CovetService(mockPrisma, mockCharacterService);
  });

  describe('1. Bloqueio de re-cobiça', () => {
    it('rejeita cobiçar personagem cuja cobiçada já foi vista pelo dono (SEEN)', async () => {
      mockPrisma.characterCovet.findUnique.mockResolvedValue({
        ownerId: 'user_owner',
        status: CovetStatus.SEEN,
        updatedAt: new Date(),
      });

      await expect(covetService.covet('user_coveter', 'makima')).rejects.toMatchObject({
        code: 'COVET_ALREADY_SEEN',
      });
      expect(mockPrisma.characterCovet.upsert).not.toHaveBeenCalled();
    });

    it('rejeita cobiçar dentro da janela após o dono ignorar (IGNORED recente)', async () => {
      mockPrisma.characterCovet.findUnique.mockResolvedValue({
        ownerId: 'user_owner',
        status: CovetStatus.IGNORED,
        updatedAt: new Date(Date.now() - 1 * DAYS_MS),
      });

      await expect(covetService.covet('user_coveter', 'makima')).rejects.toMatchObject({
        code: 'COVET_IGNORED_COOLDOWN',
      });
      expect(mockPrisma.characterCovet.upsert).not.toHaveBeenCalled();
    });

    it('permite re-cobiçar se o personagem mudou de dono (SEEN de outro dono não bloqueia)', async () => {
      mockPrisma.characterCovet.findUnique.mockResolvedValue({
        ownerId: 'previous_owner',
        status: CovetStatus.SEEN,
        updatedAt: new Date(),
      });

      const result = await covetService.covet('user_coveter', 'makima');

      expect(result.success).toBe(true);
      expect(mockPrisma.characterCovet.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ ownerId: 'user_owner', status: CovetStatus.PENDING }),
        })
      );
    });

    it('permite re-cobiçar depois que a janela de IGNORED expira', async () => {
      mockPrisma.characterCovet.findUnique.mockResolvedValue({
        ownerId: 'user_owner',
        status: CovetStatus.IGNORED,
        updatedAt: new Date(Date.now() - 10 * DAYS_MS),
      });

      const result = await covetService.covet('user_coveter', 'makima');

      expect(result.success).toBe(true);
      expect(mockPrisma.characterCovet.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ status: CovetStatus.PENDING }),
        })
      );
    });

    it('permite cobiçar normalmente sem histórico (sem registro anterior)', async () => {
      const result = await covetService.covet('user_coveter', 'makima');
      expect(result.success).toBe(true);
    });
  });

  describe('2. Notificação ao ignorar (COVET_IGNORED)', () => {
    it('notifica quem cobiçou com a mensagem pedida pelo usuário', async () => {
      mockPrisma.characterCovet.findFirst.mockResolvedValue({
        id: 'covet_1',
        userId: 'user_coveter',
        updatedAt: new Date(),
        user: { id: 'user_coveter', name: 'Cobiçador', publicId: 'pub_coveter' },
        character: { id: 'char_1', name: 'Makima' },
        owner: { name: 'Dono', publicId: 'pub_owner' },
      });

      const result = await covetService.ignoreCovet('user_owner', 'covet_1');

      expect(result.success).toBe(true);
      expect(mockPrisma.characterCovet.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: CovetStatus.IGNORED } })
      );
      expect(mockPrisma.userNotification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user_coveter',
            type: 'COVET_IGNORED',
            message: expect.stringContaining(
              'A cobiçada para o personagem Makima foi ignorada por Dono.'
            ),
          }),
        })
      );
    });

    it('é idempotente quando a cobiçada já está IGNORED (não reenvia notificação nem reinicia cooldown)', async () => {
      mockPrisma.characterCovet.findFirst.mockResolvedValue({
        id: 'covet_1',
        userId: 'user_coveter',
        status: CovetStatus.IGNORED,
        updatedAt: new Date(),
        user: { id: 'user_coveter', name: 'Cobiçador', publicId: 'pub_coveter' },
        character: { id: 'char_1', name: 'Makima' },
        owner: { name: 'Dono', publicId: 'pub_owner' },
      });

      const result = await covetService.ignoreCovet('user_owner', 'covet_1');

      expect(result.success).toBe(true);
      expect(mockPrisma.characterCovet.update).not.toHaveBeenCalled();
      expect(mockPrisma.userNotification.create).not.toHaveBeenCalled();
    });
  });

  describe('3. Notificação ao marcar como vista (COVET_SEEN)', () => {
    it('notifica cada cobiçador pendente com a mensagem pedida pelo usuário', async () => {
      mockPrisma.characterCovet.findMany.mockResolvedValue([
        {
          id: 'covet_1',
          userId: 'user_coveter',
          user: { id: 'user_coveter', name: 'Cobiçador', publicId: 'pub_coveter' },
          character: { id: 'char_1', name: 'Makima' },
          owner: { name: 'Dono', publicId: 'pub_owner' },
        },
        {
          id: 'covet_2',
          userId: 'user_coveter2',
          user: { id: 'user_coveter2', name: 'Cobiçador 2', publicId: 'pub_coveter2' },
          character: { id: 'char_1', name: 'Makima' },
          owner: { name: 'Dono', publicId: 'pub_owner' },
        },
      ]);
      mockPrisma.characterCovet.updateMany.mockResolvedValue({ count: 2 });

      const result = await covetService.markAllSeen('user_owner', 'char_1');

      expect(result).toEqual({ success: true, notified: 2 });
      expect(mockPrisma.userNotification.create).toHaveBeenCalledTimes(2);
      expect(mockPrisma.userNotification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'COVET_SEEN',
            message: expect.stringContaining(
              'A cobiçada para o personagem Makima foi vista por Dono.'
            ),
          }),
        })
      );
    });

    it('não notifica ninguém quando não há pendentes', async () => {
      mockPrisma.characterCovet.findMany.mockResolvedValue([]);

      const result = await covetService.markAllSeen('user_owner', 'char_1');

      expect(result).toEqual({ success: true, notified: 0 });
      expect(mockPrisma.userNotification.create).not.toHaveBeenCalled();
    });
  });

  describe('4. Lista de personagens bloqueados para re-cobiça', () => {
    it('inclui PENDING/SEEN e IGNORED dentro da janela; exclui IGNORED expirado', async () => {
      mockPrisma.characterCovet.findMany.mockResolvedValue([
        { characterId: 'char_pending', status: CovetStatus.PENDING, updatedAt: new Date() },
        { characterId: 'char_seen', status: CovetStatus.SEEN, updatedAt: new Date() },
        { characterId: 'char_ignored_recent', status: CovetStatus.IGNORED, updatedAt: new Date(Date.now() - 1 * DAYS_MS) },
        { characterId: 'char_ignored_old', status: CovetStatus.IGNORED, updatedAt: new Date(Date.now() - 10 * DAYS_MS) },
      ]);

      const ids = await covetService.getUserCovetedCharacterIds('user_coveter');

      expect(ids).toContain('char_pending');
      expect(ids).toContain('char_seen');
      expect(ids).toContain('char_ignored_recent');
      expect(ids).not.toContain('char_ignored_old');
    });
  });

  describe('5. Falha de notificação não derruba a operação', () => {
    it('ignoreCovet ainda retorna sucesso se a notificação falhar', async () => {
      mockPrisma.characterCovet.findFirst.mockResolvedValue({
        id: 'covet_1',
        userId: 'user_coveter',
        updatedAt: new Date(),
        user: { id: 'user_coveter', name: 'Cobiçador', publicId: 'pub_coveter' },
        character: { id: 'char_1', name: 'Makima' },
        owner: { name: 'Dono', publicId: 'pub_owner' },
      });
      mockPrisma.user.findUnique.mockRejectedValueOnce(new Error('db down')).mockResolvedValue({
        id: 'user_coveter', name: 'Cobiçador', publicId: 'pub_coveter',
      });

      // createNotification usa getMutedTypes (user.findUnique); a falha é capturada no .catch
      const result = await covetService.ignoreCovet('user_owner', 'covet_1');
      expect(result.success).toBe(true);
    });
  });
});

