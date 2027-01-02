/**
 * Promoção em lote de raridade de personagens (curadoria de catálogo), espelhando
 * o efeito final de `ShopService.useConsumable` (`UPGRADE_RARITY`, medalhas):
 *
 *   baseRarity = alvo, promotedRarityFloor = alvo, rarityRank = null
 *
 * O `promotedRarityFloor` trava o personagem contra rebaixamento no
 * `MudaeRankSyncService.resolveNextRarity`; o reset de `rarityRank` é o mesmo
 * anti-exploit das medalhas. Não usar o `PUT /api/admin/characters/:id` sozinho:
 * ele grava `baseRarity` mas não grava o floor, então o próximo sync poderia
 * rebaixar o personagem.
 *
 * Uso:
 *   npx tsx scripts/promoteCharactersRarity.ts --slugs <id1,id2,...> \
 *     --to EPIC [--from COMMON] [--apply]
 *
 * Sem --apply roda em dry-run (nada é gravado). Idempotente: personagem já no
 * alvo com floor igual e rarityRank nulo é pulado; re-rodar não altera nada.
 * Falha antes de qualquer escrita se algum slug não existir, estiver inativo,
 * for mítico ou (com --from) não estiver na raridade de origem.
 */

import { PrismaClient, Rarity } from '@prisma/client';

const RARITY_ORDER: Record<Rarity, number> = {
  COMMON: 0,
  UNCOMMON: 1,
  RARE: 2,
  EPIC: 3,
  LEGENDARY: 4,
  MYTHIC: 5,
};

export interface PromoteCharactersParams {
  slugs: string[];
  toRarity: Rarity;
  /** Se informada, só promove quem está exatamente nesta raridade (guarda anti-exploit). */
  fromRarity?: Rarity;
}

export interface PromoteCharactersResult {
  dryRun: boolean;
  updated: string[];
  skipped: { slug: string; reason: string }[];
}

export async function promoteCharactersRarity(
  prisma: PrismaClient,
  params: PromoteCharactersParams,
  opts: { dryRun?: boolean } = {},
): Promise<PromoteCharactersResult> {
  const { slugs, toRarity, fromRarity } = params;
  const uniqueSlugs = [...new Set(slugs.map((s) => s.trim()).filter(Boolean))];
  if (uniqueSlugs.length === 0) throw new Error('slugs vazio: informe ao menos um id de personagem');
  if (!Object.values(Rarity).includes(toRarity)) {
    throw new Error(`toRarity inválida: ${String(toRarity)} (use ${Object.values(Rarity).join('|')})`);
  }
  if (fromRarity && !Object.values(Rarity).includes(fromRarity)) {
    throw new Error(`fromRarity inválida: ${String(fromRarity)} (use ${Object.values(Rarity).join('|')})`);
  }
  if (fromRarity && fromRarity === toRarity) throw new Error('fromRarity e toRarity não podem ser iguais');

  const rows = await prisma.character.findMany({
    where: { id: { in: uniqueSlugs } },
    select: { id: true, baseRarity: true, promotedRarityFloor: true, rarityRank: true, isActive: true, isMythic: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));

  const missing = uniqueSlugs.filter((slug) => !byId.has(slug));
  if (missing.length > 0) throw new Error(`slug(s) não encontrado(s) no catálogo: ${missing.join(', ')}`);

  const toUpdate: string[] = [];
  const skipped: PromoteCharactersResult['skipped'] = [];
  for (const slug of uniqueSlugs) {
    const row = byId.get(slug)!;
    if (!row.isActive) throw new Error(`${slug}: personagem inativo`);
    if (row.isMythic) throw new Error(`${slug}: personagens míticos não recebem promoção de catálogo`);
    if (fromRarity && row.baseRarity !== fromRarity) {
      throw new Error(`${slug}: raridade atual ${row.baseRarity}, esperada ${fromRarity} (--from)`);
    }
    if (row.promotedRarityFloor && RARITY_ORDER[row.promotedRarityFloor] > RARITY_ORDER[toRarity]) {
      skipped.push({ slug, reason: `floor ${row.promotedRarityFloor} já acima do alvo ${toRarity}` });
      continue;
    }
    if (row.baseRarity === toRarity && row.promotedRarityFloor === toRarity && row.rarityRank === null) {
      skipped.push({ slug, reason: `já ${toRarity} com floor e rarityRank nulo` });
      continue;
    }
    toUpdate.push(slug);
  }

  if (opts.dryRun) {
    for (const slug of toUpdate) {
      const row = byId.get(slug)!;
      console.log(
        `[dry-run] ${slug}: ${row.baseRarity} -> ${toRarity} (floor ${row.promotedRarityFloor ?? 'nulo'} -> ${toRarity}, rarityRank ${row.rarityRank ?? 'nulo'} -> nulo)`,
      );
    }
    for (const s of skipped) console.log(`[dry-run] ${s.slug}: pulado (${s.reason})`);
    console.log(`[dry-run] ${toUpdate.length} para promover, ${skipped.length} pulados (sem escrita)`);
    return { dryRun: true, updated: toUpdate, skipped };
  }

  if (toUpdate.length > 0) {
    await prisma.$transaction(async (tx) => {
      for (const slug of toUpdate) {
        await tx.character.update({
          where: { id: slug },
          data: { baseRarity: toRarity, promotedRarityFloor: toRarity, rarityRank: null },
        });
      }
    });
  }
  for (const slug of toUpdate) console.log(`[promote] ${slug} -> ${toRarity}`);
  for (const s of skipped) console.log(`[promote] ${s.slug}: pulado (${s.reason})`);
  console.log(`[promote] ${toUpdate.length} promovido(s), ${skipped.length} pulados`);
  return { dryRun: false, updated: toUpdate, skipped };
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
  const toRarity = (args.to || '').toUpperCase() as Rarity;
  if (!Object.values(Rarity).includes(toRarity)) {
    throw new Error(`--to inválida: ${args.to ?? '(ausente)'} (use ${Object.values(Rarity).join('|')})`);
  }
  const fromRarity = args.from ? ((args.from.toUpperCase() as Rarity) || undefined) : undefined;
  const slugs = (args.slugs ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const prisma = new PrismaClient();
  try {
    await promoteCharactersRarity(prisma, { slugs, toRarity, fromRarity }, { dryRun: !process.argv.includes('--apply') });
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith('promoteCharactersRarity.ts')) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
