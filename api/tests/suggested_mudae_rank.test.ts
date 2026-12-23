import { describe, it, expect, vi } from 'vitest';
import { stripMudaeRankTags } from '../src/services/CharacterService.js';
import { parseSuggestedRank } from '../src/services/SuggestionService.js';

const BASE_CHAR = {
  id: 'char_1',
  name: 'Rem',
  series: 'Re:Zero',
  gender: 'FEMALE',
  baseRarity: 'EPIC',
  description: 'Empregada demônio',
  tags: ['anime', 'maid', 'mudae-rank:9293'],
  rank: 9293,
  imageUrls: ['chars/rem.jpg'],
};

function makeSubmitMocks(charOverrides: Record<string, any> = {}) {
  let createdData: any = null;
  const mockPrisma: any = {
    user: { findFirst: vi.fn().mockResolvedValue({ id: 'user_1', name: 'Tester' }) },
    characterSuggestion: {
      create: vi.fn().mockImplementation(async ({ data }: any) => {
        createdData = data;
        return { id: 'sug_rank_1', ...data, character: {} };
      }),
    },
    haremEntry: { findUnique: vi.fn().mockResolvedValue(null) },
    soulmate: { findFirst: vi.fn().mockResolvedValue(null) },
    kakeraTransaction: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  const mockRedis: any = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    del: vi.fn().mockResolvedValue(1),
    keys: vi.fn().mockResolvedValue([]),
  };
  const mockCharacterService: any = {
    findCharacter: vi.fn().mockResolvedValue({ ...BASE_CHAR, ...charOverrides }),
    getRandomImageUrl: () => 'default.png',
    formatImageUrl: (id: string, img: string) => img,
    updateCharacterScore: vi.fn().mockResolvedValue(undefined),
  };
  return { mockPrisma, mockRedis, mockCharacterService, getCreated: () => createdData };
}

async function makeService(mocks: ReturnType<typeof makeSubmitMocks>) {
  const { SuggestionService } = await import('../src/services/SuggestionService.js');
  const svc = new SuggestionService(mocks.mockPrisma, mocks.mockRedis, mocks.mockCharacterService);
  (svc as any).telegramService = { notifySuggestion: vi.fn().mockResolvedValue(undefined) };
  (svc as any).notificationService = {
    notifyCharacterModification: vi.fn().mockResolvedValue(undefined),
    notifySuggestionReview: vi.fn().mockResolvedValue(undefined),
  };
  return svc;
}

