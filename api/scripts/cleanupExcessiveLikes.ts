/**
 * 🧹 LIMPEZA DE LIKES EXAGERADOS (pré-bloqueio por IP)
 *
 * Contexto: antes do limite silencioso de 10 likes por IP (CharacterService.MAX_LIKES_PER_IP),
 * scripts/multicontas inflaram o `likeCount` de alguns personagens para valores incompatíveis
 * (1000+ likes). O histórico individual de likes NÃO existe no banco (apenas o contador),
 * então não dá para recalcular do zero — a limpeza possível é o teto (cap) do contador.
 *
 * O que o script faz:
 *   1. Dry-run (padrão): lista os personagens com likeCount acima do teto e o que mudaria.
 *   2. Com --apply: trava `likeCount = LEAST(likeCount, cap)` e depois recalcula em lote
 *      popularityScore, waifuRank e rarity_rank (recalculateAllWaifuRanks), para que o
 *      ranking de popularidade reflita os likes depurados.
 *
 * Modos de execução (rodar dentro do container waifuletes-api):
 *   docker exec waifuletes-api npx tsx scripts/cleanupExcessiveLikes.ts                # Dry-run (read-only)
 *   docker exec waifuletes-api npx tsx scripts/cleanupExcessiveLikes.ts --cap=100      # Dry-run com teto custom
 *   docker exec waifuletes-api npx tsx scripts/cleanupExcessiveLikes.ts --cap=100 --apply
 *
 * Observações:
 *   - O cap não apaga likes "reais": apenas achata o contador de quem estourou o teto.
 *     Personagens abaixo do teto ficam intactos e a ordem relativa entre eles é preservada.
 *   - Não mexe no Redis: o contador por IP (ratelimit:like:ip:*) continua valendo como está.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const baseDir = fs.existsSync(path.join(appRoot, 'dist/config.js')) ? '../dist' : '../src';

const { CharacterService } = await import(`${baseDir}/services/CharacterService.js`);

const prisma = new PrismaClient();

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const capArg = args.find((a) => a.startsWith('--cap='));
const CAP = capArg ? Math.max(0, parseInt(capArg.split('=')[1], 10) || 0) : 100;

if (Number.isNaN(CAP) || CAP < 0) {
  console.error('❌ --cap precisa ser um inteiro >= 0 (ex.: --cap=100).');
  process.exit(1);
}

async function main() {
  console.log(`🧹 Limpeza de likes exagerados — teto (cap): ${CAP} likes`);
  console.log(`   Modo: ${apply ? 'APPLY (vai gravar no banco)' : 'DRY-RUN (somente leitura)'}\n`);

  const affected = await prisma.character.findMany({
    where: { likeCount: { gt: CAP } },
    select: { id: true, name: true, series: true, likeCount: true, popularityScore: true },
    orderBy: { likeCount: 'desc' },
    take: 50,
  });

  const totalAffected = await prisma.character.count({
    where: { likeCount: { gt: CAP } },
  });

  const likesRemovedEstimate = affected.reduce((acc, c) => acc + (c.likeCount - CAP), 0);

  if (totalAffected === 0) {
    console.log('✅ Nenhum personagem acima do teto. Nada a fazer.');
    process.exit(0);
  }

  console.log(`📋 Personagens acima do teto: ${totalAffected}`);
  console.log('   Primeiros 50 (maior likeCount primeiro):');
  for (const c of affected) {
    console.log(`   - ${c.id} | ${c.name} (${c.series}) | likes: ${c.likeCount} → ${CAP} | score: ${c.popularityScore}`);
  }
  console.log(`   Estimativa de likes removidos (amostra de 50): ${likesRemovedEstimate}\n`);

  if (!apply) {
    console.log('👉 Dry-run concluído. Para aplicar: adicione --apply');
    process.exit(0);
  }

  const result = await prisma.character.updateMany({
    where: { likeCount: { gt: CAP } },
    data: { likeCount: CAP },
  });
  console.log(`✅ likeCount travado em ${CAP} para ${result.count} personagem(ns).`);

  // Recalcula popularityScore, waifuRank e rarity_rank em lote para o ranking
  // de popularidade refletir os likes depurados.
  const characterService = new CharacterService(prisma);
  const recalculated = await characterService.recalculateAllWaifuRanks();
  console.log(`✅ Rankings e scores de popularidade recalculados: ${recalculated} personagem(ns).`);

  console.log('\n🏁 Limpeza concluída.');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Erro na limpeza de likes:', err);
  process.exit(1);
});