/**
 * 🧹 RODADA 2 DE DEDUPLICAÇÃO DE PERSONAGENS, PADRONIZAÇÃO JP & LIMPEZA {XX}
 *
 * Modos de execução (rodar dentro do container waifuletes-api):
 *   docker exec waifuletes-api npx tsx scripts/deduplicateRound2.ts                 # Dry-Run (read-only)
 *   docker exec waifuletes-api npx tsx scripts/deduplicateRound2.ts --report=/app/scripts/dedup_report.json
 *   docker exec waifuletes-api npx tsx scripts/deduplicateRound2.ts --ignore=/app/scripts/decisions.json --apply
 *
 * Regras aplicadas:
 *   1. Pareamento de séries em Inglês / temporadas (rank IS NULL) -> Japonês/Romaji (Mudae, rank IS NOT NULL),
 *      além de equivalências de pontuação/escape (ex.: Hunter x Hunter <-> Hunter × Hunter).
 *   2. Matching em 3 camadas:
 *      - EXACT: mesmos tokens normalizados (ordem nome/sobrenome, ou/o, uu/u, oo/o, sem {XX} nem (...))
 *      - FUZZY_SUBSET / FUZZY_EDIT: dentro de séries já pareadas (ex.: Tsunade <-> Tsunade Senju, Yuuta <-> Yuta)
 *      - CROSSOVER_BRACES: variantes/crossovers reais com {XX} (ex.: Crash Fever {CF}, mesma franquia com {XX})
 *   3. Regras de vencedor:
 *      - Maior raridade vence (LEGENDARY > EPIC > RARE > UNCOMMON > COMMON)
 *      - Mesma raridade: mantém o casado (e migra série para JP se necessário)
 *      - Mesma raridade e ambos casados: mantém o casamento mais antigo (migrando haremEntry/soulmate para o JP)
 *        e divorcia + compensa quem casou depois. Se sem timestamp, divorcia ambos e compensa ambos.
 *      - Mesma raridade e ambos solteiros: mantém o registro JP (com rank Mudae / menor rank / mais likes).
 *   4. Compensação financeira (idêntica ao divórcio atual em DivorceService):
 *      - Duplicatas normais: 10x o valor real de divórcio atual (fullNetKakera com rank, inflação, keys, soulmate)
 *      - Crossovers/variantes {XX}: 5x o valor real de divórcio atual
 *      - Cotas compradas (character_investments) em qualquer removido: reembolso de 105% (+5% de bônus),
 *        acumulável com a compensação de divórcio caso o próprio dono também tenha cotas.
 *   5. Padronização final:
 *      - Personagens únicos remanescentes nas séries em Inglês pareadas têm `series` renomeado para o título JP.
 *      - Demais personagens ativos legítimos têm o sufixo `{XX}` removido do campo `name` (ex.: `Mirai {BA}` -> `Mirai`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient, Rarity, ListingStatus, OfferStatus } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const baseDir = fs.existsSync(path.join(appRoot, 'dist/config.js')) ? '../dist' : '../src';

const { config } = await import(`${baseDir}/config.js`);
const { calculateDivorceRefund, calculateRankMultiplier } = await import(
  `${baseDir}/utils/rarityCalculator.js`
);
const { BASE_MONEY_SUPPLY, INFLATION_ALPHA } = await import(
  `${baseDir}/services/MarketInvestmentService.js`
);

const prisma = new PrismaClient();

const NORMAL_COMPENSATION_MULTIPLIER = 10;
const CROSSOVER_COMPENSATION_MULTIPLIER = 5;
const INVESTMENT_REFUND_RATE = config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE ?? 1.05;

const RARITY_ORDER: Record<Rarity, number> = {
  COMMON: 1,
  UNCOMMON: 2,
  RARE: 3,
  EPIC: 4,
  LEGENDARY: 5,
};

/**
 * Mapeamento explícito curado a partir dos exemplos do admin e dos reports aceitos
 * (cobre séries pequenas / filmes / temporadas que podem ter apenas 1 personagem no banco).
 */
const CURATED_SERIES_MAP: Record<string, string> = {
  'food wars!': 'Shokugeki no Souma',
  'food wars! the second plate': 'Shokugeki no Souma',
  'food wars! the third plate': 'Shokugeki no Souma',
  'food wars! the fourth plate': 'Shokugeki no Souma',
  'food wars! the fifth plate': 'Shokugeki no Souma',
  'grimgar of fantasy and ash': 'Hai to Gensou no Grimgar',
  'the legendary hero is dead!': 'Yuusha ga Shinda!',
  'the banished court magician aims to become the strongest':
    'Mikata ga Yowasugite Hojo Mahō ni Tesshiteita Kyūtei Mahōshi, Tsuihō Sarete Saikyō o Mezasu',
  'ace of the diamond': 'Diamond no Ace',
  'your name': 'Kimi no Na wa.',
  'your name.': 'Kimi no Na wa.',
  'aesthetica of a rogue hero': 'Hagure Yuusha no Aesthetica',
  'in/spectre': 'Kyokou Suiri',
  'more than a married couple, but not lovers.': 'Fuufu Ijou, Koibito Miman.',
  'the day i became a god': 'Kamisama ni Natta Hi',
  'aoharu x machinegun': 'Aoharu x Kikanjuu',
  'chained soldier': 'Mato Seihei no Slave',
  'code geass: lelouch of the rebellion': 'Code Geass: Hangyaku no Lelouch',
  'the slime diaries': 'Tensei shitara Slime Datta Ken',
  'rage of bahamut: virgin soul': 'Shingeki no Bahamut: Virgin Soul',
  'the seven deadly sins: cursed by light': 'Nanatsu no Taizai',
  "the seven deadly sins: dragon's judgement": 'Nanatsu no Taizai',
  'delicious in dungeon': 'Dungeon Meshi',
  'witch hat atelier': 'Tongari Boushi no Atelier',
  'fire force': 'Enen no Shouboutai',
  'seraph of the end: vampire reign': 'Owari no Seraph',
  'the climber': 'Kokou no Hito',
  'naruto shippuden the movie: the will of fire': 'Naruto',
  'fairy tail: 100 years quest': 'Fairy Tail',
  'fairy tail: phoenix priestess': 'Fairy Tail',
  "omniscient reader\\'s viewpoint": "Omniscient Reader's Viewpoint",
  'omniscient reader': "Omniscient Reader's Viewpoint",
  'hunter x hunter': 'Hunter × Hunter',
  'one piece': 'One Piece',
};

/**
 * Séries de crossover de jogos gacha onde personagens com `{TAG}` e nome completo (2+ palavras)
 * são versões crossover de personagens originais de anime/manga.
 */
const GACHA_CROSSOVER_SERIES = new Set([
  'crash fever',
  'puzzle & dragons',
  'monster strike',
  'grand summoners',
  'the battle cats',
  'valkyrie connect',
  'last cloudia',
  'afk arena',
  'brown dust',
  'brave frontier',
]);

/**
 * Pares de séries que NÃO são a mesma obra (mesmo compartilhando figuras históricas/mitológicas).
 */
const FORBIDDEN_SERIES_PAIRS = new Set([
  'samurai warriors||sengoku basara',
  'sengoku basara||samurai warriors',
  'dc||marvel',
  'marvel||dc',
]);

interface CharRecord {
  id: string;
  numericId: number;
  name: string;
  series: string;
  otherSeries: string[];
  baseRarity: Rarity;
  rank: number | null;
  rarityRank: number | null;
  claimCount: number;
  likeCount: number;
  popularityScore: number;
  imageUrl: string | null;
  imageUrls: string[];
  haremEntry: {
    id: string;
    userId: string;
    claimedAt: Date;
    marriedAt: Date;
    claimedInGroup: string;
    keys: number;
    isFavorite: boolean;
    isLocked: boolean;
    note: string | null;
    collectionId: string | null;
    pinnedPhoto: string | null;
    userName: string;
  } | null;
  hasSoulmate: boolean;
  investments: Array<{
    id: string;
    userId: string;
    shares: number;
    totalZinthos: number;
    userName: string;
  }>;
}

type MatchKind =
  | 'EXACT_MAPPED_SERIES'
  | 'EXACT_SAME_SERIES'
  | 'FUZZY_SUBSET'
  | 'FUZZY_EDIT'
  | 'CROSSOVER_GACHA'
  | 'CROSSOVER_FRANCHISE';

interface DivorcePlan {
  haremEntryId: string;
  characterId: string;
  characterName: string;
  characterSeries: string;
  rarity: Rarity;
  userId: string;
  userName: string;
  keys: number;
  isSoulmate: boolean;
  rankMultiplier: number;
  divorceValue: number;
  multiplier: number;
  compensation: number;
}

