import { describe, it, expect, vi } from 'vitest';
import { Rarity } from '@prisma/client';
import { DivorceService } from '../src/services/DivorceService.js';
import { CharacterService } from '../src/services/CharacterService.js';
import { MarketInvestmentService } from '../src/services/MarketInvestmentService.js';
import { calculateRankMultiplier } from '../src/utils/rarityCalculator.js';

/**
 * Feedback #218: a ficha mostrava ~615.923 e a confirmação de divórcio
 * 194.579 para o mesmo personagem (1 chave, 1º do dia). Causa: o preview
 * usava `rarity_rank` pré-computado obsoleto (4480/4492 → 1,0x) e inflação
 * de fonte distinta; a referência ordenava ao vivo (rank Mudae 889 →
 * posição ~831 de 1000 lendários).
 *
 * Fixture: rank 889, popularityScore 123, 830 lendários melhores,
 * total 1000, `rarityRank` obsoleto 4480. Preview (1 chave, #1 do dia)
 * e referência (1 chave, 100%) devem dar o MESMO valor com a mesma
 * inflação (1.34, fonte `getMacroStats`).
 */
const CHARACTER = {
  id: 'barbara-pegg',
  name: 'Barbara Pegg',
  series: 'Test Series',
  baseRarity: Rarity.LEGENDARY,
  isMythic: false,
  isActive: true,
  rank: 889,
  popularityScore: 123,
  claimCount: 0,
  rarityRank: 4480, // obsoleto: ignorado a partir do fix
} as const;

const INFLATION = 1.34;
const TOTAL_LEGENDARY = 1000;
const BETTER_COUNT = 830; // posição viva = 831

function buildPrisma(): any {
  return {
    haremEntry: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'harem_1',
        userId: 'owner1',
        characterId: CHARACTER.id,
        keys: 1,
        isLocked: false,
        collection: null,
        character: { ...CHARACTER },
      }),
    },
    soulmate: { findUnique: vi.fn().mockResolvedValue(null) },
    character: {
      count: vi.fn().mockImplementation(async (args: any) =>
        args?.where?.OR ? BETTER_COUNT : TOTAL_LEGENDARY
      ),
    },
    $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('kakera_transactions')) return [{ count: BigInt(0) }];
      if (sql.includes('FROM characters')) return [{ count: BigInt(BETTER_COUNT) }];
      return [{ count: BigInt(0) }];
    }),
  };
}

describe('💔 Paridade preview × referência de divórcio (feedback #218)', () => {
  it('preview (1 chave, #1 do dia) == referência (1 chave, 100%) com inflação igual', async () => {
    const prisma = buildPrisma();
    const marketService = {
      getMacroStats: vi.fn().mockResolvedValue({ inflationMultiplier: INFLATION }),
    } as any;
    const divorceService = new DivorceService(prisma, marketService, undefined);

    const preview = await divorceService.previewDivorce('owner1', CHARACTER.id);
    expect(preview.rarityPosition).toBe(BETTER_COUNT + 1);
    expect(preview.rarityTotal).toBe(TOTAL_LEGENDARY);
    expect(preview.rankMultiplier).toBe(calculateRankMultiplier(BETTER_COUNT + 1, TOTAL_LEGENDARY));
    expect(preview.inflationMultiplier).toBe(INFLATION);
    expect(preview.refundRate).toBe(1.0);
    expect(preview.dailyDivorceCount).toBe(0);

    const characterService = new CharacterService(prisma, undefined as any);
    const reference = await characterService.getReferenceDivorcePrice({ ...CHARACTER }, INFLATION);

    expect(reference).not.toBeNull();
    expect(preview.refundedKakera).toBe(reference);
    // Sanidade: sem o fix, `rarityRank` 4480/1000 daria 1,0x e o preview
    // ficaria bem abaixo da referência ao vivo.
    expect(preview.rankMultiplier).toBeGreaterThan(1.0);
  });

  it('MarketInvestmentService.getCharacterRankMultiplier também ignora rarityRank', async () => {
    const prisma = buildPrisma();
    const service = new MarketInvestmentService(prisma, {} as any, undefined);
    const res = await service.getCharacterRankMultiplier({ ...CHARACTER }, TOTAL_LEGENDARY);
    expect(res.position).toBe(BETTER_COUNT + 1);
    expect(res.total).toBe(TOTAL_LEGENDARY);
    expect(res.rankMultiplier).toBe(calculateRankMultiplier(BETTER_COUNT + 1, TOTAL_LEGENDARY));
  });

  it('personagem sem rank Mudae (rank: null/undefined) usa o ramo NULLS LAST sem falhar', async () => {
    const queries: string[] = [];
    const prisma: any = {
      $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        queries.push(strings.join(' '));
        return [{ count: BigInt(950) }];
      }),
      character: { count: vi.fn().mockResolvedValue(TOTAL_LEGENDARY) },
    };
    const service = new MarketInvestmentService(prisma, {} as any, undefined);
    const res = await service.getCharacterRankMultiplier(
      { ...CHARACTER, rank: undefined },
      TOTAL_LEGENDARY
    );
    expect(res.position).toBe(951);
    expect(res.total).toBe(TOTAL_LEGENDARY);
    expect(queries[0]).toContain('rank IS NOT NULL');
    expect(queries[0]).not.toContain('rank <');
  });
});
