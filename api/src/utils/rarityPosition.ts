import { Rarity } from '@prisma/client';

/**
 * Posição viva de um personagem dentro da sua raridade.
 *
 * Única fonte de verdade para preço/divórcio: ordena ao vivo por
 * `rank` ASC NULLS LAST, `popularityScore` DESC, `claimCount` DESC e `id` ASC —
 * a mesma ordenação do `ROW_NUMBER()` do mapa de pricing (`CharacterService`).
 * Ignora deliberadamente a coluna pré-computada `rarity_rank`, que só é
 * recalculada em lote (`recalculateAllWaifuRanks`) e fica desatualizada
 * entre recálculos (feedback #218: 4480/4492 → 1,0x, quando o rank Mudae
 * ao vivo colocava o personagem em ~831/1000).
 */

export interface RarityPositionCharacter {
  id: string;
  baseRarity: Rarity;
  rank?: number | null;
  popularityScore?: number | null;
  claimCount?: number | null;
}

export interface RarityPosition {
  /** 1 = topo da raridade */
  position: number;
  /** total de personagens ativos na raridade */
  total: number;
}

type PrismaLike = {
  character?: { count?: (args: any) => Promise<number> };
  $queryRaw?: <T = any[]>(strings: TemplateStringsArray, ...values: any[]) => Promise<T>;
};

/** Conta quantos personagens ativos da raridade vêm ANTES do alvo na ordenação canônica. */
export async function countBetterInRarity(
  prisma: PrismaLike | null | undefined,
  character: RarityPositionCharacter
): Promise<number | null> {
  const rarity = character.baseRarity;

  // Caminho preferido: um único COUNT(*) em SQL (mesma semântica do ROW_NUMBER).
  if (typeof prisma?.$queryRaw === 'function') {
    try {
      const targetRank = character.rank ?? null;
      const pop = character.popularityScore ?? 0;
      const claim = character.claimCount ?? 0;
      const countResult = targetRank === null
        ? await prisma.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*) as count
            FROM characters
            WHERE "baseRarity" = ${rarity}::"Rarity"
              AND "isActive" = true
              AND (
                rank IS NOT NULL
                OR (rank IS NULL AND "popularityScore" > ${pop})
                OR (rank IS NULL AND "popularityScore" = ${pop} AND "claimCount" > ${claim})
                OR (rank IS NULL AND "popularityScore" = ${pop} AND "claimCount" = ${claim} AND id < ${character.id})
              )
          `
        : await prisma.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(*) as count
            FROM characters
            WHERE "baseRarity" = ${rarity}::"Rarity"
              AND "isActive" = true
              AND (
                (rank IS NOT NULL AND rank < ${targetRank})
                OR (rank = ${targetRank} AND "popularityScore" > ${pop})
                OR (rank = ${targetRank} AND "popularityScore" = ${pop} AND "claimCount" > ${claim})
                OR (rank = ${targetRank} AND "popularityScore" = ${pop} AND "claimCount" = ${claim} AND id < ${character.id})
              )
          `;
      if (Array.isArray(countResult) && countResult[0] && countResult[0].count !== undefined) {
        return Number(countResult[0].count);
      }
    } catch {
      // Cai para o fallback por count do Prisma abaixo
    }
  }

  // Fallback sem $queryRaw (mocks de teste / cliente parcial): duas counts do Prisma.
  if (typeof prisma?.character?.count === 'function') {
    try {
      const targetRank = character.rank ?? null;
      const pop = character.popularityScore ?? 0;
      const claim = character.claimCount ?? 0;
      const rankBefore = targetRank === null ? { rank: { not: null } } : { rank: { lt: targetRank } };
      const rankEqual = targetRank === null ? { rank: null } : { rank: targetRank };
      const better = await prisma.character.count({
        where: {
          baseRarity: rarity,
          isActive: true,
          OR: [
            rankBefore,
            {
              AND: [
                rankEqual,
                {
                  OR: [
                    { popularityScore: { gt: pop } },
                    { popularityScore: pop, claimCount: { gt: claim } },
                    { popularityScore: pop, claimCount: claim, id: { lt: character.id } },
                  ],
                },
              ],
            },
          ],
        },
      });
      return better;
    } catch {
      return null;
    }
  }

  return null;
}

export async function countActiveInRarity(
  prisma: PrismaLike | null | undefined,
  rarity: Rarity
): Promise<number | null> {
  if (typeof prisma?.character?.count === 'function') {
    try {
      return await prisma.character.count({ where: { baseRarity: rarity, isActive: true } });
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Posição 1-based e total ao vivo. Sem fonte de contagem, devolve
 * `fallbackPosition` (padrão: meio do total) para não quebrar o chamador.
 */
export async function getLiveRarityPosition(
  prisma: PrismaLike | null | undefined,
  character: RarityPositionCharacter,
  total: number,
  fallbackPosition?: number
): Promise<RarityPosition> {
  const safeTotal = Math.max(1, total || 0);
  const better = await countBetterInRarity(prisma, character);
  if (better === null) {
    return { position: fallbackPosition ?? Math.max(1, Math.round(safeTotal / 2)), total: safeTotal };
  }
  return { position: Math.max(1, better + 1), total: safeTotal };
}