interface InvestmentRefundPlan {
  investmentId: string;
  characterId: string;
  characterName: string;
  userId: string;
  userName: string;
  shares: number;
  totalInvested: number;
  refundAmount: number;
  bonusAmount: number;
}

interface MarriageMigrationPlan {
  fromHaremEntryId: string;
  fromCharacterId: string;
  toCharacterId: string;
  userId: string;
  userName: string;
  keys: number;
  hasSoulmate: boolean;
}

interface DuplicateAction {
  index?: number;
  pairKey: string;
  matchKind: MatchKind;
  multiplier: number;
  winnerId: string;
  winnerNumericId: number;
  winnerName: string;
  winnerSeries: string;
  targetSeries: string;
  winnerRarity: Rarity;
  winnerRank: number | null;
  winnerImage: string | null;
  winnerMarried: boolean;
  winnerOwner: string | null;
  winnerKeys: number;
  winnerMarriedAt: string | null;
  inheritRank: number | null;
  loserId: string;
  loserNumericId: number;
  loserName: string;
  loserSeries: string;
  loserRarity: Rarity;
  loserRank: number | null;
  loserImage: string | null;
  loserMarried: boolean;
  loserOwner: string | null;
  loserKeys: number;
  loserMarriedAt: string | null;
  divorces: DivorcePlan[];
  migration: MarriageMigrationPlan | null;
  investmentRefunds: InvestmentRefundPlan[];
  donatedImages: string[];
  donatedSeries: string[];
  note: string;
}

function computeDonatedSeries(
  targetSeries: string,
  winnerSeries: string,
  winnerOtherSeries: string[],
  loserSeries: string,
  loserOtherSeries: string[]
): string[] {
  const targetNorm = normalizeSeriesPunctuation(targetSeries);
  const seen = new Set<string>([targetNorm]);
  for (const s of winnerOtherSeries || []) {
    const n = normalizeSeriesPunctuation(s);
    if (n) seen.add(n);
  }

  const candidates = [
    loserSeries,
    ...(loserOtherSeries || []),
    ...(winnerSeries !== targetSeries ? [winnerSeries] : []),
  ];

  const donated: string[] = [];
  for (const raw of candidates) {
    const clean = (raw || '').replace(/\\'/g, "'").trim();
    if (!clean) continue;
    const norm = normalizeSeriesPunctuation(clean);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    donated.push(clean);
  }
  return donated;
}

function computeDonatedImages(winnerUrls: string[], loserUrls: string[]): string[] {
  const existing = new Set(
    (winnerUrls || []).map((u) => (u || '').trim()).filter(Boolean)
  );
  const donated: string[] = [];
  for (const raw of loserUrls || []) {
    const u = (raw || '').trim();
    if (!u) continue;
    if (u === 'default.jpg' || u.endsWith('/default.jpg')) continue;
    if (existing.has(u)) continue;
    existing.add(u);
    donated.push(u);
  }
  return donated;
}

function makePairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`;
}

function stripBracesAndParens(s: string): string {
  return s
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasBraces(name: string): boolean {
  return /\{[^}]+\}/.test(name);
}

function cleanBracesFromName(name: string): string {
  return name
    .replace(/\s*\{[^}]+\}\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBasic(s: string): string {
  if (!s) return '';
  return stripBracesAndParens(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTokensList(s: string): string[] {
  const basic = normalizeBasic(s)
    .replace(/ou/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/oo/g, 'o');
  return basic
    .split(/\s+/)
    .filter((t) => t.length > 0 && !['d', 'de', 'no', 'the', 'of', 's'].includes(t));
}

function normalizeTokenKey(s: string): string {
  return normalizeTokensList(s).sort().join(' ');
}

function normalizeSeriesPunctuation(s: string): string {
  return s
    .replace(/\\'/g, "'")
    .replace(/[\u2018\u2019`´]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u00d7\u2715\u2716]/g, 'x')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function seriesPrefix(s: string): string {
  return s
    .replace(/:\s*(Season|Part|The\s+\w+\s+Plate|Movie|OVA|Arc).*$/i, '')
    .replace(/\s+(Season|Part)\s*\d+.*$/i, '')
    .replace(/\s+The\s+(Second|Third|Fourth|Fifth|Final)\s+Plate.*$/i, '')
    .replace(/\s+the\s+Movie.*$/i, '')
    .trim()
    .toLowerCase();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

function isForbiddenPair(sA: string, sB: string): boolean {
  const key = `${sA.toLowerCase()}||${sB.toLowerCase()}`;
  return FORBIDDEN_SERIES_PAIRS.has(key);
}

/**
 * Calcula posição na raridade em memória (mesma ordenação do DivorceService.getCharacterRarityRankAndTotal)
 * para ser instantâneo e refletir o catálogo ANTES das desativações.
 */
function buildRankMultiplierLookup(chars: CharRecord[]): Map<string, number> {
  const byRarity = new Map<Rarity, CharRecord[]>();
  for (const c of chars) {
    if (!byRarity.has(c.baseRarity)) byRarity.set(c.baseRarity, []);
    byRarity.get(c.baseRarity)!.push(c);
  }

  const lookup = new Map<string, number>();
  for (const [, list] of byRarity.entries()) {
    const total = Math.max(1, list.length);
    list.sort((a, b) => {
      const aHas = a.rank !== null ? 0 : 1;
      const bHas = b.rank !== null ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (a.rank !== null && b.rank !== null && a.rank !== b.rank) return a.rank - b.rank;
      if (b.popularityScore !== a.popularityScore) return b.popularityScore - a.popularityScore;
      if (b.claimCount !== a.claimCount) return b.claimCount - a.claimCount;
      return a.id.localeCompare(b.id);
    });
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const pos = c.rarityRank && c.rarityRank > 0 ? c.rarityRank : i + 1;
      lookup.set(c.id, calculateRankMultiplier(pos, total));
    }
  }
  return lookup;
}

function computeDivorceValue(
  char: CharRecord,
  inflationMultiplier: number,
  rankLookup: Map<string, number>
): { divorceValue: number; isSoulmate: boolean; rankMultiplier: number } {
  const keys = char.haremEntry?.keys ?? 1;
  const isSoulmate = keys >= (config.SOULMATE_KEYS_REQUIRED ?? 10) || char.hasSoulmate;
  const rankMultiplier = rankLookup.get(char.id) ?? 1.0;
  const refund = calculateDivorceRefund(char.baseRarity, keys, {
    isSoulmate,
    inflationMultiplier,
    dailyDivorceRate: 1.0,
    rankMultiplier,
    payoutMultiplier: config.DIVORCE_PAYOUT_MULTIPLIER,
  });
  return { divorceValue: refund.fullNetKakera, isSoulmate, rankMultiplier };
}

function buildInvestmentRefundPlans(char: CharRecord): InvestmentRefundPlan[] {
  return char.investments.map((inv) => {
    const refundAmount = Math.max(0, Math.round(inv.totalZinthos * INVESTMENT_REFUND_RATE));
    return {
      investmentId: inv.id,
      characterId: char.id,
      characterName: char.name,
      userId: inv.userId,
      userName: inv.userName,
      shares: inv.shares,
      totalInvested: inv.totalZinthos,
      refundAmount,
      bonusAmount: refundAmount - inv.totalZinthos,
    };
  });
}

function makeDivorcePlan(
  char: CharRecord,
  multiplier: number,
  inflationMultiplier: number,
  rankLookup: Map<string, number>
): DivorcePlan {
  const entry = char.haremEntry!;
  const { divorceValue, isSoulmate, rankMultiplier } = computeDivorceValue(
    char,
    inflationMultiplier,
    rankLookup
  );
  return {
    haremEntryId: entry.id,
    characterId: char.id,
    characterName: char.name,
    characterSeries: char.series,
    rarity: char.baseRarity,
    userId: entry.userId,
    userName: entry.userName,
    keys: entry.keys,
    isSoulmate,
    rankMultiplier,
    divorceValue,
    multiplier,
    compensation: Math.max(0, Math.round(divorceValue * multiplier)),
  };
}

function getMarriageTimestamp(entry: NonNullable<CharRecord['haremEntry']>): number | null {
  const d = entry.marriedAt || entry.claimedAt;
  if (!d) return null;
  const t = d.getTime();
  return Number.isFinite(t) ? t : null;
}

