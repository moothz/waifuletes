import { describe, it, expect } from 'vitest';

const WA = '5511999997777';

function fakePrisma() {
  const users = new Map([
    [
      WA,
      {
        id: WA,
        publicId: 'pub-delete-1',
        name: 'Tester',
        haremName: null,
        kakera: 1234,
        platform: 'WHATSAPP',
        harem: [{ characterId: 'c1' }, { characterId: 'c2' }],
      },
    ],
  ]);
  const groupAdmins = [{ userId: WA, groupId: 'g1' }];
  const claimDecrements: string[][] = [];
  const accountDeletions: any[] = [];
  const tx: any = {
    user: {
      findUnique: async ({ where }: any) => users.get(where.id) ?? null,
      delete: async ({ where }: any) => {
        users.delete(where.id);
        return {};
      },
    },
    groupAdmin: {
      deleteMany: async ({ where }: any) => {
        for (let i = groupAdmins.length - 1; i >= 0; i--) {
          if (groupAdmins[i].userId === where.userId) groupAdmins.splice(i, 1);
        }
        return {};
      },
    },
    accountDeletion: {
      create: async ({ data }: any) => {
        accountDeletions.push(data);
        return data;
      },
    },
    $executeRaw: async (_strings: TemplateStringsArray, ids: string[]) => {
      claimDecrements.push(ids);
      return ids.length;
    },
  };
  return {
    users,
    groupAdmins,
    claimDecrements,
    accountDeletions,
    prisma: { ...tx, $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as any,
  };
}

describe('UserDataService.deleteAccount', () => {
  it('divorcia todos os casados, grava auditoria e apaga o usuário', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    const db = fakePrisma();
    const result = await new UserDataService(db.prisma).deleteAccount(WA, 'self');
    expect(result).toEqual({ deleted: true, freedMarriages: 2, kakera: 1234, publicId: 'pub-delete-1' });
    expect(db.users.has(WA)).toBe(false);
    expect(db.claimDecrements).toEqual([['c1', 'c2']]);
    expect(db.groupAdmins).toEqual([]);
    expect(db.accountDeletions).toEqual([
      {
        userId: WA,
        publicId: 'pub-delete-1',
        name: 'Tester',
        haremName: null,
        kakera: 1234,
        freedMarriages: 2,
        characterIds: ['c1', 'c2'],
        source: 'self',
      },
    ]);
  });

  it('usuário inexistente não grava auditoria nem falha', async () => {
    const { UserDataService } = await import('../src/services/UserDataService.js');
    const db = fakePrisma();
    expect(await new UserDataService(db.prisma).deleteAccount('ninguem', 'admin')).toEqual({
      deleted: false,
      freedMarriages: 0,
      kakera: 0,
    });
    expect(db.accountDeletions).toEqual([]);
  });
});
