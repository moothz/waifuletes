/**
 * Restore idempotente de um personagem apagado por hard-delete (ex.: purge-character
 * sem compensação), recriando characters + harem_entries (dono) + character_investments
 * (cotas) em uma transação. Pensado para a restauração de dados do feedback #209
 * (`testarossa`): a linha de sugestão foi apagada em cascata, por isso série/raridade
 * são obrigatórias via flags — nunca assumidas.
 *
 * Uso:
 *   npx tsx scripts/restoreCharacter.ts --character-id <id> --user-id <id> \
 *     --keys <n> --shares <n> --total-zinthos <n> --name <nome> \
 *     --series <série> --rarity <COMMON|UNCOMMON|RARE|EPIC|LEGENDARY> \
 *     [--image-urls url1,url2] [--claimed-in-group <grupo>] [--apply]
 *
 * Sem --apply roda em dry-run (nada é gravado). Rodar de novo não duplica nem infla:
 * os três registros são upserts.
 */

import { PrismaClient, Rarity } from '@prisma/client';

export interface RestoreCharacterParams {
  characterId: string;
  userId: string;
  keys: number;
  shares: number;
  totalZinthos: number;
  name: string;
  series: string;
  rarity: Rarity;
  imageUrls?: string[];
  claimedInGroup?: string;
}

export async function restoreCharacter(
  prisma: PrismaClient,
  params: RestoreCharacterParams,
  opts: { dryRun?: boolean } = {},
): Promise<{ characterId: string; dryRun: boolean }> {
  const { characterId, userId, keys, shares, totalZinthos, name, series, rarity } = params;
  if (!characterId || !userId || !name || !series) throw new Error('characterId, userId, name e series são obrigatórios');
  if (!Number.isInteger(keys) || keys < 1) throw new Error('keys deve ser inteiro >= 1');
  if (!Number.isInteger(shares) || shares < 1) throw new Error('shares deve ser inteiro >= 1');
  if (!Number.isInteger(totalZinthos) || totalZinthos < 0) throw new Error('totalZinthos deve ser inteiro >= 0');

  if (opts.dryRun) {
    console.log(`[dry-run] restore de ${characterId}: dono=${userId} keys=${keys} shares=${shares} totalZinthos=${totalZinthos} (sem escrita)`);
    return { characterId, dryRun: true };
  }

  await prisma.$transaction(async (tx) => {
    await tx.character.upsert({
      where: { id: characterId },
      create: {
        id: characterId,
        name,
        series,
        baseRarity: rarity,
        isActive: true,
        claimCount: 1,
        imageUrls: params.imageUrls ?? [],
      },
      update: {
        name,
        series,
        baseRarity: rarity,
        isActive: true,
        ...(params.imageUrls ? { imageUrls: params.imageUrls } : {}),
      },
    });

    await tx.haremEntry.upsert({
      where: { characterId },
      create: {
        userId,
        characterId,
        claimedInGroup: params.claimedInGroup ?? 'restore',
        keys,
      },
      update: { userId, keys },
    });

    await tx.characterInvestment.upsert({
      where: { characterId_userId: { characterId, userId } },
      create: { characterId, userId, shares, totalZinthos },
      update: { shares, totalZinthos },
    });
  });

  const [character, harem, investment] = await Promise.all([
    prisma.character.findUnique({ where: { id: characterId }, select: { id: true, isActive: true, baseRarity: true } }),
    prisma.haremEntry.findUnique({ where: { characterId }, select: { userId: true, keys: true } }),
    prisma.characterInvestment.findUnique({ where: { characterId_userId: { characterId, userId } }, select: { shares: true, totalZinthos: true } }),
  ]);
  console.log(`[restore] verificado: character=${JSON.stringify(character)} harem=${JSON.stringify(harem)} investment=${JSON.stringify(investment)}`);
  return { characterId, dryRun: false };
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out[argv[i].slice(2)] = argv[i + 1];
      i++;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rarity = (args.rarity || '').toUpperCase() as Rarity;
  if (!Object.values(Rarity).includes(rarity)) {
    throw new Error(`--rarity inválida: ${args.rarity ?? '(ausente)'} (use ${Object.values(Rarity).join('|')})`);
  }
  const prisma = new PrismaClient();
  try {
    await restoreCharacter(
      prisma,
      {
        characterId: args['character-id'] ?? '',
        userId: args['user-id'] ?? '',
        keys: Number(args.keys),
        shares: Number(args.shares),
        totalZinthos: Number(args['total-zinthos']),
        name: args.name ?? '',
        series: args.series ?? '',
        rarity,
        imageUrls: args['image-urls'] ? args['image-urls'].split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        claimedInGroup: args['claimed-in-group'],
      },
      { dryRun: !process.argv.includes('--apply') },
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('restoreCharacter.ts')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
