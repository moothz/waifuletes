import { describe, it, expect, vi } from 'vitest';
import { CollectionService } from '../src/services/CollectionService.js';
import { DomainError } from '../src/errors/DomainError.js';

describe('CollectionService.addCharacterToCollection — já na mesma coleção (feedback #113)', () => {
  function makeService(haremEntry: any) {
    const mockPrisma: any = {
      userCollection: {
        findFirst: vi.fn().mockResolvedValue({ id: 'col_1', name: 'Isekai' }),
      },
      haremEntry: {
        findUnique: vi.fn().mockResolvedValue(haremEntry),
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ ...haremEntry, collectionId: 'col_1' }),
      },
    };
    return { service: new CollectionService(mockPrisma, null as any), mockPrisma };
  }

  it('rejeita com 409 ALREADY_IN_COLLECTION quando já está na mesma coleção, sem update', async () => {
    const { service, mockPrisma } = makeService({
      id: 'entry_1',
      userId: 'user_1',
      characterId: 'char_1',
      collectionId: 'col_1',
      character: { id: 'char_1', name: 'Teste Waifu', isMythic: false },
    });

    await expect(service.addCharacterToCollection('user_1', 'col_1', 'char_1')).rejects.toMatchObject({
      code: 'ALREADY_IN_COLLECTION',
      statusCode: 409,
    });
    await expect(service.addCharacterToCollection('user_1', 'col_1', 'char_1')).rejects.toThrow(DomainError);
    expect(mockPrisma.haremEntry.update).not.toHaveBeenCalled();
  });

  it('permite mover de outra coleção para a alvo', async () => {
    const { service, mockPrisma } = makeService({
      id: 'entry_1',
      userId: 'user_1',
      characterId: 'char_1',
      collectionId: 'col_outra',
      character: { id: 'char_1', name: 'Teste Waifu', isMythic: false },
    });

    const result = await service.addCharacterToCollection('user_1', 'col_1', 'char_1');

    expect(result.success).toBe(true);
    expect(result.collection).toEqual({ id: 'col_1', name: 'Isekai' });
    expect(mockPrisma.haremEntry.update).toHaveBeenCalledWith({
      where: { id: 'entry_1' },
      // Trocar de pasta reseta destaque e ordem manual da pasta anterior
      data: { collectionId: 'col_1', isHighlighted: false, collectionOrder: 0 },
    });
  });

  it('permite adicionar a partir do harém geral (collectionId null)', async () => {
    const { service, mockPrisma } = makeService({
      id: 'entry_1',
      userId: 'user_1',
      characterId: 'char_1',
      collectionId: null,
      character: { id: 'char_1', name: 'Teste Waifu', isMythic: false },
    });

    const result = await service.addCharacterToCollection('user_1', 'col_1', 'char_1');

    expect(result.success).toBe(true);
    expect(mockPrisma.haremEntry.update).toHaveBeenCalledTimes(1);
  });
});
