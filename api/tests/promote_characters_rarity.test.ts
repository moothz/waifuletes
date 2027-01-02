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
const CHAR_A = `test_promote_a_${SUFFIX}`;
const CHAR_B = `test_promote_b_${SUFFIX}`;

describe.skipIf(!process.env.DATABASE_URL)('promoteCharactersRarity (feedback #217)', () => {
  const prisma = new PrismaClient();
  let promoteCharactersRarity: typeof import('../scripts/promoteCharactersRarity.js').promoteCharactersRarity;

  beforeAll(async () => {
    ({ promoteCharactersRarity } = await import('../scripts/promoteCharactersRarity.js'));
    await prisma.character.createMany({
      data: [
        { id: CHAR_A, name: 'Promote Test A', series: 'Testes', baseRarity: Rarity.COMMON, rarityRank: 42, isActive: true },
        { id: CHAR_B, name: 'Promote Test B', series: 'Testes', baseRarity: Rarity.COMMON, rarityRank: 7, isActive: true },
      ],
    });
  });

  afterAll(async () => {
    await prisma.character.deleteMany({ where: { id: { in: [CHAR_A, CHAR_B] } } });
    await prisma.$disconnect();
  });

  it('dry-run não escreve nada', async () => {
    const res = await promoteCharactersRarity(
      prisma,
      { slugs: [CHAR_A, CHAR_B], toRarity: Rarity.EPIC },
      { dryRun: true },
    );
    expect(res.dryRun).toBe(true);
    expect(res.updated).toEqual([CHAR_A, CHAR_B]);
    for (const id of [CHAR_A, CHAR_B]) {
      const char = await prisma.character.findUnique({ where: { id } });
      expect(char?.baseRarity).toBe(Rarity.COMMON);
      expect(char?.promotedRarityFloor).toBeNull();
      expect(char?.rarityRank).not.toBeNull();
    }
  });

  it('promove com floor + rarityRank nulo, e é idempotente', async () => {
    const res = await promoteCharactersRarity(prisma, { slugs: [CHAR_A, CHAR_B], toRarity: Rarity.EPIC, fromRarity: Rarity.COMMON });
    expect(res.updated).toEqual([CHAR_A, CHAR_B]);
    for (const id of [CHAR_A, CHAR_B]) {
      const char = await prisma.character.findUnique({ where: { id } });
      expect(char?.baseRarity).toBe(Rarity.EPIC);
      expect(char?.promotedRarityFloor).toBe(Rarity.EPIC);
      expect(char?.rarityRank).toBeNull();
    }

    // Re-rodar: tudo pulado, nada muda.
    const again = await promoteCharactersRarity(prisma, { slugs: [CHAR_A, CHAR_B], toRarity: Rarity.EPIC });
    expect(again.updated).toEqual([]);
    expect(again.skipped).toHaveLength(2);
  });

  it('falha sem escrever se algum slug não existe ou --from não casa', async () => {
    await expect(
      promoteCharactersRarity(prisma, { slugs: [CHAR_A, `test_promote_missing_${SUFFIX}`], toRarity: Rarity.LEGENDARY }),
    ).rejects.toThrow(/não encontrado/);

    await expect(
      promoteCharactersRarity(prisma, { slugs: [CHAR_A], toRarity: Rarity.LEGENDARY, fromRarity: Rarity.COMMON }),
    ).rejects.toThrow(/raridade atual EPIC/);
  });
});
