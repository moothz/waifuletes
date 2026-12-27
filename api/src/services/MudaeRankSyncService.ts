import { PrismaClient, Rarity } from '@prisma/client';
import { Redis } from 'ioredis';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CharacterService } from './CharacterService.js';
import { DomainError } from '../errors/DomainError.js';
import { withBusinessSpan, withSpan, setAttrs, addEvent } from '../telemetry.js';

const execFileAsync = promisify(execFile);

export const MUDAE_RARITY_BANDS = {
  LEGENDARY_MAX: 4466,
  EPIC_MAX: 20701,
  RARE_MAX: 62128,
  UNCOMMON_MAX: 76135,
} as const;

export const RARITY_ORDER: Record<Rarity, number> = {
  COMMON: 1,
  UNCOMMON: 2,
  RARE: 3,
  EPIC: 4,
  LEGENDARY: 5,
};

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const REDIS_LOCK_KEY = 'mudae:rank_sync:lock';
const REDIS_STATUS_KEY = 'mudae:rank_sync:status';
const REDIS_NOT_FOUND_PREFIX = 'mudae:rank_sync:notfound:';
const LOCK_TTL_SECONDS = 60 * 30; // 30 min, renovado durante a execução
const NOT_FOUND_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 dias sem reconsultar o mesmo órfão

export type MudaeSyncMode = 'full' | 'backfill' | 'targeted';

export interface MudaeSearchItem {
  name: string;
  series: string;
  rank: number;
}

export interface MudaeSearchResponse {
  results: MudaeSearchItem[];
}

export type MudaeFetcher = (url: string) => Promise<MudaeSearchResponse>;

export interface MudaeSyncOptions {
  mode?: MudaeSyncMode;
  dryRun?: boolean;
  onlyMissing?: boolean;
  updateRarity?: boolean;
  allowDowngrade?: boolean;
  maxPages?: number;
  startPage?: number;
  includeTargetedLookup?: boolean;
  maxTargetedLookups?: number;
  pageDelayMs?: number;
  targetedDelayMs?: number;
  force?: boolean;
}

export interface MudaeSyncSummary {
  mode: MudaeSyncMode;
  dryRun: boolean;
  onlyMissing: boolean;
  updateRarity: boolean;
  allowDowngrade: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  pagesProcessed: number;
  mudaeItemsSeen: number;
  matchedCount: number;
  ranksUpdated: number;
  raritiesChanged: number;
  rarityTransitions: Record<string, number>;
  targetedChecked: number;
  targetedFound: number;
  targetedNotFound: number;
  waifuRanksRecalculated: number;
  errorsCount: number;
}

export interface MudaeSyncStatus {
  running: boolean;
  phase: 'idle' | 'loading_catalog' | 'scanning_pages' | 'targeted_lookup' | 'recalculating_ranks' | 'done' | 'error';
  mode?: MudaeSyncMode;
  dryRun?: boolean;
  startedAt?: string;
  updatedAt: string;
  pagesProcessed?: number;
  maxPages?: number;
  matchedCount?: number;
  ranksUpdated?: number;
  raritiesChanged?: number;
  targetedChecked?: number;
  targetedFound?: number;
  lastError?: string | null;
  lastSummary?: MudaeSyncSummary | null;
}

interface CatalogEntry {
  id: string;
  name: string;
  series: string;
  otherSeries: string[];
  rank: number | null;
  baseRarity: Rarity;
  promotedRarityFloor?: Rarity | null;
  tags: string[];
  normSeriesList: string[];
}

