import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

import { config } from '../src/config.js';
import { RollService } from '../src/services/RollService.js';

const createChar = (id: string) => ({
  id,
  numericId: parseInt(id.replace(/\D/g, '') || '1', 10),
  name: `Personagem ${id}`,
  series: 'Anime Series',
  description: 'Desc',
  gender: 'FEMALE' as const,
  baseRarity: 'COMMON' as const,
  isMythic: false,
  mythicCustomization: null,
  imageUrls: ['img.jpg'],
  tags: [],
  claimCount: 0,
  _count: { wishlists: 0 },
  haremEntries: [],
});

const chars = ['char_1', 'char_2', 'char_3', 'char_4', 'char_5'].map(createChar);
const charMap = new Map(chars.map((c) => [c.id, c]));

const makeMocks = (snapshotIds: string[] | null) => {
  const mockPrisma: any = {
    groupDisabledSeries: { findMany: vi.fn().mockResolvedValue([]) },
    wishlistEntry: { findMany: vi.fn().mockResolvedValue([]) },
    characterInvestment: { findMany: vi.fn().mockResolvedValue([]) },
    character: {
      findMany: vi.fn().mockResolvedValue(chars),
      findUnique: vi.fn().mockImplementation(({ where }: any) => Promise.resolve(charMap.get(where.id) || null)),
      update: vi.fn().mockResolvedValue({}),
    },
    haremEntry: {
      findUnique: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({ legendaryPityWeeks: 0 }),
      update: vi.fn().mockResolvedValue({}),
    },
    kakeraTransaction: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn().mockImplementation(async (cb: any) => (typeof cb === 'function' ? cb(mockPrisma) : cb)),
  };
  if (snapshotIds !== null) {
    mockPrisma.seasonSnapshotEntry = {
      findMany: vi.fn().mockResolvedValue(snapshotIds.map((characterId) => ({ characterId }))),
    };
  }
  const mockCooldown: any = {
    consumeRoll: vi.fn().mockResolvedValue({
      success: true,
      rollsState: { availableRolls: 10, maxRolls: 10, secondsToNext: 0, fullRechargeSeconds: 0, fullRechargeAt: null },
    }),
    refundRoll: vi.fn().mockResolvedValue(undefined),
    getUserRolls: vi.fn().mockResolvedValue({
      availableRolls: 10, maxRolls: 10, secondsToNext: 0, fullRechargeSeconds: 0, fullRechargeAt: null,
    }),
    canMarryDaily: vi.fn().mockResolvedValue({ allowed: true }),
    getWeeklyLegendaryCount: vi.fn().mockResolvedValue(0),
    setWeeklyLegendaryCount: vi.fn().mockResolvedValue(true),
    getWeeklyCycleInfo: vi.fn().mockReturnValue({ currentCycleStart: new Date() }),
    setClaimLock: vi.fn().mockResolvedValue(undefined),
  };
  const mockCharacterService: any = {
    getRandomImageUrl: vi.fn(() => 'img.jpg'),
    formatImageUrl: vi.fn((_id: string, u: string) => u),
  };
  return { mockPrisma, mockCooldown, mockCharacterService };
};

describe('RollService - Chamada de Outrora', () => {
  const originalStart = config.CHAMADA_OUTRORA_START_ISO;

  beforeEach(() => {
    vi.clearAllMocks();
    config.CHAMADA_OUTRORA_START_ISO = '';
  });

  afterEach(() => {
    config.CHAMADA_OUTRORA_START_ISO = originalStart;
  });

  it('sem buff configurado (default), roll segue normal e reporta inativo', async () => {
    const { mockPrisma, mockCooldown, mockCharacterService } = makeMocks(null);
    const svc = new RollService(mockPrisma, mockCooldown, mockCharacterService);
    await svc.loadPool();
    const res = await svc.roll({ userId: 'u_chamada_off', groupId: 'g_chamada_off' });
    expect(res.success).toBe(true);
    expect(res.data?.chamadaOutrora.active).toBe(false);
    expect(res.data?.chamadaOutrora.percent).toBe(0);
  });

  it('buff ativo sem delegate de snapshot não quebra o roll', async () => {
    config.CHAMADA_OUTRORA_START_ISO = new Date(Date.now() - 86_400_000).toISOString();
    const { mockPrisma, mockCooldown, mockCharacterService } = makeMocks(null);
    const svc = new RollService(mockPrisma, mockCooldown, mockCharacterService);
    await svc.loadPool();
    const res = await svc.roll({ userId: 'u_chamada_nosnap', groupId: 'g_chamada_nosnap' });
    expect(res.success).toBe(true);
    expect(res.data?.chamadaOutrora.active).toBe(true);
    expect(res.data?.chamadaOutrora.percent).toBe(1500);
    expect(res.data?.chamadaOutrora.snapshotCount).toBe(0);
  });

  it('personagem do snapshot domina o sorteio no pico (+1500%)', async () => {
    config.CHAMADA_OUTRORA_START_ISO = new Date(Date.now() - 86_400_000).toISOString();
    const { mockPrisma, mockCooldown, mockCharacterService } = makeMocks(['char_5']);
    const svc = new RollService(mockPrisma, mockCooldown, mockCharacterService);
    await svc.loadPool();

    let hits = 0;
    const rolls = 30;
    for (let i = 0; i < rolls; i++) {
      const res = await svc.roll({ userId: 'u_chamada_peak', groupId: 'g_chamada_peak' });
      expect(res.success).toBe(true);
      if (res.data?.character.id === 'char_5') hits++;
    }
    // Peso esperado: 1600 (snapshot) vs 4×100 (demais) → ~80% de char_5.
    // Sem buff seria 20% (≈6/30); ≥18 só é plausível com o multiplicador.
    expect(hits).toBeGreaterThanOrEqual(18);
  });
});
