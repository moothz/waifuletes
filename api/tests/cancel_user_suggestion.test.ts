import { describe, it, expect, vi } from 'vitest';
import { SuggestionService } from '../src/services/SuggestionService.js';

function makeService(status: string | null, deletedCount = 1) {
  const mockPrisma: any = {
    characterSuggestion: {
      findFirst: vi.fn().mockResolvedValue(
        status ? { id: 'sug_1', userId: 'user_1', status } : null
      ),
      deleteMany: vi.fn().mockResolvedValue({ count: deletedCount }),
    },
  };
  const mockRedis: any = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    del: vi.fn().mockResolvedValue(1),
  };
  const svc = new SuggestionService(mockPrisma, mockRedis, {} as any);
  const deleteTelegramMessage = vi.fn().mockResolvedValue(true);
  (svc as any).telegramService = { deleteSuggestionMessage: deleteTelegramMessage };
  return { svc, mockPrisma, deleteTelegramMessage };
}

describe('SuggestionService.cancelUserSuggestion', () => {
  it('PENDING: apaga a sugestão atomicamente e a mensagem do Telegram', async () => {
    const { svc, mockPrisma, deleteTelegramMessage } = makeService('PENDING');

    const res = await svc.cancelUserSuggestion('user_1', 'sug_1');

    expect(res.success).toBe(true);
    expect(mockPrisma.characterSuggestion.findFirst).toHaveBeenCalledWith({
      where: { id: 'sug_1', userId: 'user_1' },
    });
    expect(mockPrisma.characterSuggestion.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sug_1', userId: 'user_1', status: 'PENDING' },
    });
    expect(deleteTelegramMessage).toHaveBeenCalledWith('sug_1', expect.anything());
  });

  it('corrida concorrente (avaliada entre leitura e delete): 400 e não apaga Telegram', async () => {
    const { svc, mockPrisma, deleteTelegramMessage } = makeService('PENDING', 0);

    await expect(svc.cancelUserSuggestion('user_1', 'sug_1')).rejects.toMatchObject({
      code: 'SUGGESTION_ALREADY_REVIEWED',
      statusCode: 400,
    });
    expect(mockPrisma.characterSuggestion.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sug_1', userId: 'user_1', status: 'PENDING' },
    });
    expect(deleteTelegramMessage).not.toHaveBeenCalled();
  });

  it('inexistente/alheia: 404 e nenhum delete', async () => {
    const { svc, mockPrisma, deleteTelegramMessage } = makeService(null);

    await expect(svc.cancelUserSuggestion('user_1', 'sug_1')).rejects.toMatchObject({
      code: 'SUGGESTION_NOT_FOUND',
      statusCode: 404,
    });
    expect(deleteTelegramMessage).not.toHaveBeenCalled();
    expect(mockPrisma.characterSuggestion.deleteMany).not.toHaveBeenCalled();
  });

  it.each(['APPROVED', 'REJECTED'])('%s: 400 e nenhum delete', async (status) => {
    const { svc, mockPrisma, deleteTelegramMessage } = makeService(status);

    await expect(svc.cancelUserSuggestion('user_1', 'sug_1')).rejects.toMatchObject({
      code: 'SUGGESTION_ALREADY_REVIEWED',
      statusCode: 400,
    });
    expect(deleteTelegramMessage).not.toHaveBeenCalled();
    expect(mockPrisma.characterSuggestion.deleteMany).not.toHaveBeenCalled();
  });
});
