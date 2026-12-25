import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SuggestionService } from '../src/services/SuggestionService.js';
import { config } from '../src/config.js';

const DELAY = 600_000; // 10 min

describe('⏱️ Delay da avaliação automática de IA de sugestões', () => {
  let service: SuggestionService;
  let mockPrisma: any;
  let mockRedis: any;
  let mockCharacterService: any;
  let evaluate: ReturnType<typeof vi.fn>;
  const originalDelay = (config as any).SUGGESTION_AI_EVALUATION_DELAY_MS;

  const pendingRarity = (overrides: Record<string, unknown> = {}) => ({
    id: 'sug_delay_1',
    type: 'RARITY',
    suggestedRarity: 'EPIC',
    status: 'PENDING',
    createdAt: new Date(),
    ...overrides,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
    (config as any).SUGGESTION_AI_EVALUATION_DELAY_MS = DELAY;

    mockPrisma = {
      characterSuggestion: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        deleteMany: vi.fn(),
        delete: vi.fn(),
      },
    };
    mockRedis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
      mget: vi.fn().mockResolvedValue([]),
    };
    mockCharacterService = { findCharacter: vi.fn() };
    evaluate = vi.fn().mockResolvedValue({ structured: { agreesWithUser: true } });

    service = new SuggestionService(mockPrisma, mockRedis, mockCharacterService);
    (service as any).getOrEvaluateAiAdvisor = evaluate;
    (service as any).telegramService = {
      deleteSuggestionMessage: vi.fn().mockResolvedValue(true),
    };
  });

  afterEach(() => {
    (config as any).SUGGESTION_AI_EVALUATION_DELAY_MS = originalDelay;
    vi.useRealTimers();
  });

  it('não avalia antes de 10 min e avalia ao completar o delay', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(pendingRarity());

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(evaluate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledWith('sug_delay_1', false);
  });

  it('não avalia se a sugestão já não está PENDING ao disparar', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(pendingRarity({ status: 'APPROVED' }));

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(evaluate).not.toHaveBeenCalled();
  });

  it('não avalia se a sugestão foi removida (cancelada) ao disparar', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(null);

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(evaluate).not.toHaveBeenCalled();
  });

  it('não avalia tipo sem raridade', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(
      pendingRarity({ type: 'IMAGE', suggestedRarity: null })
    );

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(evaluate).not.toHaveBeenCalled();
  });

  it('avalia EDIT com raridade sugerida após o delay', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(
      pendingRarity({ type: 'EDIT', suggestedRarity: 'RARE' })
    );

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('cancelUserSuggestion limpa o timer pendente', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(pendingRarity());
    mockPrisma.characterSuggestion.findFirst.mockResolvedValue({ id: 'sug_delay_1', status: 'PENDING' });
    mockPrisma.characterSuggestion.deleteMany.mockResolvedValue({ count: 1 });

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await service.cancelUserSuggestion('user_1', 'sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY * 2);

    expect(evaluate).not.toHaveBeenCalled();
  });

  it('delay 0 avalia imediatamente (sem timer)', async () => {
    (config as any).SUGGESTION_AI_EVALUATION_DELAY_MS = 0;
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(pendingRarity());

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.runAllTimersAsync();

    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('sugestão já com idade acima do delay não é adiada de novo', async () => {
    mockPrisma.characterSuggestion.findUnique.mockResolvedValue(
      pendingRarity({ createdAt: new Date(Date.now() - DELAY - 60_000) })
    );

    service.triggerBackgroundAiEvaluation('sug_delay_1');
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});