describe('🌐 Sugestão de rank do Mudae (dados gerais)', () => {
  it('stripMudaeRankTags remove só as tags derivadas, case-insensitive', () => {
    expect(stripMudaeRankTags(['anime', 'mudae-rank:9293', 'MUDAE-RANK:1', 'maid'])).toEqual(['anime', 'maid']);
    expect(stripMudaeRankTags(null)).toEqual([]);
    expect(stripMudaeRankTags(undefined)).toEqual([]);
  });

  it('parseSuggestedRank aceita inteiro positivo e descarta vazio/inválido', () => {
    expect(parseSuggestedRank('9293')).toBe(9293);
    expect(parseSuggestedRank(42)).toBe(42);
    expect(parseSuggestedRank('')).toBeUndefined();
    expect(parseSuggestedRank(null)).toBeUndefined();
    expect(parseSuggestedRank('abc')).toBeUndefined();
    expect(parseSuggestedRank('0')).toBeUndefined();
    expect(parseSuggestedRank('-5')).toBeUndefined();
  });

  it('aceita sugestão só de rank e descarta tag mudae-rank forjada pelo usuário', async () => {
    const mocks = makeSubmitMocks();
    const svc = await makeService(mocks);
    await svc.submitEditSuggestion('user_1', 'char_1', {
      suggestedName: 'Rem',
      suggestedSeries: 'Re:Zero',
      suggestedGender: 'FEMALE',
      suggestedRarity: 'EPIC',
      suggestedDescription: 'Empregada demônio',
      suggestedTags: ['anime', 'maid', 'mudae-rank:1'],
      suggestedRank: 5000,
      reason: 'Rank correto conferido no Mudae',
    });
    const created = mocks.getCreated();
    expect(created).not.toBeNull();
    expect(created.suggestedRank).toBe(5000);
    expect(created.suggestedTags).toEqual(['anime', 'maid']);
  });

  it('rejeita rank inválido (0, negativo, decimal)', async () => {
    for (const bad of [0, -3, 1.5]) {
      const mocks = makeSubmitMocks();
      const svc = await makeService(mocks);
      await expect(
        svc.submitEditSuggestion('user_1', 'char_1', {
          suggestedRank: bad as any,
          reason: 'Rank inválido de teste',
        })
      ).rejects.toThrow('O rank do Mudae deve ser um número inteiro positivo');
    }
  });

  it('rank igual ao atual não conta como alteração (NO_CHANGES)', async () => {
    const mocks = makeSubmitMocks();
    const svc = await makeService(mocks);
    await expect(
      svc.submitEditSuggestion('user_1', 'char_1', {
        suggestedName: 'Rem',
        suggestedSeries: 'Re:Zero',
        suggestedGender: 'FEMALE',
        suggestedRarity: 'EPIC',
        suggestedDescription: 'Empregada demônio',
        suggestedTags: ['anime', 'maid'],
        suggestedRank: 9293,
        reason: 'Mesmos dados do personagem',
      })
    ).rejects.toThrow('Nenhuma alteração foi sugerida');
  });

  it('aprovação só de rank atualiza Character.rank e sincroniza a tag derivada sem duplicar', async () => {
    const mocks = makeSubmitMocks();
    let updatedData: any = null;
    mocks.mockPrisma.characterSuggestion.findUnique = vi.fn().mockResolvedValue({
      id: 'sug_rank_1',
      type: 'EDIT',
      status: 'PENDING',
      userId: 'user_1',
      suggestedName: null,
      suggestedSeries: null,
      suggestedGender: null,
      suggestedDescription: null,
      suggestedRarity: null,
      suggestedTags: ['anime', 'maid'],
      suggestedRank: 5000,
      character: { ...BASE_CHAR },
    });
    mocks.mockPrisma.characterSuggestion.update = vi.fn().mockResolvedValue({});
    mocks.mockPrisma.character = {
      update: vi.fn().mockImplementation(async ({ data }: any) => {
        updatedData = data;
        return { id: 'char_1', ...data };
      }),
    };
    const svc = await makeService(mocks);
    const result = await svc.approveSuggestion('sug_rank_1', 'admin');
    expect(result.success).toBe(true);
    expect(updatedData.rank).toBe(5000);
    expect(updatedData.tags).toEqual(['anime', 'maid', 'mudae-rank:5000']);
  });

  it('aprovação de tags preserva a tag derivada do rank vigente', async () => {
    const mocks = makeSubmitMocks();
    let updatedData: any = null;
    mocks.mockPrisma.characterSuggestion.findUnique = vi.fn().mockResolvedValue({
      id: 'sug_tags_1',
      type: 'EDIT',
      status: 'PENDING',
      userId: 'user_1',
      suggestedName: null,
      suggestedSeries: null,
      suggestedGender: null,
      suggestedDescription: null,
      suggestedRarity: null,
      suggestedTags: ['anime', 'waifu'],
      suggestedRank: null,
      character: { ...BASE_CHAR },
    });
    mocks.mockPrisma.characterSuggestion.update = vi.fn().mockResolvedValue({});
    mocks.mockPrisma.character = {
      update: vi.fn().mockImplementation(async ({ data }: any) => {
        updatedData = data;
        return { id: 'char_1', ...data };
      }),
    };
    const svc = await makeService(mocks);
    await svc.approveSuggestion('sug_tags_1', 'admin');
    expect(updatedData.tags).toEqual(['anime', 'waifu', 'mudae-rank:9293']);
  });
});