function buildAction(params: {
  matchKind: MatchKind;
  multiplier: number;
  winner: CharRecord;
  loser: CharRecord;
  targetSeries: string;
  inheritRank: number | null;
  divorces: DivorcePlan[];
  migration: MarriageMigrationPlan | null;
  investmentRefunds: InvestmentRefundPlan[];
  note: string;
}): DuplicateAction {
  const { winner, loser } = params;
  return {
    pairKey: makePairKey(winner.id, loser.id),
    matchKind: params.matchKind,
    multiplier: params.multiplier,
    winnerId: winner.id,
    winnerNumericId: winner.numericId,
    winnerName: winner.name,
    winnerSeries: winner.series,
    targetSeries: params.targetSeries,
    winnerRarity: winner.baseRarity,
    winnerRank: winner.rank,
    winnerImage: winner.imageUrl,
    winnerMarried: winner.haremEntry !== null,
    winnerOwner: winner.haremEntry?.userName ?? null,
    winnerKeys: winner.haremEntry?.keys ?? 0,
    winnerMarriedAt: winner.haremEntry?.marriedAt?.toISOString() ?? null,
    inheritRank: params.inheritRank,
    loserId: loser.id,
    loserNumericId: loser.numericId,
    loserName: loser.name,
    loserSeries: loser.series,
    loserRarity: loser.baseRarity,
    loserRank: loser.rank,
    loserImage: loser.imageUrl,
    loserMarried: loser.haremEntry !== null,
    loserOwner: loser.haremEntry?.userName ?? null,
    loserKeys: loser.haremEntry?.keys ?? 0,
    loserMarriedAt: loser.haremEntry?.marriedAt?.toISOString() ?? null,
    divorces: params.divorces,
    migration: params.migration,
    investmentRefunds: params.investmentRefunds,
    donatedImages: computeDonatedImages(winner.imageUrls, loser.imageUrls),
    donatedSeries: computeDonatedSeries(
      params.targetSeries,
      winner.series,
      winner.otherSeries,
      loser.series,
      loser.otherSeries
    ),
    note: params.note,
  };
}

/**
 * Decide quem fica ativo (winner), quem é desativado (loser), quem divorcia/compensa e
 * se precisa migrar o casamento mais antigo para o registro JP.
 */
function resolvePairDecision(
  jpPreferred: CharRecord,
  secondary: CharRecord,
  targetSeries: string,
  matchKind: MatchKind,
  multiplier: number,
  inflationMultiplier: number,
  rankLookup: Map<string, number>
): DuplicateAction {
  const rJp = RARITY_ORDER[jpPreferred.baseRarity];
  const rSec = RARITY_ORDER[secondary.baseRarity];

  // Regra 1: Maior raridade vence
  if (rJp !== rSec) {
    const winner = rJp > rSec ? jpPreferred : secondary;
    const loser = rJp > rSec ? secondary : jpPreferred;
    const divorces = loser.haremEntry
      ? [makeDivorcePlan(loser, multiplier, inflationMultiplier, rankLookup)]
      : [];
    return buildAction({
      matchKind,
      multiplier,
      winner,
      loser,
      targetSeries,
      inheritRank: winner.rank === null && loser.rank !== null ? loser.rank : null,
      divorces,
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(loser),
      note:
        rJp > rSec
          ? 'Maior raridade no registro JP/canônico'
          : 'Maior raridade no registro secundário (série migrada para JP)',
    });
  }

  // Mesma raridade:
  const jpMarried = jpPreferred.haremEntry !== null;
  const secMarried = secondary.haremEntry !== null;

  // Regra 2a: Apenas um casado -> mantém o casado (e migra série para JP se necessário)
  if (jpMarried && !secMarried) {
    return buildAction({
      matchKind,
      multiplier,
      winner: jpPreferred,
      loser: secondary,
      targetSeries,
      inheritRank: null,
      divorces: [],
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(secondary),
      note: 'Mesma raridade: mantém JP casado, remove solteiro',
    });
  }

  if (!jpMarried && secMarried) {
    return buildAction({
      matchKind,
      multiplier,
      winner: secondary,
      loser: jpPreferred,
      targetSeries,
      inheritRank: secondary.rank === null && jpPreferred.rank !== null ? jpPreferred.rank : null,
      divorces: [],
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(jpPreferred),
      note: 'Mesma raridade: mantém casado e migra série/rank para JP',
    });
  }

  // Regra 2b: Ambos solteiros -> mantém o JP/Mudae
  if (!jpMarried && !secMarried) {
    return buildAction({
      matchKind,
      multiplier,
      winner: jpPreferred,
      loser: secondary,
      targetSeries,
      inheritRank: null,
      divorces: [],
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(secondary),
      note: 'Mesma raridade e ambos solteiros: mantém JP/Mudae',
    });
  }

  // Regra 3: Mesma raridade e AMBOS CASADOS
  const jpEntry = jpPreferred.haremEntry!;
  const secEntry = secondary.haremEntry!;

  if (jpEntry.userId === secEntry.userId) {
    return buildAction({
      matchKind,
      multiplier,
      winner: jpPreferred,
      loser: secondary,
      targetSeries,
      inheritRank: null,
      divorces: [makeDivorcePlan(secondary, multiplier, inflationMultiplier, rankLookup)],
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(secondary),
      note: 'Mesma raridade e mesmo dono nos dois: mantém JP e compensa duplicata',
    });
  }

  const tsJp = getMarriageTimestamp(jpEntry);
  const tsSec = getMarriageTimestamp(secEntry);

  if (tsJp === null || tsSec === null || tsJp === tsSec) {
    return buildAction({
      matchKind,
      multiplier,
      winner: jpPreferred,
      loser: secondary,
      targetSeries,
      inheritRank: null,
      divorces: [
        makeDivorcePlan(jpPreferred, multiplier, inflationMultiplier, rankLookup),
        makeDivorcePlan(secondary, multiplier, inflationMultiplier, rankLookup),
      ],
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(secondary),
      note: 'Mesma raridade, ambos casados sem desempate de data: deixa JP solteiro e compensa ambos',
    });
  }

  if (tsJp < tsSec) {
    return buildAction({
      matchKind,
      multiplier,
      winner: jpPreferred,
      loser: secondary,
      targetSeries,
      inheritRank: null,
      divorces: [makeDivorcePlan(secondary, multiplier, inflationMultiplier, rankLookup)],
      migration: null,
      investmentRefunds: buildInvestmentRefundPlans(secondary),
      note: 'Mesma raridade, ambos casados: dono do JP casou primeiro; compensa secundário',
    });
  }

  return buildAction({
    matchKind,
    multiplier,
    winner: jpPreferred,
    loser: secondary,
    targetSeries,
    inheritRank: null,
    divorces: [makeDivorcePlan(jpPreferred, multiplier, inflationMultiplier, rankLookup)],
    migration: {
      fromHaremEntryId: secEntry.id,
      fromCharacterId: secondary.id,
      toCharacterId: jpPreferred.id,
      userId: secEntry.userId,
      userName: secEntry.userName,
      keys: secEntry.keys,
      hasSoulmate: secondary.hasSoulmate,
    },
    investmentRefunds: buildInvestmentRefundPlans(secondary),
    note: 'Mesma raridade, ambos casados: dono do Inglês casou primeiro -> migrado para JP e dono recente compensado',
  });
}

