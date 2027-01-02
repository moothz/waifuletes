import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SuggestionService } from '../src/services/SuggestionService.js';

function makePrisma() {
  const state: any = {
    suggestion: null,
    character: null,
    compensationTx: null,
    reversalTx: null,
    haremEntry: null,
    userKakera: 0,
    updates: [] as any[],
    creates: [] as any[],
  };
  const tx: any = {
    character: { update: vi.fn(async (args: any) => { state.updates.push(['tx.character.update', args]); return { id: args.where.id }; }) },
    haremEntry: { create: vi.fn(async (args: any) => { state.creates.push(['tx.haremEntry.create', args]); state.haremEntry = args.data; return args.data; }) },
    soulmate: { create: vi.fn(async (args: any) => { state.creates.push(['tx.soulmate.create', args]); return args.data; }) },
    user: {
      findUnique: vi.fn(async () => ({ kakera: state.userKakera })),
      update: vi.fn(async (args: any) => {
        state.updates.push(['tx.user.update', args]);
        if (args.data.kakera?.decrement) state.userKakera -= args.data.kakera.decrement;
        return { id: args.where.id, kakera: state.userKakera };
      }),
    },
    kakeraTransaction: {
      findFirst: vi.fn(async () => state.reversalTx),
      create: vi.fn(async (args: any) => { state.creates.push(['tx.kakeraTransaction.create', args]); state.reversalTx = { id: 'reversal-1', ...args.data }; return args.data; }),
    },
  };
  const prisma: any = {
    characterSuggestion: {
      findUnique: vi.fn(async () => state.suggestion),
      update: vi.fn(async (args: any) => { state.updates.push(['suggestion.update', args]); return { id: args.where.id, ...args.data }; }),
    },
    character: {
      findUnique: vi.fn(async () => state.character),
      update: vi.fn(async (args: any) => { state.updates.push(['character.update', args]); return { id: args.where.id }; }),
    },
    kakeraTransaction: {
      findFirst: vi.fn(async () => state.compensationTx),
      create: vi.fn(),
    },
    haremEntry: {
      findUnique: vi.fn(async () => state.haremEntry),
      create: vi.fn(),
    },
    user: { findUnique: vi.fn(), update: vi.fn() },
    soulmate: { create: vi.fn() },
    wishlistEntry: { deleteMany: vi.fn() },
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  };
  return { prisma, tx, state };
}

function makeService(prisma: any) {
  const redis: any = { keys: vi.fn(async () => []), del: vi.fn(), get: vi.fn(), set: vi.fn(), mget: vi.fn(async () => []), mset: vi.fn() };
  const characterService: any = { updateCharacterScore: vi.fn(async () => {}) };
  return new SuggestionService(prisma, redis, characterService);
}

const deletedChar = { id: 'yuto-kido', name: 'Yuto Kido', series: 'Inazuma Eleven', baseRarity: 'EPIC', isActive: false, claimCount: 0, imageUrls: [] };

describe('restoreSuggestion (recusada → pendente)', () => {
  it('restaura REJECTED e limpa revisão', async () => {
    const { prisma, state } = makePrisma();
    state.suggestion = { id: 's1', status: 'REJECTED', rejectionReason: 'motivo', reviewedAt: new Date(), reviewedBy: 'admin' };
    const svc = makeService(prisma);
    const res = await svc.restoreSuggestion('s1');
    expect(res.success).toBe(true);
    expect(state.updates[0][1].data).toMatchObject({ status: 'PENDING', rejectionReason: null, reviewedAt: null, reviewedBy: null });
  });

  it('rejeita quem não está recusada', async () => {
    const { prisma, state } = makePrisma();
    state.suggestion = { id: 's1', status: 'PENDING' };
    await expect(makeService(prisma).restoreSuggestion('s1')).rejects.toMatchObject({ code: 'SUGGESTION_NOT_REJECTED' });
  });
});

