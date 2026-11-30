import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DivorceService } from '../src/services/DivorceService.js';
import { SuggestionService } from '../src/services/SuggestionService.js';
import { calculateDivorceRefund } from '../src/utils/rarityCalculator.js';
import { config } from '../src/config.js';

/**
 * Regra de negócio: quando o admin aprova uma denúncia de remoção (DELETE_CHARACTER),
 * quem era casado com o personagem perde ele e recebe 20x o valor cheio do divórcio.
 * Se foi o próprio dono quem denunciou, recebe 30x.
 */
describe('🔞 Compensação por denúncia de remoção aprovada', () => {
  let calls: any[];
  let haremEntry: any;
  let investments: any[];

  function buildMockPrisma(): any {
    const tx: any = {
      haremEntry: {
        delete: async (args: any) => {
          calls.push({ op: 'harem.delete', ...args });
          return { id: 'harem_1' };
        },
      },
      characterInvestment: {
        delete: async (args: any) => {
          calls.push({ op: 'investment.delete', ...args });
          return { id: args.where.id };
        },
      },
      soulmate: {
        deleteMany: async () => ({ count: 0 }),
      },
      user: {
        update: async (args: any) => {
          calls.push({ op: 'user.update', ...args });
          return { kakera: 1000 + args.data.kakera.increment };
        },
      },
      kakeraTransaction: {
        create: async (args: any) => {
          calls.push({ op: 'tx.create', ...args });
          return {};
        },
      },
      marketListing: {
        findMany: async () => [],
        updateMany: async () => ({ count: 0 }),
      },
      $executeRaw: async () => {
        calls.push({ op: 'claimCount.decrement' });
        return 1;
      },
    };

    return {
      $transaction: async (cb: any) => cb(tx),
      $queryRaw: async () => [{ count: BigInt(0) }],
      haremEntry: {
        findUnique: async () => haremEntry,
      },
      characterInvestment: {
        findMany: async () => investments,
      },
      soulmate: {
        findUnique: async () => null,
      },
      character: {
        count: async () => 100,
        update: async (args: any) => {
          calls.push({ op: 'character.update', ...args });
          return {};
        },
      },
      user: {
        aggregate: async () => ({ _sum: { kakera: 1 } }),
      },
    };
  }

  beforeEach(() => {
    calls = [];
    investments = [];
    haremEntry = {
      id: 'harem_1',
      userId: 'owner1',
      characterId: 'char_x',
      keys: 2,
      character: {
        id: 'char_x',
        name: 'Personagem X',
        baseRarity: 'RARE',
        rarityRank: 1,
      },
    };
  });

  function expectedDivorceValue(): number {
    // rarityRank 1 de 100 → multiplicador de rank máximo; inflação 1.0 (circulação baixa no mock)
    const service = new DivorceService(buildMockPrisma());
    return service
      .getCharacterRarityRankAndTotal(haremEntry.character)
      .then(({ multiplier }) =>
        calculateDivorceRefund(haremEntry.character.baseRarity as any, 2, {
          isSoulmate: false,
          inflationMultiplier: 1.0,
          dailyDivorceRate: 1.0,
          rankMultiplier: multiplier,
          payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
        }).fullNetKakera
      ) as any;
  }

  it('paga 20x o divórcio cheio quando outra pessoa denunciou e tira o personagem do harém', async () => {
    const service = new DivorceService(buildMockPrisma());
    const base = await expectedDivorceValue();

    const res = await service.compensateReportRemoval('char_x', 'reporter_other');

    expect(config.REPORT_REMOVAL_COMPENSATION_MULTIPLIER).toBe(20);
    expect(res).not.toBeNull();
    expect(res!.selfReported).toBe(false);
    expect(res!.compensationMultiplier).toBe(20);
    expect(res!.divorceValue).toBe(base);
    expect(res!.compensation).toBe(base * 20);

    expect(calls.find((c) => c.op === 'harem.delete')?.where).toEqual({ id: 'harem_1' });
    expect(calls.some((c) => c.op === 'claimCount.decrement')).toBe(true);
    const credit = calls.find((c) => c.op === 'user.update');
    expect(credit.where).toEqual({ id: 'owner1' });
    expect(credit.data.kakera.increment).toBe(base * 20);
    const txRow = calls.find((c) => c.op === 'tx.create');
    expect(txRow.data.reason).toBe('ADMIN_GRANT');
    expect(txRow.data.metadata.source).toBe('report_removal_compensation');
  });

  it('paga 30x quando o próprio dono denunciou', async () => {
    const service = new DivorceService(buildMockPrisma());
    const base = await expectedDivorceValue();

    const res = await service.compensateReportRemoval('char_x', 'owner1');

    expect(config.REPORT_REMOVAL_SELF_COMPENSATION_MULTIPLIER).toBe(30);
    expect(res!.selfReported).toBe(true);
    expect(res!.compensationMultiplier).toBe(30);
    expect(res!.compensation).toBe(base * 30);
  });

  it('Épico e Lendário usam 15x (20x na autodenúncia)', async () => {
    haremEntry.character.baseRarity = 'EPIC';
    const base = await expectedDivorceValue();

    const other = await new DivorceService(buildMockPrisma()).compensateReportRemoval('char_x', 'reporter_other');
    expect(other!.compensationMultiplier).toBe(15);
    expect(other!.compensation).toBe(base * 15);

    haremEntry.character.baseRarity = 'LEGENDARY';
    const self = await new DivorceService(buildMockPrisma()).compensateReportRemoval('char_x', 'owner1');
    expect(self!.compensationMultiplier).toBe(20);
  });

  it('não paga nada se ninguém for casado com o personagem', async () => {
    haremEntry = null;
    const service = new DivorceService(buildMockPrisma());

    const res = await service.compensateReportRemoval('char_x', 'owner1');

    expect(res).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('aprovação da denúncia compensa antes de desativar o personagem', async () => {
    const prisma = buildMockPrisma();
    prisma.characterSuggestion = {
      findUnique: async () => ({
        id: 'sug_1',
        type: 'DELETE_CHARACTER',
        status: 'PENDING',
        characterId: 'char_x',
        userId: 'owner1',
        character: { id: 'char_x', name: 'Personagem X' },
      }),
      update: async (args: any) => ({ id: 'sug_1', ...args.data }),
    };
    prisma.userNotification = { create: async () => ({}) };
    prisma.user.findUnique = async () => ({ mutedNotificationTypes: [] });
    const redis: any = { keys: async () => [], del: async () => 0, get: async () => null, set: async () => 'OK' };
    const service = new SuggestionService(prisma, redis, {} as any);
    const spy = vi.spyOn(DivorceService.prototype, 'compensateReportRemoval');

    const res = await service.approveSuggestion('sug_1', 'admin');

    expect(spy).toHaveBeenCalledWith('char_x', 'owner1');
    const deleteIdx = calls.findIndex((c) => c.op === 'harem.delete');
    const deactivateIdx = calls.findIndex((c) => c.op === 'character.update');
    expect(deleteIdx).toBeGreaterThanOrEqual(0);
    expect(deactivateIdx).toBeGreaterThan(deleteIdx);
    expect(res.data.message).toContain('30x');
    spy.mockRestore();
  });

  it('reembolsa cotas compradas com +5% de bônus (inclusive quando dono e terceiros investiram)', async () => {
    investments = [
      {
        id: 'inv_owner',
        userId: 'owner1',
        characterId: 'char_x',
        shares: 2,
        totalZinthos: 100000,
        character: { id: 'char_x', name: 'Personagem X' },
      },
      {
        id: 'inv_other',
        userId: 'investor2',
        characterId: 'char_x',
        shares: 3,
        totalZinthos: 200000,
        character: { id: 'char_x', name: 'Personagem X' },
      },
    ];

    const prisma = buildMockPrisma();
    prisma.characterSuggestion = {
      findUnique: async () => ({
        id: 'sug_2',
        type: 'DELETE_CHARACTER',
        status: 'PENDING',
        characterId: 'char_x',
        userId: 'reporter_other',
        character: { id: 'char_x', name: 'Personagem X' },
      }),
      update: async (args: any) => ({ id: 'sug_2', ...args.data }),
    };
    const notifications: any[] = [];
    prisma.userNotification = {
      create: async (args: any) => {
        notifications.push(args.data);
        return {};
      },
    };
    prisma.user.findUnique = async () => ({ mutedNotificationTypes: [] });
    const redis: any = { keys: async () => [], del: async () => 0, get: async () => null, set: async () => 'OK' };
    const service = new SuggestionService(prisma, redis, {} as any);

    const res = await service.approveSuggestion('sug_2', 'admin');

    expect(config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE).toBe(1.05);
    const invDeletes = calls.filter((c) => c.op === 'investment.delete');
    expect(invDeletes.map((c) => c.where.id)).toEqual(['inv_owner', 'inv_other']);

    const refundTxs = calls.filter(
      (c) => c.op === 'tx.create' && c.data.reason === 'MARKET_REFUND'
    );
    expect(refundTxs).toHaveLength(2);
    expect(refundTxs[0].data.userId).toBe('owner1');
    expect(refundTxs[0].data.amount).toBe(105000);
    expect(refundTxs[1].data.userId).toBe('investor2');
    expect(refundTxs[1].data.amount).toBe(210000);

    // Dono recebe TANTO a compensação do divórcio QUANTO o reembolso das cotas
    const ownerCredits = calls.filter((c) => c.op === 'user.update' && c.where.id === 'owner1');
    expect(ownerCredits).toHaveLength(2);
    expect(res.data.message).toContain('2 investidor(es) de cotas reembolsado(s) com 315000');
  });

  it('reembolsa cotas com +5% mesmo quando personagem removido está solteiro', async () => {
    haremEntry = null;
    investments = [
      {
        id: 'inv_single',
        userId: 'investor3',
        characterId: 'char_x',
        shares: 1,
        totalZinthos: 50000,
        character: { id: 'char_x', name: 'Personagem X' },
      },
    ];
    const service = new DivorceService(buildMockPrisma());

    const comp = await service.compensateReportRemoval('char_x', 'reporter_other');
    const refs = await service.refundReportRemovalInvestments('char_x');

    expect(comp).toBeNull();
    expect(refs).toHaveLength(1);
    expect(refs[0].refundAmount).toBe(52500);
    expect(refs[0].bonusAmount).toBe(2500);
  });
});