async function run() {
  const isApply = process.argv.includes('--apply');
  const reportArg = process.argv.find((a) => a.startsWith('--report='));
  const reportPath = reportArg ? reportArg.slice('--report='.length) : null;
  const ignoreArg = process.argv.find((a) => a.startsWith('--ignore='));
  const ignorePath = ignoreArg ? ignoreArg.slice('--ignore='.length) : null;

  const ignoredPairs = new Set<string>();
  const ignoredSeries = new Set<string>();
  if (ignorePath && fs.existsSync(ignorePath)) {
    const raw = JSON.parse(fs.readFileSync(ignorePath, 'utf8'));
    if (raw.ignoredPairs && typeof raw.ignoredPairs === 'object') {
      for (const k of Object.keys(raw.ignoredPairs)) ignoredPairs.add(k);
    }
    if (raw.ignoredSeries && typeof raw.ignoredSeries === 'object') {
      for (const k of Object.keys(raw.ignoredSeries)) ignoredSeries.add(k);
    }
    console.log(
      `🙈 Ignorando ${ignoredPairs.size} par(es) e ${ignoredSeries.size} série(s) carregados de ${ignorePath}`
    );
  }

  console.log(`\n========================================================================`);
  console.log(`🧹 RODADA 2 DE DEDUPLICAÇÃO, PADRONIZAÇÃO JP & LIMPEZA {XX}`);
  console.log(`MODO: ${isApply ? '🔥 APLICAÇÃO REAL (--apply)' : '🔍 DRY-RUN (Read-Only)'}`);
  console.log(`COMPENSAÇÃO: ${NORMAL_COMPENSATION_MULTIPLIER}x normal | ${CROSSOVER_COMPENSATION_MULTIPLIER}x crossover {XX} | Cotas +${Math.round((INVESTMENT_REFUND_RATE - 1) * 100)}%`);
  console.log(`========================================================================\n`);

  // 1. Inflação atual (mesma fórmula do DivorceService)
  const totalZinthosAgg = await prisma.user.aggregate({ _sum: { kakera: true } });
  const totalZinthos = Math.max(1, totalZinthosAgg._sum.kakera ?? 0);
  const inflationMultiplier = Math.max(
    1.0,
    Math.pow(totalZinthos / BASE_MONEY_SUPPLY, INFLATION_ALPHA)
  );
  console.log(`💱 Inflação atual: ${inflationMultiplier.toFixed(4)}x (circulação: ${totalZinthos.toLocaleString('pt-BR')} Zinthos)`);

  // 2. Carrega catálogo ativo não-mítico + casamentos + soulmates + cotas
  console.log('📦 Carregando catálogo ativo, haréns, soulmates e cotas...');
  const [rawChars, rawSoulmates, rawInvestments] = await Promise.all([
    prisma.character.findMany({
      where: { isActive: true, isMythic: false },
      select: {
        id: true,
        numericId: true,
        name: true,
        series: true,
        baseRarity: true,
        rank: true,
        rarityRank: true,
        claimCount: true,
        likeCount: true,
        popularityScore: true,
        imageUrls: true,
        haremEntries: {
          select: {
            id: true,
            userId: true,
            claimedAt: true,
            marriedAt: true,
            claimedInGroup: true,
            keys: true,
            isFavorite: true,
            isLocked: true,
            note: true,
            collectionId: true,
            pinnedPhoto: true,
            user: { select: { name: true } },
          },
        },
      },
    }),
    prisma.soulmate.findMany({
      select: { userId: true, characterId: true },
    }),
    prisma.characterInvestment.findMany({
      select: {
        id: true,
        userId: true,
        characterId: true,
        shares: true,
        totalZinthos: true,
        user: { select: { name: true } },
      },
    }),
  ]);

  const soulmateSet = new Set(rawSoulmates.map((s) => `${s.userId}:${s.characterId}`));
  const invByChar = new Map<string, CharRecord['investments']>();
  for (const inv of rawInvestments) {
    if (!invByChar.has(inv.characterId)) invByChar.set(inv.characterId, []);
    invByChar.get(inv.characterId)!.push({
      id: inv.id,
      userId: inv.userId,
      shares: inv.shares,
      totalZinthos: inv.totalZinthos,
      userName: inv.user?.name || inv.userId,
    });
  }

  // Carrega other_series se a migration já tiver sido aplicada no banco
  const otherSeriesMap = new Map<string, string[]>();
  try {
    const osRows = await prisma.$queryRawUnsafe<Array<{ id: string; other_series: string[] }>>(
      `SELECT id, other_series FROM characters WHERE "isActive" = true AND cardinality(other_series) > 0`
    );
    for (const row of osRows) {
      if (Array.isArray(row.other_series)) {
        otherSeriesMap.set(row.id, row.other_series);
      }
    }
  } catch {
    // Coluna other_series ainda não migrada (ok em dry-run antes do migrate deploy)
  }

  const chars: CharRecord[] = rawChars.map((c) => {
    const h = c.haremEntries[0] ?? null;
    return {
      id: c.id,
      numericId: c.numericId,
      name: c.name,
      series: c.series,
      otherSeries: otherSeriesMap.get(c.id) ?? [],
      baseRarity: c.baseRarity,
      rank: c.rank,
      rarityRank: c.rarityRank,
      claimCount: c.claimCount,
      likeCount: c.likeCount,
      popularityScore: c.popularityScore,
      imageUrl: c.imageUrls?.[0] ?? null,
      imageUrls: Array.isArray(c.imageUrls) ? c.imageUrls : [],
      haremEntry: h
        ? {
            id: h.id,
            userId: h.userId,
            claimedAt: h.claimedAt,
            marriedAt: h.marriedAt,
            claimedInGroup: h.claimedInGroup,
            keys: h.keys,
            isFavorite: h.isFavorite,
            isLocked: h.isLocked,
            note: h.note,
            collectionId: h.collectionId,
            pinnedPhoto: h.pinnedPhoto,
            userName: h.user?.name || h.userId,
          }
        : null,
      hasSoulmate: h ? soulmateSet.has(`${h.userId}:${c.id}`) : false,
      investments: invByChar.get(c.id) ?? [],
    };
  });

  console.log(`✅ Carregados ${chars.length.toLocaleString('pt-BR')} personagens ativos e ${rawInvestments.length} cotas ativas.`);
  const rankLookup = buildRankMultiplierLookup(chars);

  // Estatísticas por série
  const seriesStats = new Map<string, { total: number; hasRank: number; noRank: number }>();
  for (const c of chars) {
    const st = seriesStats.get(c.series) ?? { total: 0, hasRank: 0, noRank: 0 };
    st.total++;
    if (c.rank !== null) st.hasRank++;
    else st.noRank++;
    seriesStats.set(c.series, st);
  }

  const noRankChars = chars.filter((c) => c.rank === null);
  const hasRankChars = chars.filter((c) => c.rank !== null);

  // Index hasRank por tokenKey (ignorando crossovers com {XX} como alvo)
  const hasRankByTok = new Map<string, CharRecord[]>();
  for (const c of hasRankChars) {
    if (hasBraces(c.name)) continue;
    const tok = normalizeTokenKey(c.name);
    if (!tok || tok.length < 3) continue;
    if (!hasRankByTok.has(tok)) hasRankByTok.set(tok, []);
    hasRankByTok.get(tok)!.push(c);
  }

  // =========================================================================
  // PASSO 1: Construir mapa de séries EN/temporada -> JP canônico
  // =========================================================================
  const seriesMap = new Map<string, { target: string; source: string; overlap?: string }>();

  // 1a. Equivalências por pontuação/escape/caixa (ex.: Hunter x Hunter -> Hunter × Hunter)
  const byPunctSeries = new Map<string, string[]>();
  for (const s of seriesStats.keys()) {
    const k = normalizeSeriesPunctuation(s);
    if (!k) continue;
    if (!byPunctSeries.has(k)) byPunctSeries.set(k, []);
    byPunctSeries.get(k)!.push(s);
  }
  for (const variants of byPunctSeries.values()) {
    if (variants.length < 2) continue;
    variants.sort((a, b) => {
      const sa = seriesStats.get(a)!;
      const sb = seriesStats.get(b)!;
      if (sb.hasRank !== sa.hasRank) return sb.hasRank - sa.hasRank;
      return sb.total - sa.total;
    });
    const canonical = variants[0];
    for (const v of variants.slice(1)) {
      if (v !== canonical) {
        seriesMap.set(v, { target: canonical, source: 'PUNCTUATION' });
      }
    }
  }

  // 1b. Mapa curado (exemplos do usuário + reports aceitos)
  const existingSeriesLower = new Map<string, string>();
  for (const s of seriesStats.keys()) {
    existingSeriesLower.set(s.toLowerCase(), s);
  }
  for (const [enLower, jpTarget] of Object.entries(CURATED_SERIES_MAP)) {
    const exactEn = existingSeriesLower.get(enLower);
    if (exactEn && exactEn !== jpTarget) {
      seriesMap.set(exactEn, { target: jpTarget, source: 'CURATED' });
    }
  }

  // 1c. Pareamento automático no_rank -> has_rank (>=2 chars em comum e >=25% de overlap)
  const noRankSeriesMatches = new Map<string, Map<string, number>>();
  const noRankSeriesTotals = new Map<string, number>();

  for (const c of noRankChars) {
    noRankSeriesTotals.set(c.series, (noRankSeriesTotals.get(c.series) ?? 0) + 1);
    const tok = normalizeTokenKey(c.name);
    if (!tok || tok.length < 3) continue;
    const matches = hasRankByTok.get(tok);
    if (!matches) continue;
    const seenTarget = new Set<string>();
    for (const m of matches) {
      if (m.series === c.series) continue;
      if (isForbiddenPair(c.series, m.series)) continue;
      seenTarget.add(m.series);
    }
    if (!noRankSeriesMatches.has(c.series)) noRankSeriesMatches.set(c.series, new Map());
    const counter = noRankSeriesMatches.get(c.series)!;
    for (const ts of seenTarget) {
      counter.set(ts, (counter.get(ts) ?? 0) + 1);
    }
  }

  for (const [sEn, total] of noRankSeriesTotals.entries()) {
    if (seriesMap.has(sEn)) continue;
    const stEn = seriesStats.get(sEn)!;
    // Só pareia automaticamente séries que sejam predominantemente no_rank (evita fundir séries Mudae legítimas)
    if (stEn.hasRank > stEn.noRank) continue;
    const counter = noRankSeriesMatches.get(sEn);
    if (!counter || counter.size === 0) continue;

    let bestTarget = '';
    let bestCount = 0;
    for (const [ts, cnt] of counter.entries()) {
      const stTarget = seriesStats.get(ts)!;
      if (stTarget.hasRank < 2) continue;
      if (cnt > bestCount || (cnt === bestCount && stTarget.hasRank > (seriesStats.get(bestTarget)?.hasRank ?? 0))) {
        bestCount = cnt;
        bestTarget = ts;
      }
    }
    const ratio = bestCount / total;
    if (bestTarget && bestCount >= 2 && ratio >= 0.25) {
      seriesMap.set(sEn, {
        target: bestTarget,
        source: 'AUTO_OVERLAP',
        overlap: `${bestCount}/${total} (${Math.round(ratio * 100)}%)`,
      });
    }
  }

  // 1d. Temporadas/filmes menores cujo prefixo já está mapeado (ex.: Food Wars! The Second Plate -> Shokugeki no Souma)
  const prefixToJp = new Map<string, string>();
  for (const [en, info] of seriesMap.entries()) {
    const pref = seriesPrefix(en);
    if (pref.length >= 6) {
      prefixToJp.set(pref, info.target);
    }
  }
  for (const [sEn, total] of noRankSeriesTotals.entries()) {
    if (seriesMap.has(sEn)) continue;
    const stEn = seriesStats.get(sEn)!;
    if (stEn.hasRank > 0) continue;
    const pref = seriesPrefix(sEn);
    const inheritedJp = prefixToJp.get(pref);
    if (inheritedJp && inheritedJp !== sEn) {
      const counter = noRankSeriesMatches.get(sEn);
      const matched = counter?.get(inheritedJp) ?? 0;
      if (matched >= 1 || total <= 6) {
        seriesMap.set(sEn, {
          target: inheritedJp,
          source: 'AUTO_SEASON_PREFIX',
          overlap: `${matched}/${total}`,
        });
      }
    }
  }

  // Remove séries ignoradas pelo revisor humano (decisions.json)
  for (const sIgn of ignoredSeries) {
    seriesMap.delete(sIgn);
  }

  console.log(`🗺️  Séries mapeadas (EN/temporada/pontuação -> JP): ${seriesMap.size}`);

  // =========================================================================
  // PASSO 2: Detectar pares duplicados (Camadas A, B e C)
  // =========================================================================
  const actions: DuplicateAction[] = [];
  const deactivatedIds = new Set<string>();
  const claimedWinnerIds = new Set<string>();

  function tryPushAction(act: DuplicateAction): boolean {
    if (ignoredPairs.has(act.pairKey)) return false;
    if (ignoredSeries.has(act.loserSeries) || ignoredSeries.has(act.winnerSeries)) return false;
    actions.push(act);
    deactivatedIds.add(act.loserId);
    claimedWinnerIds.add(act.winnerId);
    return true;
  }

  // Index de personagens canônicos (target series) por série
  const bySeries = new Map<string, CharRecord[]>();
  for (const c of chars) {
    if (!bySeries.has(c.series)) bySeries.set(c.series, []);
    bySeries.get(c.series)!.push(c);
  }

  // Função auxiliar para ordenar preferência JP dentro de um grupo
  function sortJpPreference(list: CharRecord[]): CharRecord[] {
    return [...list].sort((a, b) => {
      const aBrace = hasBraces(a.name) ? 1 : 0;
      const bBrace = hasBraces(b.name) ? 1 : 0;
      if (aBrace !== bBrace) return aBrace - bBrace;
      const aHasRank = a.rank !== null ? 0 : 1;
      const bHasRank = b.rank !== null ? 0 : 1;
      if (aHasRank !== bHasRank) return aHasRank - bHasRank;
      const rDiff = RARITY_ORDER[b.baseRarity] - RARITY_ORDER[a.baseRarity];
      if (rDiff !== 0) return rDiff;
      if (a.rank !== null && b.rank !== null && a.rank !== b.rank) return a.rank - b.rank;
      return b.likeCount - a.likeCount;
    });
  }

  // --- CAMADA A1: Mesma série canônica (ex.: 2 entradas na mesma série após normalizar tokens) ---
  for (const [series, list] of bySeries.entries()) {
    const byTok = new Map<string, CharRecord[]>();
    for (const c of list) {
      const tok = normalizeTokenKey(c.name);
      if (!tok || tok.length < 3) continue;
      if (!byTok.has(tok)) byTok.set(tok, []);
      byTok.get(tok)!.push(c);
    }
    const canonicalSeries = seriesMap.get(series)?.target ?? series;
    for (const group of byTok.values()) {
      if (group.length < 2) continue;
      const ordered = sortJpPreference(group);
      const primary = ordered[0];
      for (const dup of ordered.slice(1)) {
        if (deactivatedIds.has(dup.id) || deactivatedIds.has(primary.id)) continue;
        const isBraceDup = hasBraces(dup.name) && !hasBraces(primary.name);
        const mult = isBraceDup ? CROSSOVER_COMPENSATION_MULTIPLIER : NORMAL_COMPENSATION_MULTIPLIER;
        const act = resolvePairDecision(
          primary,
          dup,
          canonicalSeries,
          isBraceDup ? 'CROSSOVER_FRANCHISE' : 'EXACT_SAME_SERIES',
          mult,
          inflationMultiplier,
          rankLookup
        );
        tryPushAction(act);
      }
    }
  }

  // --- CAMADA A2 & B: Séries mapeadas (EN/temporada -> JP) ---
  for (const [sEn, mapInfo] of seriesMap.entries()) {
    const jpSeries = mapInfo.target;
    const enChars = (bySeries.get(sEn) ?? []).filter((c) => !deactivatedIds.has(c.id));
    const jpChars = (bySeries.get(jpSeries) ?? []).filter((c) => !deactivatedIds.has(c.id));
    if (enChars.length === 0 || jpChars.length === 0) continue;

    // Indexar jpChars por tokenKey
    const jpByTok = new Map<string, CharRecord[]>();
    const jpTokenFreq = new Map<string, number>();
    for (const jc of jpChars) {
      const tok = normalizeTokenKey(jc.name);
      if (tok) {
        if (!jpByTok.has(tok)) jpByTok.set(tok, []);
        jpByTok.get(tok)!.push(jc);
      }
      for (const t of new Set(normalizeTokensList(jc.name))) {
        jpTokenFreq.set(t, (jpTokenFreq.get(t) ?? 0) + 1);
      }
    }

    const unmatchedEn: CharRecord[] = [];
    const matchedJpIds = new Set<string>();

    // Passada 1: Match EXATO de tokens
    for (const ec of enChars) {
      const tok = normalizeTokenKey(ec.name);
      const candidates = (tok ? jpByTok.get(tok) : undefined)?.filter(
        (j) => !deactivatedIds.has(j.id) && !matchedJpIds.has(j.id)
      );
      if (candidates && candidates.length > 0) {
        const bestJp = sortJpPreference(candidates)[0];
        const act = resolvePairDecision(
          bestJp,
          ec,
          jpSeries,
          'EXACT_MAPPED_SERIES',
          NORMAL_COMPENSATION_MULTIPLIER,
          inflationMultiplier,
          rankLookup
        );
        if (tryPushAction(act)) {
          matchedJpIds.add(bestJp.id);
        }
      } else {
        unmatchedEn.push(ec);
      }
    }

    // Passada 2 (FUZZY dentro da série já pareada): subconjunto único ou edit distance pequena
    const remainingJp = jpChars.filter((j) => !deactivatedIds.has(j.id) && !matchedJpIds.has(j.id));
    for (const ec of unmatchedEn) {
      if (deactivatedIds.has(ec.id)) continue;
      const ecToks = normalizeTokensList(ec.name);
      const ecKey = [...ecToks].sort().join(' ');
      if (ecToks.length === 0) continue;

      let bestMatch: { jp: CharRecord; kind: MatchKind } | null = null;

      // 2a. Subconjunto estrito (ex.: "Tsunade" <-> "Tsunade Senju", "Edgar Poe" <-> "Edgar Allan Poe")
      const subsetCandidates: CharRecord[] = [];
      for (const jc of remainingJp) {
        if (deactivatedIds.has(jc.id) || matchedJpIds.has(jc.id)) continue;
        const jcToks = normalizeTokensList(jc.name);
        if (jcToks.length === 0) continue;
        const setE = new Set(ecToks);
        const setJ = new Set(jcToks);
        const smaller = setE.size <= setJ.size ? setE : setJ;
        const larger = setE.size <= setJ.size ? setJ : setE;
        if (smaller.size === larger.size) continue;
        const allIn = [...smaller].every((t) => larger.has(t));
        if (!allIn) continue;
        // Exige pelo menos 1 token de >= 4 letras e unicidade na série JP se for 1 palavra
        const maxLen = Math.max(...[...smaller].map((t) => t.length));
        if (maxLen < 4) continue;
        if (smaller.size === 1) {
          const singleTok = [...smaller][0];
          if ((jpTokenFreq.get(singleTok) ?? 0) > 1) continue;
        }
        subsetCandidates.push(jc);
      }
      if (subsetCandidates.length === 1) {
        bestMatch = { jp: subsetCandidates[0], kind: 'FUZZY_SUBSET' };
      }

      // 2b. Distância de edição pequena (ex.: Yuuta Okkotsu <-> Yuta Okkotsu, Jolyne Kuujou <-> Jolyne Cujoh)
      if (!bestMatch && ecKey.length >= 6) {
        const editCandidates: CharRecord[] = [];
        for (const jc of remainingJp) {
          if (deactivatedIds.has(jc.id) || matchedJpIds.has(jc.id)) continue;
          const jcToks = normalizeTokensList(jc.name);
          const jcKey = [...jcToks].sort().join(' ');
          if (jcKey.length < 6) continue;
          // Mesmo número de tokens e cada par de tokens muito próximo, ou Levenshtein <= 2 no nome completo >= 9 chars
          if (ecToks.length === jcToks.length && ecToks.length >= 2) {
            const sE = [...ecToks].sort();
            const sJ = [...jcToks].sort();
            const maxTokDist = Math.max(...sE.map((t, idx) => levenshtein(t, sJ[idx])));
            const totalDist = sE.reduce((acc, t, idx) => acc + levenshtein(t, sJ[idx]), 0);
            if (maxTokDist <= 1 && totalDist <= 2) {
              editCandidates.push(jc);
              continue;
            }
          }
          if (ecKey.length >= 9 && jcKey.length >= 9 && levenshtein(ecKey, jcKey) <= 2) {
            // Exige mesma letra inicial do primeiro token ordenado ou 1 token idêntico
            const hasExactTok = ecToks.some((t) => t.length >= 4 && jcToks.includes(t));
            if (hasExactTok) {
              editCandidates.push(jc);
            }
          }
        }
        if (editCandidates.length === 1) {
          bestMatch = { jp: editCandidates[0], kind: 'FUZZY_EDIT' };
        }
      }

      if (bestMatch) {
        const act = resolvePairDecision(
          bestMatch.jp,
          ec,
          jpSeries,
          bestMatch.kind,
          NORMAL_COMPENSATION_MULTIPLIER,
          inflationMultiplier,
          rankLookup
        );
        if (tryPushAction(act)) {
          matchedJpIds.add(bestMatch.jp.id);
        }
      }
    }
  }

  // --- CAMADA C: Crossovers reais com {XX} (compensação 5x) ---
  // C1. Crossovers em jogos gacha conhecidos (ex.: Crash Fever: Osamu Dazai {CF} -> Osamu Dazai)
  const nonBraceByFullName = new Map<string, CharRecord[]>();
  for (const c of chars) {
    if (deactivatedIds.has(c.id) || hasBraces(c.name)) continue;
    const tok = normalizeTokenKey(c.name);
    if (!tok || tok.split(' ').length < 2) continue;
    if (!nonBraceByFullName.has(tok)) nonBraceByFullName.set(tok, []);
    nonBraceByFullName.get(tok)!.push(c);
  }

  for (const c of chars) {
    if (deactivatedIds.has(c.id) || !hasBraces(c.name)) continue;
    const baseName = cleanBracesFromName(c.name);
    const tok = normalizeTokenKey(baseName);
    if (!tok || tok.split(' ').length < 2) continue;
    const originals = (nonBraceByFullName.get(tok) ?? []).filter(
      (o) => !deactivatedIds.has(o.id) && o.id !== c.id
    );
    if (originals.length === 0) continue;

    // C1: Série de crossover gacha conhecida -> bate com original de anime/obra (ex.: Osamu Dazai {CF})
    if (GACHA_CROSSOVER_SERIES.has(c.series.toLowerCase())) {
      const bestOrig = sortJpPreference(originals)[0];
      const targetSeries = seriesMap.get(bestOrig.series)?.target ?? bestOrig.series;
      const act = resolvePairDecision(
        bestOrig,
        c,
        targetSeries,
        'CROSSOVER_GACHA',
        CROSSOVER_COMPENSATION_MULTIPLIER,
        inflationMultiplier,
        rankLookup
      );
      tryPushAction(act);
      continue;
    }

    // C2: Mesma franquia (prefixo de série antes de ':' / '(' igual, com >= 6 chars, ex.: Yu-Gi-Oh! ARC-V vs Yu-Gi-Oh! GX)
    const prefC = seriesPrefix(c.series).split(':')[0].replace(/\([^)]*\)/g, '').trim();
    if (prefC.length >= 6) {
      const sameFran = originals.filter((o) => {
        const prefO = seriesPrefix(o.series).split(':')[0].replace(/\([^)]*\)/g, '').trim();
        return (
          prefO.length >= 6 &&
          (prefC === prefO || prefC.startsWith(prefO + ' ') || prefO.startsWith(prefC + ' '))
        );
      });
      if (sameFran.length > 0) {
        const bestOrig = sortJpPreference(sameFran)[0];
        const targetSeries = seriesMap.get(bestOrig.series)?.target ?? bestOrig.series;
        const act = resolvePairDecision(
          bestOrig,
          c,
          targetSeries,
          'CROSSOVER_FRANCHISE',
          CROSSOVER_COMPENSATION_MULTIPLIER,
          inflationMultiplier,
          rankLookup
        );
        tryPushAction(act);
      }
    }
  }

  // Ordenação 100% determinística para revisão visual (sempre a mesma ordem!)
  const KIND_REVIEW_ORDER: Record<MatchKind, number> = {
    FUZZY_EDIT: 1,
    FUZZY_SUBSET: 2,
    CROSSOVER_FRANCHISE: 3,
    CROSSOVER_GACHA: 4,
    EXACT_SAME_SERIES: 5,
    EXACT_MAPPED_SERIES: 6,
  };
  actions.sort((a, b) => {
    const kDiff = KIND_REVIEW_ORDER[a.matchKind] - KIND_REVIEW_ORDER[b.matchKind];
    if (kDiff !== 0) return kDiff;
    const sDiff = a.targetSeries.localeCompare(b.targetSeries);
    if (sDiff !== 0) return sDiff;
    const nDiff = a.winnerName.localeCompare(b.winnerName);
    if (nDiff !== 0) return nDiff;
    const wDiff = a.winnerId.localeCompare(b.winnerId);
    if (wDiff !== 0) return wDiff;
    return a.loserId.localeCompare(b.loserId);
  });
  actions.forEach((a, idx) => {
    a.index = idx + 1;
  });

  // =========================================================================
  // PASSO 3: Renomeação de séries EN -> JP nos personagens sobrando & Limpeza {XX}
  // =========================================================================
  const seriesRenames: Array<{ id: string; name: string; oldSeries: string; newSeries: string }> = [];
  const winnerSeriesUpdated = new Set<string>();
  for (const act of actions) {
    if (act.winnerSeries !== act.targetSeries) {
      winnerSeriesUpdated.add(act.winnerId);
    }
  }

  for (const c of chars) {
    if (deactivatedIds.has(c.id)) continue;
    if (winnerSeriesUpdated.has(c.id)) continue;
    const mapInfo = seriesMap.get(c.series);
    if (mapInfo && mapInfo.target !== c.series) {
      seriesRenames.push({
        id: c.id,
        name: c.name,
        oldSeries: c.series,
        newSeries: mapInfo.target,
      });
    }
  }

  const braceNameCleanups: Array<{ id: string; oldName: string; newName: string; series: string }> = [];
  for (const c of chars) {
    if (deactivatedIds.has(c.id)) continue;
    if (!hasBraces(c.name)) continue;
    const cleaned = cleanBracesFromName(c.name);
    if (cleaned.length > 0 && cleaned !== c.name) {
      braceNameCleanups.push({
        id: c.id,
        oldName: c.name,
        newName: cleaned,
        series: seriesMap.get(c.series)?.target ?? c.series,
      });
    }
  }

  // =========================================================================
  // RESUMO DO PLANO
  // =========================================================================
  const byKind: Record<string, number> = {};
  let totalDivorces = 0;
  let totalDivorceZinthos = 0;
  let totalMigrations = 0;
  let totalInvRefunds = 0;
  let totalInvZinthos = 0;
  const affectedUsers = new Set<string>();

  for (const act of actions) {
    byKind[act.matchKind] = (byKind[act.matchKind] ?? 0) + 1;
    for (const d of act.divorces) {
      totalDivorces++;
      totalDivorceZinthos += d.compensation;
      affectedUsers.add(d.userId);
    }
    if (act.migration) totalMigrations++;
    for (const inv of act.investmentRefunds) {
      totalInvRefunds++;
      totalInvZinthos += inv.refundAmount;
      affectedUsers.add(inv.userId);
    }
  }

  console.log(`\n📊 RESUMO COMPLETO DO PLANO:`);
  console.log(`------------------------------------------------------------------------`);
  console.log(`  • Séries mapeadas (EN/temporada/pontuação -> JP): ${seriesMap.size}`);
  console.log(`  • Personagens duplicados a DESATIVAR (soft-del):  ${actions.length}`);
  for (const [k, v] of Object.entries(byKind).sort((a, b) => b[1] - a[1])) {
    console.log(`      - ${k.padEnd(24)} ${v}`);
  }
  console.log(`  • Migrações de casamento mais antigo p/ JP:       ${totalMigrations}`);
  console.log(`  • Divórcios compensados (10x normal / 5x {XX}):   ${totalDivorces}`);
  console.log(`  • Total Zinthos em compensação de divórcios:      ${totalDivorceZinthos.toLocaleString('pt-BR')} 💜`);
  console.log(`  • Cotas reembolsadas (+5%):                       ${totalInvRefunds} (${totalInvZinthos.toLocaleString('pt-BR')} 💜)`);
  console.log(`  • Jogadores distintos compensados/reembolsados:   ${affectedUsers.size}`);
  console.log(`  • Sobras em séries EN renomeadas p/ série JP:     ${seriesRenames.length}`);
  console.log(`  • Nomes legítimos limpos de sufixo {XX}:          ${braceNameCleanups.length}`);
  console.log(`------------------------------------------------------------------------`);

  if (reportPath) {
    const reportObj = {
      generatedAt: new Date().toISOString(),
      mode: isApply ? 'APPLY' : 'DRY_RUN',
      inflationMultiplier,
      summary: {
        mappedSeriesCount: seriesMap.size,
        deactivatedCount: actions.length,
        byKind,
        totalMigrations,
        totalDivorces,
        totalDivorceZinthos,
        totalInvRefunds,
        totalInvZinthos,
        affectedUsersCount: affectedUsers.size,
        seriesRenamesCount: seriesRenames.length,
        braceNameCleanupsCount: braceNameCleanups.length,
      },
      mappedSeries: [...seriesMap.entries()].map(([en, info]) => ({ en, ...info })),
      fuzzyMatches: actions.filter(
        (a) => a.matchKind === 'FUZZY_SUBSET' || a.matchKind === 'FUZZY_EDIT'
      ),
      crossoverMatches: actions.filter(
        (a) => a.matchKind === 'CROSSOVER_GACHA' || a.matchKind === 'CROSSOVER_FRANCHISE'
      ),
      migrations: actions.filter((a) => a.migration !== null),
      investmentRefunds: actions.flatMap((a) => a.investmentRefunds),
      actions,
      seriesRenamesSample: seriesRenames.slice(0, 100),
      braceNameCleanupsSample: braceNameCleanups.slice(0, 100),
    };
    fs.writeFileSync(reportPath, JSON.stringify(reportObj, null, 2), 'utf8');
    console.log(`📄 Relatório detalhado salvo em: ${reportPath}`);
  }

  if (!isApply) {
    console.log(`\nℹ️  Modo Dry-Run concluído. NENHUM dado foi alterado no banco.`);
    console.log(`Para aplicar, execute:\n  docker exec waifuletes-api npx tsx scripts/deduplicateRound2.ts --apply\n`);
    await prisma.$disconnect();
    process.exit(0);
  }

  // =========================================================================
  // APLICAÇÃO REAL (--apply) EM LOTES TRANSACIONAIS
  // =========================================================================
  console.log(`\n🔥 Aplicando alterações no PostgreSQL...`);
  const startTime = Date.now();
  const currency = `${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}`;
  const bonusPct = Math.round((INVESTMENT_REFUND_RATE - 1) * 100);

  // 1. Ações de deduplicação (em lotes de 50 ações por transação)
  const BATCH_SIZE = 50;
  for (let i = 0; i < actions.length; i += BATCH_SIZE) {
    const batch = actions.slice(i, i + BATCH_SIZE);
    await prisma.$transaction(
      async (tx) => {
        for (const act of batch) {
          // 1a. Atualiza série/rank e recebe fotos + outras séries doadas do perdedor se necessário
          const winnerUpdate: {
            series?: string;
            rank?: number;
            imageUrls?: string[];
            otherSeries?: string[];
            updatedAt: Date;
          } = {
            updatedAt: new Date(),
          };
          let needWinnerUpdate = false;
          if (act.targetSeries && act.winnerSeries !== act.targetSeries) {
            winnerUpdate.series = act.targetSeries;
            needWinnerUpdate = true;
          }
          if (act.inheritRank !== null && act.winnerRank === null) {
            winnerUpdate.rank = act.inheritRank;
            needWinnerUpdate = true;
          }
          const hasDonatedImgs = act.donatedImages && act.donatedImages.length > 0;
          const hasDonatedSeries = act.donatedSeries && act.donatedSeries.length > 0;
          if (hasDonatedImgs || hasDonatedSeries) {
            const currentWinner = await tx.character.findUnique({
              where: { id: act.winnerId },
              select: { imageUrls: true, otherSeries: true },
            });

            if (hasDonatedImgs) {
              const mergedImgs = [...(currentWinner?.imageUrls ?? [])];
              const existingImgs = new Set(mergedImgs.map((u) => u.trim()));
              let addedImgs = 0;
              for (const img of act.donatedImages) {
                if (!existingImgs.has(img)) {
                  mergedImgs.push(img);
                  existingImgs.add(img);
                  addedImgs++;
                }
              }
              if (addedImgs > 0) {
                winnerUpdate.imageUrls = mergedImgs;
                needWinnerUpdate = true;
              }
            }

            if (hasDonatedSeries) {
              const mergedSeries = [...(currentWinner?.otherSeries ?? [])];
              const targetNorm = normalizeSeriesPunctuation(act.targetSeries);
              const existingSeries = new Set([
                targetNorm,
                ...mergedSeries.map((s) => normalizeSeriesPunctuation(s)),
              ]);
              let addedSeries = 0;
              for (const s of act.donatedSeries) {
                const norm = normalizeSeriesPunctuation(s);
                if (norm && !existingSeries.has(norm)) {
                  mergedSeries.push(s);
                  existingSeries.add(norm);
                  addedSeries++;
                }
              }
              if (addedSeries > 0) {
                winnerUpdate.otherSeries = mergedSeries;
                needWinnerUpdate = true;
              }
            }
          }
          if (needWinnerUpdate) {
            await tx.character.update({
              where: { id: act.winnerId },
              data: winnerUpdate,
            });
          }

          // 1b. Processa divórcios + compensações (10x / 5x)
          for (const d of act.divorces) {
            await tx.haremEntry.delete({ where: { id: d.haremEntryId } });
            await tx.soulmate.deleteMany({
              where: { userId: d.userId, characterId: d.characterId },
            });

            if (d.compensation > 0) {
              await tx.user.update({
                where: { id: d.userId },
                data: { kakera: { increment: d.compensation } },
              });
              await tx.kakeraTransaction.create({
                data: {
                  userId: d.userId,
                  amount: d.compensation,
                  reason: 'ADMIN_GRANT',
                  metadata: {
                    source: 'dedup_round2_compensation',
                    matchKind: act.matchKind,
                    deactivatedCharacterId: act.loserId,
                    deactivatedCharacterName: act.loserName,
                    deactivatedCharacterSeries: act.loserSeries,
                    keptCharacterId: act.winnerId,
                    keptCharacterName: act.winnerName,
                    keptCharacterSeries: act.targetSeries,
                    rarity: d.rarity,
                    keysAccumulated: d.keys,
                    isSoulmate: d.isSoulmate,
                    inflationMultiplier,
                    rankMultiplier: d.rankMultiplier,
                    divorceValue: d.divorceValue,
                    compensationMultiplier: d.multiplier,
                    compensationAmount: d.compensation,
                  },
                },
              });
            }

            await tx.userNotification.create({
              data: {
                userId: d.userId,
                type: 'SYSTEM',
                title: 'Duplicata removida do catálogo',
                message: `${d.characterName} (${d.characterSeries}) era uma duplicata e foi removido do catálogo. Você recebeu ${d.compensation.toLocaleString('pt-BR')} ${currency} de compensação (${d.multiplier}x o valor atual do divórcio).`,
                metadata: {
                  source: 'dedup_round2_compensation',
                  characterId: d.characterId,
                  keptCharacterId: act.winnerId,
                  compensation: d.compensation,
                  multiplier: d.multiplier,
                },
              },
            });
          }

          // 1c. Migra casamento mais antigo para o registro JP (se aplicável)
          if (act.migration) {
            const mig = act.migration;
            await tx.haremEntry.update({
              where: { id: mig.fromHaremEntryId },
              data: { characterId: mig.toCharacterId },
            });
            if (mig.hasSoulmate) {
              await tx.soulmate.deleteMany({
                where: { userId: mig.userId, characterId: mig.toCharacterId },
              });
              await tx.soulmate.updateMany({
                where: { userId: mig.userId, characterId: mig.fromCharacterId },
                data: { characterId: mig.toCharacterId },
              });
            }
            await tx.userNotification.create({
              data: {
                userId: mig.userId,
                type: 'SYSTEM',
                title: 'Personagem unificado para versão oficial',
                message: `Sua versão de ${act.loserName} (${act.loserSeries}) foi unificada com a versão oficial em japonês (${act.winnerName} — ${act.targetSeries}), mantendo seu casamento e suas ${mig.keys} chave(s).`,
                metadata: {
                  source: 'dedup_round2_migration',
                  fromCharacterId: mig.fromCharacterId,
                  toCharacterId: mig.toCharacterId,
                },
              },
            });
          }

          // 1d. Reembolsa cotas (+5%) de qualquer investidor no personagem removido
          for (const inv of act.investmentRefunds) {
            await tx.characterInvestment.delete({ where: { id: inv.investmentId } });
            if (inv.refundAmount > 0) {
              await tx.user.update({
                where: { id: inv.userId },
                data: { kakera: { increment: inv.refundAmount } },
              });
              await tx.kakeraTransaction.create({
                data: {
                  userId: inv.userId,
                  amount: inv.refundAmount,
                  reason: 'MARKET_REFUND',
                  metadata: {
                    source: 'dedup_round2_investment_refund',
                    characterId: inv.characterId,
                    characterName: inv.characterName,
                    shares: inv.shares,
                    totalInvested: inv.totalInvested,
                    refundRate: INVESTMENT_REFUND_RATE,
                    bonusAmount: inv.bonusAmount,
                    refundAmount: inv.refundAmount,
                  },
                },
              });
            }
            await tx.userNotification.create({
              data: {
                userId: inv.userId,
                type: 'SYSTEM',
                title: 'Cotas reembolsadas',
                message: `${inv.characterName} foi removido na limpeza de duplicatas. Suas ${inv.shares} cota(s) foram devolvidas com ${inv.refundAmount.toLocaleString('pt-BR')} ${currency} (valor investido + ${bonusPct}% de bônus).`,
                metadata: {
                  source: 'dedup_round2_investment_refund',
                  characterId: inv.characterId,
                  shares: inv.shares,
                  totalInvested: inv.totalInvested,
                  refundAmount: inv.refundAmount,
                },
              },
            });
          }

          // 1e. Cancela anúncios ativos e propostas pendentes do perdedor
          const activeListings = await tx.marketListing.findMany({
            where: { characterId: act.loserId, status: ListingStatus.ACTIVE },
            select: { id: true },
          });
          if (activeListings.length > 0) {
            const listingIds = activeListings.map((l) => l.id);
            await tx.marketOffer.updateMany({
              where: { listingId: { in: listingIds }, status: OfferStatus.PENDING },
              data: {
                status: OfferStatus.CANCELLED,
                cancelReason: 'Personagem removido por deduplicação do catálogo.',
              },
            });
            await tx.marketListing.updateMany({
              where: { id: { in: listingIds } },
              data: { status: ListingStatus.CANCELLED },
            });
          }

          // 1f. Limpa vínculos voláteis do perdedor (mantém characterSuggestion para auditoria)
          await tx.soulmate.deleteMany({ where: { characterId: act.loserId } });
          await tx.wishlistEntry.deleteMany({ where: { characterId: act.loserId } });
          await tx.characterCovet.deleteMany({ where: { characterId: act.loserId } });
          await tx.marketListingNotification.deleteMany({ where: { characterId: act.loserId } });
          await tx.groupDisabledSeries.deleteMany({ where: { characterId: act.loserId } });

          // 1g. Soft-delete do perdedor
          await tx.character.update({
            where: { id: act.loserId },
            data: { isActive: false, claimCount: 0, updatedAt: new Date() },
          });
        }
      },
      { maxWait: 30000, timeout: 120000 }
    );

    if ((i + batch.length) % 250 === 0 || i + batch.length === actions.length) {
      console.log(`   Progresso deduplicação: ${i + batch.length}/${actions.length}...`);
    }
  }

  // 2. Renomear sobras de séries em Inglês para o título Japonês (preservando a série antiga em other_series)
  const renameGroups = new Map<string, { oldSeries: string; newSeries: string; ids: string[] }>();
  for (const r of seriesRenames) {
    const key = `${r.oldSeries}|||${r.newSeries}`;
    if (!renameGroups.has(key)) {
      renameGroups.set(key, { oldSeries: r.oldSeries, newSeries: r.newSeries, ids: [] });
    }
    renameGroups.get(key)!.ids.push(r.id);
  }
  for (const grp of renameGroups.values()) {
    const cleanOld = grp.oldSeries.replace(/\\'/g, "'").trim();
    const keepOldInOther =
      cleanOld.length > 0 &&
      normalizeSeriesPunctuation(cleanOld) !== normalizeSeriesPunctuation(grp.newSeries);

    if (keepOldInOther) {
      await prisma.$executeRaw`
        UPDATE characters
        SET
          series = ${grp.newSeries},
          other_series = CASE
            WHEN ${cleanOld} = ANY(other_series) THEN other_series
            ELSE array_append(other_series, ${cleanOld})
          END,
          "updatedAt" = NOW()
        WHERE id = ANY(${grp.ids}::text[])
      `;
    } else {
      await prisma.character.updateMany({
        where: { id: { in: grp.ids } },
        data: { series: grp.newSeries, updatedAt: new Date() },
      });
    }
  }
  console.log(`✅ Renomeados ${seriesRenames.length} personagens remanescentes para séries em Japonês (com preservação em other_series).`);

  // 3. Limpar sufixo {XX} dos nomes legítimos (em lotes de 200)
  const CLEAN_BATCH = 200;
  for (let i = 0; i < braceNameCleanups.length; i += CLEAN_BATCH) {
    const batch = braceNameCleanups.slice(i, i + CLEAN_BATCH);
    await prisma.$transaction(
      batch.map((item) =>
        prisma.character.update({
          where: { id: item.id },
          data: { name: item.newName, updatedAt: new Date() },
        })
      )
    );
    if ((i + batch.length) % 5000 === 0 || i + batch.length === braceNameCleanups.length) {
      console.log(`   Progresso limpeza {XX}: ${i + batch.length}/${braceNameCleanups.length}...`);
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n🎉 CONCLUÍDO EM ${elapsed}s!`);
  console.log(`   - Duplicatas desativadas (soft-delete): ${actions.length}`);
  console.log(`   - Casamentos migrados p/ JP:            ${totalMigrations}`);
  console.log(`   - Divórcios compensados:                ${totalDivorces} (${totalDivorceZinthos.toLocaleString('pt-BR')} Zinthos)`);
  console.log(`   - Cotas reembolsadas (+5%):             ${totalInvRefunds} (${totalInvZinthos.toLocaleString('pt-BR')} Zinthos)`);
  console.log(`   - Séries EN restantes renomeadas p/ JP: ${seriesRenames.length}`);
  console.log(`   - Nomes legítimos limpos de {XX}:       ${braceNameCleanups.length}\n`);

  await prisma.$disconnect();
  process.exit(0);
}

run().catch(async (err) => {
  console.error('❌ Erro fatal na deduplicação:', err);
  await prisma.$disconnect();
  process.exit(1);
});