export function normalizeName(str: string | null | undefined): string {
  if (!str) return '';
  return str
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function invertTwoWordName(str: string | null | undefined): string | null {
  if (!str) return null;
  const parts = str
    .toString()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const inverted = normalizeName(`${parts[1]} ${parts[0]}`);
  return inverted || null;
}

export function cleanSeriesTitle(title: string | null | undefined): string {
  if (!title) return '';
  return (
    title
      .replace(/:\s*Season\s*\d+.*$/i, '')
      .replace(/\s+Season\s*\d+.*$/i, '')
      .replace(/:\s*Part\s*\d+.*$/i, '')
      .replace(/\s+Part\s*\d+.*$/i, '')
      .replace(/:\s*The Final Season.*$/i, '')
      .replace(/\s+Final Season.*$/i, '')
      .replace(/:\s*(?:2nd|3rd|4th|5th)\s+Season.*$/i, '')
      .replace(/\s+\b(II|III|IV|V|VI)\b.*$/i, '')
      .replace(/\s+\b\d+\b$/i, '')
      .replace(/\s*OVAs?.*$/i, '')
      .replace(/\s*Specials?.*$/i, '')
      .trim() || title
  );
}

export function normalizeSeries(series: string | null | undefined): string {
  if (!series) return '';
  return cleanSeriesTitle(series)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

/**
 * Converte um rank do Mudae para a raridade correspondente nas faixas oficiais do Waifuletes.
 */
export function getRarityForMudaeRank(rank: number | null | undefined): Rarity | null {
  if (rank == null || !Number.isFinite(rank) || rank <= 0) return null;
  if (rank <= MUDAE_RARITY_BANDS.LEGENDARY_MAX) return Rarity.LEGENDARY;
  if (rank <= MUDAE_RARITY_BANDS.EPIC_MAX) return Rarity.EPIC;
  if (rank <= MUDAE_RARITY_BANDS.RARE_MAX) return Rarity.RARE;
  if (rank <= MUDAE_RARITY_BANDS.UNCOMMON_MAX) return Rarity.UNCOMMON;
  return Rarity.COMMON;
}

/**
 * Decide a próxima raridade ao atualizar o rank Mudae.
 * Por padrão (allowDowngrade = false), apenas promove (nunca rebaixa).
 */
export function resolveNextRarity(
  current: Rarity,
  rank: number | null | undefined,
  allowDowngrade: boolean = false,
  promotedRarityFloor?: Rarity | null
): Rarity | null {
  const target = getRarityForMudaeRank(rank);
  if (!target || target === current) return null;
  if (!allowDowngrade && RARITY_ORDER[target] < RARITY_ORDER[current]) {
    return null;
  }
  if (promotedRarityFloor && RARITY_ORDER[target] < RARITY_ORDER[promotedRarityFloor]) {
    return null;
  }
  return target;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function defaultMudaeFetcher(url: string): Promise<MudaeSearchResponse> {
  const args = [
    '-sS',
    '--fail-with-body',
    '--max-time',
    '15',
    url,
    '-H',
    `User-Agent: ${USER_AGENT}`,
    '-H',
    'Accept: application/json, text/plain, */*',
    '-H',
    'Referer: https://mudae.net/search?type=character',
  ];

  const { stdout } = await execFileAsync('curl', args, { maxBuffer: 5 * 1024 * 1024, timeout: 18000 });
  const text = stdout.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) {
    throw new Error(`Resposta não-JSON do Mudae: ${text.slice(0, 80)}`);
  }
  const parsed = JSON.parse(text);
  const results = Array.isArray(parsed?.results) ? parsed.results : Array.isArray(parsed) ? parsed : [];
  return { results };
}

export class MudaeRankSyncService {
  private lastStatus: MudaeSyncStatus = {
    running: false,
    phase: 'idle',
    updatedAt: new Date().toISOString(),
    lastError: null,
    lastSummary: null,
  };
  private inProcessRunning = false;

  constructor(
    private prisma: PrismaClient,
    private characterService: CharacterService,
    private redis?: Redis,
    private deps?: {
      fetcher?: MudaeFetcher;
      onCatalogUpdated?: () => void;
      logger?: {
        info: (obj: any, msg?: string) => void;
        warn: (obj: any, msg?: string) => void;
        error: (obj: any, msg?: string) => void;
      };
    }
  ) {}

  private get fetcher(): MudaeFetcher {
    return this.deps?.fetcher ?? defaultMudaeFetcher;
  }

  async getStatus(): Promise<MudaeSyncStatus> {
    if (this.redis) {
      try {
        const raw = await this.redis.get(REDIS_STATUS_KEY);
        if (raw) {
          return JSON.parse(raw) as MudaeSyncStatus;
        }
      } catch {
        // fallback para estado em memória
      }
    }
    return this.lastStatus;
  }

  private async saveStatus(patch: Partial<MudaeSyncStatus>): Promise<void> {
    this.lastStatus = {
      ...this.lastStatus,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    if (this.redis) {
      try {
        await this.redis.set(REDIS_STATUS_KEY, JSON.stringify(this.lastStatus), 'EX', 60 * 60 * 24 * 7);
      } catch {
        // não interrompe o sync por falha no Redis de status
      }
    }
  }

  private async acquireLock(): Promise<boolean> {
    if (this.inProcessRunning) return false;
    if (this.redis) {
      const ok = await this.redis.set(REDIS_LOCK_KEY, String(Date.now()), 'EX', LOCK_TTL_SECONDS, 'NX');
      if (ok !== 'OK') return false;
    }
    this.inProcessRunning = true;
    return true;
  }

  private async refreshLock(): Promise<void> {
    if (this.redis) {
      await this.redis.expire(REDIS_LOCK_KEY, LOCK_TTL_SECONDS).catch(() => {});
    }
  }

  private async releaseLock(): Promise<void> {
    this.inProcessRunning = false;
    if (this.redis) {
      await this.redis.del(REDIS_LOCK_KEY).catch(() => {});
    }
  }

  private async fetchWithRetry(url: string, maxRetries = 4): Promise<MudaeSearchResponse> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await this.fetcher(url);
      } catch (err) {
        lastErr = err;
        if (attempt < maxRetries) {
          await sleep(attempt * 1500);
        }
      }
    }
    throw lastErr;
  }

  private buildIndexes(entries: CatalogEntry[]) {
    const indexExact = new Map<string, CatalogEntry>();
    const indexByName = new Map<string, CatalogEntry[]>();

    const addName = (key: string, entry: CatalogEntry) => {
      if (!key) return;
      const list = indexByName.get(key);
      if (list) {
        if (!list.includes(entry)) list.push(entry);
      } else {
        indexByName.set(key, [entry]);
      }
    };

    for (const entry of entries) {
      const n = normalizeName(entry.name);
      const inv = invertTwoWordName(entry.name);
      addName(n, entry);
      if (inv && inv !== n) addName(inv, entry);

      for (const s of entry.normSeriesList) {
        if (n && s && !indexExact.has(`${n}::${s}`)) {
          indexExact.set(`${n}::${s}`, entry);
        }
        if (inv && s && !indexExact.has(`${inv}::${s}`)) {
          indexExact.set(`${inv}::${s}`, entry);
        }
      }
    }

    return { indexExact, indexByName };
  }

  private findMatchInIndexes(
    item: MudaeSearchItem,
    indexExact: Map<string, CatalogEntry>,
    indexByName: Map<string, CatalogEntry[]>
  ): CatalogEntry | null {
    const n = normalizeName(item.name);
    const inv = invertTwoWordName(item.name);
    const s = normalizeSeries(item.series);
    if (!n) return null;

    if (s) {
      const exact = indexExact.get(`${n}::${s}`) ?? (inv ? indexExact.get(`${inv}::${s}`) : undefined);
      if (exact) return exact;
    }

    const candidates = indexByName.get(n) ?? (inv ? indexByName.get(inv) : undefined);
    if (!candidates || candidates.length === 0) return null;

    if (s && s.length >= 4) {
      const fuzzy = candidates.find((c) =>
        c.normSeriesList.some((cs) => cs.length >= 4 && (cs.includes(s) || s.includes(cs)))
      );
      if (fuzzy) return fuzzy;
    }

    return null;
  }

  private findBestMudaeCandidateForCharacter(
    char: CatalogEntry,
    results: MudaeSearchItem[]
  ): MudaeSearchItem | null {
    const targetName = normalizeName(char.name);
    const targetInv = invertTwoWordName(char.name);
    if (!targetName) return null;

    // 1. Nome (ou invertido) + série exata
    for (const item of results) {
      const rank = Number(item?.rank);
      if (!Number.isInteger(rank) || rank <= 0) continue;
      const mn = normalizeName(item.name);
      if (mn !== targetName && mn !== targetInv) continue;
      const ms = normalizeSeries(item.series);
      if (ms && char.normSeriesList.includes(ms)) {
        return { name: item.name, series: item.series, rank };
      }
    }

    // 2. Nome (ou invertido) + série por substring (>= 4 chars)
    for (const item of results) {
      const rank = Number(item?.rank);
      if (!Number.isInteger(rank) || rank <= 0) continue;
      const mn = normalizeName(item.name);
      if (mn !== targetName && mn !== targetInv) continue;
      const ms = normalizeSeries(item.series);
      if (ms && ms.length >= 4 && char.normSeriesList.some((cs) => cs.length >= 4 && (cs.includes(ms) || ms.includes(cs)))) {
        return { name: item.name, series: item.series, rank };
      }
    }

    return null;
  }

  /**
   * Executa sincronização de ranks do Mudae (varredura paginada e/ou backfill direcionado),
   * ajusta raridade dentro das faixas oficiais (se habilitado) e recalcula o rank interno.
   */
  async runSync(options: MudaeSyncOptions = {}): Promise<MudaeSyncSummary> {
    const mode: MudaeSyncMode = options.mode ?? 'full';
    const dryRun = Boolean(options.dryRun ?? false);
    const onlyMissing = options.onlyMissing ?? mode === 'backfill';
    const updateRarity = options.updateRarity ?? true;
    const allowDowngrade = Boolean(options.allowDowngrade ?? false);
    const maxPages = Math.max(0, Math.min(10000, options.maxPages ?? (mode === 'targeted' ? 0 : 5000)));
    const startPage = Math.max(0, options.startPage ?? 0);
    const includeTargetedLookup = options.includeTargetedLookup ?? (mode === 'backfill' || mode === 'targeted');
    const maxTargetedLookups = Math.max(0, Math.min(5000, options.maxTargetedLookups ?? 500));
    const pageDelayMs = Math.max(0, options.pageDelayMs ?? 80);
    const targetedDelayMs = Math.max(0, options.targetedDelayMs ?? 150);
    const force = Boolean(options.force ?? false);

    return withBusinessSpan(
      'mudae rank_sync',
      {
        'waifu.mudae_sync.mode': mode,
        'waifu.mudae_sync.dry_run': dryRun,
        'waifu.mudae_sync.only_missing': onlyMissing,
        'waifu.mudae_sync.update_rarity': updateRarity,
      },
      async () => {
        const locked = await this.acquireLock();
        if (!locked) {
          throw new DomainError(
            'MUDAE_SYNC_ALREADY_RUNNING',
            'Já existe uma sincronização de ranks do Mudae em andamento.',
            409
          );
        }

        const startedAtDate = new Date();
        const startedAt = startedAtDate.toISOString();
        let pagesProcessed = 0;
        let mudaeItemsSeen = 0;
        let matchedCount = 0;
        let ranksUpdated = 0;
        let raritiesChanged = 0;
        let targetedChecked = 0;
        let targetedFound = 0;
        let targetedNotFound = 0;
        let errorsCount = 0;
        let waifuRanksRecalculated = 0;
        const rarityTransitions: Record<string, number> = {};

        const pendingUpdates = new Map<
          string,
          { id: string; rank: number; tags: string[]; baseRarity?: Rarity }
        >();

        const flushBatch = async (forceFlush = false) => {
          if (dryRun) return;
          if (!forceFlush && pendingUpdates.size < 250) return;
          if (pendingUpdates.size === 0) return;

          const chunk = Array.from(pendingUpdates.values());
          pendingUpdates.clear();

          await withSpan('mudae rank_sync.flush_batch', { attributes: { 'waifu.mudae_sync.batch_size': chunk.length } }, async () => {
            await this.prisma.$transaction(
              chunk.map((item) =>
                this.prisma.character.update({
                  where: { id: item.id },
                  data: {
                    rank: item.rank,
                    tags: item.tags,
                    ...(item.baseRarity ? { baseRarity: item.baseRarity } : {}),
                  },
                })
              )
            );
          });
        };

        const queueCharacterUpdate = (entry: CatalogEntry, newRank: number) => {
          if (onlyMissing && entry.rank !== null) return;

          const rankChanged = entry.rank !== newRank;
          const nextRarity = updateRarity
            ? resolveNextRarity(entry.baseRarity, newRank, allowDowngrade, entry.promotedRarityFloor)
            : null;
          if (!rankChanged && !nextRarity) return;

          const newTags = Array.isArray(entry.tags)
            ? entry.tags.filter((t) => !t.startsWith('mudae-rank:'))
            : [];
          newTags.push(`mudae-rank:${newRank}`);

          if (rankChanged) {
            ranksUpdated++;
            entry.rank = newRank;
          }
          if (nextRarity) {
            raritiesChanged++;
            const key = `${entry.baseRarity}->${nextRarity}`;
            rarityTransitions[key] = (rarityTransitions[key] || 0) + 1;
            entry.baseRarity = nextRarity;
          }
          entry.tags = newTags;

          pendingUpdates.set(entry.id, {
            id: entry.id,
            rank: newRank,
            tags: newTags,
            ...(nextRarity ? { baseRarity: nextRarity } : {}),
          });
        };

        try {
          await this.saveStatus({
            running: true,
            phase: 'loading_catalog',
            mode,
            dryRun,
            startedAt,
            pagesProcessed: 0,
            maxPages,
            matchedCount: 0,
            ranksUpdated: 0,
            raritiesChanged: 0,
            targetedChecked: 0,
            targetedFound: 0,
            lastError: null,
          });

          const rawChars = await this.prisma.character.findMany({
            where: {
              isActive: true,
              isMythic: false,
            },
            select: {
              id: true,
              name: true,
              series: true,
              otherSeries: true,
              rank: true,
              baseRarity: true,
              promotedRarityFloor: true,
              tags: true,
            },
          });

          const entries: CatalogEntry[] = rawChars.map((c) => {
            const allSeries = [c.series, ...(Array.isArray(c.otherSeries) ? c.otherSeries : [])];
            const normSeriesList = Array.from(new Set(allSeries.map((s) => normalizeSeries(s)).filter(Boolean)));
            return {
              id: c.id,
              name: c.name,
              series: c.series,
              otherSeries: Array.isArray(c.otherSeries) ? c.otherSeries : [],
              rank: c.rank,
              baseRarity: c.baseRarity,
              promotedRarityFloor: c.promotedRarityFloor,
              tags: Array.isArray(c.tags) ? c.tags : [],
              normSeriesList,
            };
          });

          const { indexExact, indexByName } = this.buildIndexes(entries);

          // Fase 1: Varredura paginada do Mudae
          if (maxPages > 0) {
            await this.saveStatus({ phase: 'scanning_pages' });
            let consecutiveErrors = 0;

            for (let page = startPage; page < startPage + maxPages; page++) {
              try {
                const url = `https://mudae.net/api/search?currentPage=${page}&type=character`;
                const data = await this.fetchWithRetry(url);
                consecutiveErrors = 0;
                pagesProcessed++;

                if (!data || !Array.isArray(data.results) || data.results.length === 0) {
                  addEvent('mudae.scan.end_of_results', { page });
                  break;
                }

                for (const item of data.results) {
                  const rank = Number(item?.rank);
                  if (!Number.isInteger(rank) || rank <= 0) continue;
                  mudaeItemsSeen++;

                  const match = this.findMatchInIndexes(item, indexExact, indexByName);
                  if (match) {
                    matchedCount++;
                    queueCharacterUpdate(match, rank);
                  }
                }

                await flushBatch(false);

                if (pagesProcessed % 50 === 0) {
                  await this.refreshLock();
                  await this.saveStatus({
                    pagesProcessed,
                    matchedCount,
                    ranksUpdated,
                    raritiesChanged,
                  });
                }

                await sleep(pageDelayMs);
              } catch (err: any) {
                errorsCount++;
                consecutiveErrors++;
                this.deps?.logger?.warn(
                  { page, err: err?.message || String(err), consecutiveErrors },
                  'Falha ao consultar página do Mudae'
                );
                if (consecutiveErrors >= 5) {
                  addEvent('mudae.scan.aborted_errors', { page, consecutiveErrors });
                  break;
                }
                await sleep(2500);
              }
            }

            await flushBatch(true);
          }

          // Fase 2: Backfill direcionado por nome para personagens ainda sem rank
          if (includeTargetedLookup && maxTargetedLookups > 0) {
            await this.saveStatus({
              phase: 'targeted_lookup',
              pagesProcessed,
              matchedCount,
              ranksUpdated,
              raritiesChanged,
            });

            const missingRankEntries = entries.filter((e) => e.rank === null);
            let consecutiveErrors = 0;

            for (const entry of missingRankEntries) {
              if (targetedChecked >= maxTargetedLookups) break;

              if (!force && this.redis) {
                const recentlyMissed = await this.redis.get(`${REDIS_NOT_FOUND_PREFIX}${entry.id}`).catch(() => null);
                if (recentlyMissed) continue;
              }

              targetedChecked++;
              try {
                const url = `https://mudae.net/api/search?search=${encodeURIComponent(entry.name)}&type=character`;
                const data = await this.fetchWithRetry(url, 3);
                consecutiveErrors = 0;

                const found = this.findBestMudaeCandidateForCharacter(entry, data.results || []);
                if (found) {
                  targetedFound++;
                  matchedCount++;
                  queueCharacterUpdate(entry, found.rank);
                } else {
                  targetedNotFound++;
                  if (!dryRun && this.redis) {
                    await this.redis
                      .set(`${REDIS_NOT_FOUND_PREFIX}${entry.id}`, '1', 'EX', NOT_FOUND_TTL_SECONDS)
                      .catch(() => {});
                  }
                }

                await flushBatch(false);

                if (targetedChecked % 50 === 0) {
                  await this.refreshLock();
                  await this.saveStatus({
                    targetedChecked,
                    targetedFound,
                    ranksUpdated,
                    raritiesChanged,
                  });
                }

                await sleep(targetedDelayMs);
              } catch (err: any) {
                errorsCount++;
                consecutiveErrors++;
                this.deps?.logger?.warn(
                  { err: err?.message || String(err), consecutiveErrors },
                  'Falha na busca direcionada no Mudae'
                );
                if (consecutiveErrors >= 5) {
                  addEvent('mudae.targeted.aborted_errors', { consecutiveErrors });
                  break;
                }
                await sleep(2500);
              }
            }

            await flushBatch(true);
          }

          // Fase 3: Recalcular rank interno e invalidar cache do pool se houve mudanças reais
          if (!dryRun && (ranksUpdated > 0 || raritiesChanged > 0)) {
            await this.saveStatus({
              phase: 'recalculating_ranks',
              pagesProcessed,
              matchedCount,
              ranksUpdated,
              raritiesChanged,
              targetedChecked,
              targetedFound,
            });
            waifuRanksRecalculated = await this.characterService.recalculateAllWaifuRanks();
            this.deps?.onCatalogUpdated?.();
          }

          const finishedAtDate = new Date();
          const summary: MudaeSyncSummary = {
            mode,
            dryRun,
            onlyMissing,
            updateRarity,
            allowDowngrade,
            startedAt,
            finishedAt: finishedAtDate.toISOString(),
            durationMs: finishedAtDate.getTime() - startedAtDate.getTime(),
            pagesProcessed,
            mudaeItemsSeen,
            matchedCount,
            ranksUpdated,
            raritiesChanged,
            rarityTransitions,
            targetedChecked,
            targetedFound,
            targetedNotFound,
            waifuRanksRecalculated,
            errorsCount,
          };

          setAttrs({
            'waifu.mudae_sync.pages_processed': pagesProcessed,
            'waifu.mudae_sync.matched_count': matchedCount,
            'waifu.mudae_sync.ranks_updated': ranksUpdated,
            'waifu.mudae_sync.rarities_changed': raritiesChanged,
            'waifu.mudae_sync.targeted_checked': targetedChecked,
            'waifu.mudae_sync.targeted_found': targetedFound,
            'waifu.mudae_sync.errors_count': errorsCount,
          });

          await this.saveStatus({
            running: false,
            phase: 'done',
            pagesProcessed,
            matchedCount,
            ranksUpdated,
            raritiesChanged,
            targetedChecked,
            targetedFound,
            lastError: null,
            lastSummary: summary,
          });

          return summary;
        } catch (err: any) {
          await this.saveStatus({
            running: false,
            phase: 'error',
            lastError: err?.message || String(err),
          });
          throw err;
        } finally {
          await this.releaseLock();
        }
      }
    );
  }
}