describe('undoApprovedSuggestion', () => {
  it('restaura campos do snapshot e devolve para PENDING', async () => {
    const { prisma, state } = makePrisma();
    state.suggestion = {
      id: 's2', status: 'APPROVED', type: 'EDIT', characterId: 'char-1', userId: 'u1',
      undoSnapshot: { characterId: 'char-1', name: 'Antigo', series: 'Série Antiga', gender: 'FEMALE', description: 'desc antiga', personality: null, tags: ['tag-a'], rank: 42, baseRarity: 'RARE', imageUrls: ['old.png'], hasMarriagePhoto: false },
      character: { id: 'char-1', name: 'Novo', series: 'Nova', gender: 'MALE', description: 'desc nova', personality: 'x', tags: ['tag-b'], rank: 7, baseRarity: 'EPIC', imageUrls: ['new.png'] },
    };
    const res = await makeService(prisma).undoApprovedSuggestion('s2');
    expect(res.success).toBe(true);
    const charUpdate = state.updates.find((u: any) => u[0] === 'character.update');
    expect(charUpdate[1].data).toMatchObject({ name: 'Antigo', series: 'Série Antiga', gender: 'FEMALE', description: 'desc antiga', tags: ['tag-a'], rank: 42, baseRarity: 'RARE', imageUrls: ['old.png'] });
    const suggUpdate = state.updates.find((u: any) => u[0] === 'suggestion.update');
    expect(suggUpdate[1].data).toMatchObject({ status: 'PENDING', reviewedAt: null, reviewedBy: null });
  });

  it('sem snapshot: RARITY volta a currentRarity', async () => {
    const { prisma, state } = makePrisma();
    state.suggestion = {
      id: 's3', status: 'APPROVED', type: 'RARITY', characterId: 'char-1', currentRarity: 'COMMON', undoSnapshot: null,
      character: { id: 'char-1', baseRarity: 'LEGENDARY', imageUrls: [] },
    };
    await makeService(prisma).undoApprovedSuggestion('s3');
    const charUpdate = state.updates.find((u: any) => u[0] === 'character.update');
    expect(charUpdate[1].data).toMatchObject({ baseRarity: 'COMMON' });
  });

  it('DELETE_CHARACTER exige Restaurar, não Desfazer', async () => {
    const { prisma, state } = makePrisma();
    state.suggestion = { id: 's4', status: 'APPROVED', type: 'DELETE_CHARACTER', characterId: 'yuto-kido', character: deletedChar };
    await expect(makeService(prisma).undoApprovedSuggestion('s4')).rejects.toMatchObject({ code: 'USE_RESTORE' });
  });
});

