import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import dotenv from 'dotenv';
import path from 'path';
import { PrismaClient, Rarity } from '@prisma/client';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

if (process.env.DATABASE_URL?.includes('postgres:5432')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('postgres:5432', '127.0.0.1:5433');
}
if (process.env.REDIS_URL?.includes('redis:6379')) {
  process.env.REDIS_URL = process.env.REDIS_URL.replace('redis:6379', '127.0.0.1:6380');
}

const SUFFIX = Date.now().toString(36);
const USER_ID = `test_restore_owner_${SUFFIX}`;
const CHAR_ID = `test_restore_char_${SUFFIX}`;

describe.skipIf(!process.env.DATABASE_URL)('restoreCharacter (feedback #209)', () => {
  const prisma = new PrismaClient();
  let restoreCharacter: typeof import('../scripts/restoreCharacter.js').restoreCharacter;

  const params = {
    characterId: CHAR_ID,
    userId: USER_ID,
    keys: 4,
    shares: 3,
    totalZinthos: 1378620,
    name: 'Restore Test',
    series: 'Testes',
    rarity: Rarity.RARE,
  } as const;

  beforeAll(async () => {
    ({ restoreCharacter } = await import('../scripts/restoreCharacter.js'));
    await prisma.user.create({ data: { id: USER_ID, name: 'Restore Owner', platform: 'WHATSAPP', kakera: 0 } });
  });

  afterAll(async () => {
    await prisma.characterInvestment.deleteMany({ where: { characterId: CHAR_ID } });
    await prisma.haremEntry.deleteMany({ where: { characterId: CHAR_ID } });
    await prisma.character.deleteMany({ where: { id: CHAR_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.$disconnect();
  });

  it('dry-run não escreve nada', async () => {
    await restoreCharacter(prisma, params, { dryRun: true });
    expect(await prisma.character.findUnique({ where: { id: CHAR_ID } })).toBeNull();
  });

  it('restaura character + harém (keys) + investimento (cotas) e é idempotente', async () => {
    await restoreCharacter(prisma, params);
    const char = await prisma.character.findUnique({ where: { id: CHAR_ID } });
    expect(char?.isActive).toBe(true);
    expect(char?.baseRarity).toBe(Rarity.RARE);
    expect((await prisma.haremEntry.findUnique({ where: { characterId: CHAR_ID } }))?.keys).toBe(4);
    expect(await prisma.characterInvestment.count({ where: { characterId: CHAR_ID } })).toBe(1);

    // Segunda execução: sem duplicata, valores mantidos.
    await restoreCharacter(prisma, params);
    expect(await prisma.character.count({ where: { id: CHAR_ID } })).toBe(1);
    expect(await prisma.haremEntry.count({ where: { characterId: CHAR_ID } })).toBe(1);
    expect(await prisma.characterInvestment.count({ where: { characterId: CHAR_ID } })).toBe(1);
    const inv = await prisma.characterInvestment.findUnique({
      where: { characterId_userId: { characterId: CHAR_ID, userId: USER_ID } },
    });
    expect(inv?.shares).toBe(3);
    expect(inv?.totalZinthos).toBe(1378620);
  });

  it('reativa personagem existente inativo', async () => {
    await prisma.character.update({ where: { id: CHAR_ID }, data: { isActive: false } });
    await restoreCharacter(prisma, params);
    expect((await prisma.character.findUnique({ where: { id: CHAR_ID } }))?.isActive).toBe(true);
  });
});
