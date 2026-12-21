import { describe, it, expect, vi } from 'vitest';
import { CovetService } from '../src/services/CovetService.js';

function makeService(covets: Array<{ characterId: string; status: string }>) {
  const mockPrisma: any = {
    characterCovet: {
      findMany: vi.fn(async () => covets),
    },
  };
  return { service: new CovetService(mockPrisma, {} as any), mockPrisma };
}

describe('CovetService.getHaremCovetCounts — contagem de SEEN', () => {
  it('separa PENDING (unseen), SEEN (seen) e IGNORED fora de ambos', async () => {
    const { service, mockPrisma } = makeService([
      { characterId: 'char-a', status: 'PENDING' },
      { characterId: 'char-a', status: 'PENDING' },
      { characterId: 'char-a', status: 'SEEN' },
      { characterId: 'char-a', status: 'IGNORED' },
      { characterId: 'char-b', status: 'IGNORED' },
    ]);

    const map = await service.getHaremCovetCounts('owner-1');

    expect(mockPrisma.characterCovet.findMany).toHaveBeenCalledWith({
      where: { ownerId: 'owner-1' },
      select: { characterId: true, status: true },
    });
    expect(map['char-a']).toEqual({ unseen: 2, seen: 1, active: 3, total: 4 });
    expect(map['char-b']).toEqual({ unseen: 0, seen: 0, active: 0, total: 1 });
  });

  it('dono sem cobiças devolve mapa vazio', async () => {
    const { service } = makeService([]);
    await expect(service.getHaremCovetCounts('owner-1')).resolves.toEqual({});
  });
});