describe('restoreDeletedSuggestion', () => {
  function seedWithCompensation(prismaState: any, userKakera: number) {
    prismaState.suggestion = { id: 'del-1', status: 'APPROVED', type: 'DELETE_CHARACTER', characterId: 'yuto-kido', character: deletedChar };
    prismaState.compensationTx = {
      id: 'comp-1', userId: 'owner-1',
      metadata: { source: 'report_removal_compensation', characterId: 'yuto-kido', characterName: 'Yuto Kido', compensation: 900000, keysAccumulated: 3, isSoulmate: true },
    };
    prismaState.userKakera = userKakera;
  }

  it('sem compensação: só reativa sem inflar claimCount', async () => {
    const { prisma, state } = makePrisma();
    state.suggestion = { id: 'del-2', status: 'APPROVED', type: 'DELETE_CHARACTER', characterId: 'yuto-kido', character: deletedChar };
    state.compensationTx = null;
    const res = await makeService(prisma).restoreDeletedSuggestion('del-2', { deductCompensation: true });
    expect(res.success).toBe(true);
    expect(res.data.restoredMarriage).toBeNull();
    expect(res.data.debited).toBe(0);
    expect(state.creates.filter((c: any) => c[0] === 'tx.haremEntry.create')).toHaveLength(0);
    const charUpdate = state.updates.find((u: any) => u[0] === 'tx.character.update');
    expect(charUpdate[1].data).toEqual({ isActive: true });
  });

  it('apenas restaurar: recria casamento com as chaves e mantém bonificação', async () => {
    const { prisma, state } = makePrisma();
    seedWithCompensation(state, 5000000);
    const res = await makeService(prisma).restoreDeletedSuggestion('del-1', { deductCompensation: false });
    expect(res.data.restoredMarriage).toMatchObject({ userId: 'owner-1', keys: 3, compensation: 900000 });
    expect(res.data.debited).toBe(0);
    const harem = state.creates.find((c: any) => c[0] === 'tx.haremEntry.create');
    expect(harem[1].data).toMatchObject({ userId: 'owner-1', characterId: 'yuto-kido', keys: 3 });
    expect(state.creates.some((c: any) => c[0] === 'tx.soulmate.create')).toBe(true);
    expect(state.creates.some((c: any) => c[0] === 'tx.kakeraTransaction.create')).toBe(false);
  });

  it('tirar bonificação com saldo insuficiente: debita só o saldo e limita a 0', async () => {
    const { prisma, state } = makePrisma();
    seedWithCompensation(state, 200000);
    const res = await makeService(prisma).restoreDeletedSuggestion('del-1', { deductCompensation: true });
    expect(res.data.debited).toBe(200000);
    expect(state.userKakera).toBe(0);
    const reversal = state.creates.find((c: any) => c[0] === 'tx.kakeraTransaction.create');
    expect(reversal[1].data).toMatchObject({ amount: -200000, metadata: { source: 'report_removal_compensation_reversal', compensation: 900000, debited: 200000, capped: true } });
  });

  it('tirar bonificação com saldo suficiente: debita o valor cheio', async () => {
    const { prisma, state } = makePrisma();
    seedWithCompensation(state, 2000000);
    const res = await makeService(prisma).restoreDeletedSuggestion('del-1', { deductCompensation: true });
    expect(res.data.debited).toBe(900000);
    expect(state.userKakera).toBe(1100000);
  });

  it('já restaurado (haremEntry existe) não duplica', async () => {
    const { prisma, state } = makePrisma();
    seedWithCompensation(state, 100);
    state.haremEntry = { id: 'he-1', userId: 'owner-1', characterId: 'yuto-kido' };
    await expect(makeService(prisma).restoreDeletedSuggestion('del-1', {})).rejects.toMatchObject({ code: 'ALREADY_RESTORED' });
  });
});

describe('Frontend /admin (botões Restaurar/Desfazer)', () => {
  const root = path.resolve(process.cwd(), 'public');
  const adminJs = fs.readFileSync(path.join(root, 'js/admin.js'), 'utf-8');
  const adminHtml = fs.readFileSync(path.join(root, 'admin.html'), 'utf-8');

  it('Recusadas ganham Restaurar; aprovadas ganham Desfazer / Restaurar personagem', () => {
    expect(adminJs).toContain("if (s.status === 'REJECTED')");
    expect(adminJs).toContain('restoreSuggestion');
    expect(adminJs).toContain('undoApprovedSuggestion');
    expect(adminJs).toContain("s.type === 'DELETE_CHARACTER' && char.isActive === false");
    expect(adminJs).toContain('openRestoreDeletedModal');
    expect(adminHtml).toContain('Restaurar e tirar bonificação');
  });

  it('modal de exclusão tem as duas opções e o HTML referencia o cachebuster novo', () => {
    expect(adminHtml).toContain('id="modal-restore-deleted"');
    expect(adminHtml).toContain('id="restore-deleted-only"');
    expect(adminHtml).toContain('id="restore-deleted-deduct"');
    expect(adminHtml).toContain('js/admin.js?v=20270102-suggestion-restore-undo');
  });

  it('handlers de restore/undo/restore-deleted enviam Authorization Bearer adminToken', () => {
    for (const fnName of ['async function restoreSuggestion', 'async function undoApprovedSuggestion', 'async function confirmRestoreDeleted']) {
      const start = adminJs.indexOf(fnName);
      expect(start, fnName).toBeGreaterThan(-1);
      const snippet = adminJs.slice(start, start + 700);
      expect(snippet, fnName).toContain("'Authorization': `Bearer ${adminToken}`");
    }
    const undoStart = adminJs.indexOf('async function undoApprovedSuggestion');
    expect(adminJs.slice(undoStart, undoStart + 400)).toContain('Api.showConfirm({');
  });
});
