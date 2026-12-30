import { PrismaClient, HaremMessageBucket, HaremMessageReaction, HaremMessageStatus, Rarity } from '@prisma/client';
import { config } from '../config.js';
import { DomainError } from '../errors/DomainError.js';
import { withBusinessSpan, userIdAttr } from '../telemetry.js';

export const HAREM_MESSAGES_PER_DAY = 8;
export const HAREM_MESSAGES_PROMPT_VERSION = 1;
export const HAREM_MESSAGE_RETRY_DELAYS_MIN = [5, 15, 45];
export const HAREM_MESSAGE_MAX_RETRIES = 3;
export const HAREM_MESSAGE_MAX_TOKENS = 160;

const RARITY_WEIGHT: Record<Rarity, number> = {
  LEGENDARY: 5,
  EPIC: 4,
  RARE: 3,
  UNCOMMON: 2,
  COMMON: 1,
};

export interface PickCandidate {
  characterId: string;
  bucket: HaremMessageBucket;
  baseRarity: Rarity;
  keys: number;
  isFavorite: boolean;
  isMythic: boolean;
  personality: string | null;
}

export interface PickInput {
  characterId: string;
  baseRarity: Rarity;
  keys: number;
  isFavorite: boolean;
  isMythic: boolean;
  personality: string | null;
  description?: string | null;
}

/** Data (UTC midnight) do ciclo diário: vira às 07:00 UTC (04:00 BRT). */
export function currentCycleDate(now = new Date()): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (now.getUTCHours() < config.DAILY_RESET_HOUR_UTC) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d;
}

export function cycleDateStart(cycleDate: Date): Date {
  return new Date(cycleDate);
}

function affinityFor(reactions: Map<string, number>, characterId: string): number {
  const v = reactions.get(characterId) ?? 0;
  return Math.max(-3, Math.min(3, v));
}

function pickWeighted<T extends { characterId: string }>(
  pool: T[],
  count: number,
  weightOf: (item: T) => number,
  rng: () => number
): T[] {
  const remaining = [...pool];
  const picked: T[] = [];
  while (picked.length < count && remaining.length > 0) {
    let total = 0;
    for (const item of remaining) total += Math.max(0.1, weightOf(item));
    let roll = rng() * total;
    let idx = remaining.length - 1;
    for (let i = 0; i < remaining.length; i++) {
      roll -= Math.max(0.1, weightOf(remaining[i]));
      if (roll <= 0) {
        idx = i;
        break;
      }
    }
    picked.push(remaining[idx]);
    remaining.splice(idx, 1);
  }
  return picked;
}

/**
 * Seleção pura: elegíveis = favorita OU mítica OU keys > 2 (soulmate é
 * subconjunto de keys >= SOULMATE_KEYS_REQUIRED ou linha em `soulmates`).
 * Um personagem vale para um balde só: mítico > soulmate > favorita > aleatória.
 * Sem personalidade nem descrição não entra; sem repetir nos últimos 3 ciclos. Aleatória
 * preenche até o teto diário.
 */
export function selectHaremMessagePicks(
  inputs: PickInput[],
  opts: {
    soulmateIds: Set<string>;
    recentCharacterIds: Set<string>;
    affinityByCharacter: Map<string, number>;
    rng?: () => number;
  }
): PickCandidate[] {
  const rng = opts.rng ?? Math.random;
  const soulmateKeysRequired = config.SOULMATE_KEYS_REQUIRED;
  const buckets: Record<HaremMessageBucket, PickInput[]> = {
    MYTHIC: [],
    SOULMATE: [],
    FAVORITE: [],
    RANDOM: [],
  };
  for (const input of inputs) {
    if ((!input.personality || !input.personality.trim()) && (!input.description || !input.description.trim())) continue;
    if (opts.recentCharacterIds.has(input.characterId)) continue;
    let bucket: HaremMessageBucket | null = null;
    if (input.isMythic) bucket = 'MYTHIC';
    else if (opts.soulmateIds.has(input.characterId) || input.keys >= soulmateKeysRequired) bucket = 'SOULMATE';
    else if (input.isFavorite) bucket = 'FAVORITE';
    else if (input.keys > 2) bucket = 'RANDOM';
    if (bucket) buckets[bucket].push(input);
  }
  const weightOf = (item: PickInput): number =>
    (RARITY_WEIGHT[item.baseRarity] ?? 1) *
    (1 + item.keys * 0.1) *
    (1 + affinityFor(opts.affinityByCharacter, item.characterId) * 0.25);
  const picked: PickCandidate[] = [];
  const take = (bucket: HaremMessageBucket, count: number) => {
    for (const input of pickWeighted(buckets[bucket], count, weightOf, rng)) {
      picked.push({
        characterId: input.characterId,
        bucket,
        baseRarity: input.baseRarity,
        keys: input.keys,
        isFavorite: input.isFavorite,
        isMythic: input.isMythic,
        personality: input.personality,
      });
    }
  };
  take('MYTHIC', 2);
  take('SOULMATE', 2);
  take('FAVORITE', 2);
  take('RANDOM', Math.max(0, HAREM_MESSAGES_PER_DAY - picked.length));
  return picked.slice(0, HAREM_MESSAGES_PER_DAY);
}

function cleanLlmText(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/^\s*["“']|["”']\s*$/g, '')
    .trim();
}

export interface LlmProvider {
  url: string;
  apiKey: string;
  model: string;
}

export interface HaremMessageServiceOptions {
  fetchFn?: typeof fetch;
  delayMs?: (ms: number) => Promise<void>;
}

export class HaremMessageService {
  constructor(
    private prisma: PrismaClient,
    private redis: { get: (k: string) => Promise<string | null>; set: (k: string, v: string, ...args: unknown[]) => Promise<unknown> } | null,
    private options: HaremMessageServiceOptions = {}
  ) {}

  private providers(): LlmProvider[] {
    const list: LlmProvider[] = [];
    if (config.LLM_URL) {
      list.push({ url: config.LLM_URL, apiKey: config.LLM_KEY || '', model: config.LLM_MODEL });
    }
    if (config.LLM_FALLBACK_URL && config.LLM_FALLBACK_URL !== config.LLM_URL) {
      list.push({
        url: config.LLM_FALLBACK_URL,
        apiKey: config.LLM_FALLBACK_KEY || '',
        model: config.LLM_FALLBACK_MODEL || config.LLM_MODEL,
      });
    }
    return list;
  }

  private async callLlm(prompt: string, system: string): Promise<{ text: string; model: string }> {
    const fetchFn = this.options.fetchFn ?? fetch;
    let lastError: unknown = null;
    for (const provider of this.providers()) {
      try {
        const res = await fetchFn(`${provider.url.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: provider.model,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: prompt },
            ],
            temperature: 0.9,
            max_tokens: HAREM_MESSAGE_MAX_TOKENS,
          }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
        const json: any = await res.json();
        const text = cleanLlmText(String(json?.choices?.[0]?.message?.content ?? ''));
        if (text.length < 8 || text.length > 300) throw new Error('LLM text out of bounds');
        // Nunca citar saldo: nem "kakera" (use zínthos, sem número) nem números de moeda.
        if (/\d[\d.,]*\s*(kakeras?|z[íi]nthos?)/i.test(text) || /\bkakera/i.test(text)) {
          throw new Error('LLM cited kakera/amount');
        }
        return { text, model: provider.model };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('LLM unavailable');
  }

  async generateForUser(userId: string, cycleDate: Date): Promise<void> {
    await withBusinessSpan('harem_message generate', { 'waifu.user.id': userIdAttr(userId) }, async () => {
      // Idempotência por ciclo: evita gerar um segundo lote de 8 personagens
      // caso o servidor reinicie após o lock Redis expirar no mesmo dia.
      const existingAuto = await this.prisma.haremMessage.count({
        where: { userId, cycleDate, promptVersion: { gt: 0 } },
      });
      if (existingAuto > 0) return;

      const [user, entries, mythicEntries, soulmateRows, recentRows, reactionRows] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, kakera: true } }),
        this.prisma.haremEntry.findMany({
          where: { userId, OR: [{ isFavorite: true }, { keys: { gt: 2 } }] },
          select: {
            keys: true,
            isFavorite: true,
            character: { select: { id: true, baseRarity: true, isMythic: true, personality: true, description: true } },
          },
        }),
        // Míticos podem ter keys=1: entram mesmo fora do filtro acima.
        this.prisma.haremEntry.findMany({
          where: { userId, character: { isMythic: true } },
          select: {
            keys: true,
            isFavorite: true,
            character: { select: { id: true, baseRarity: true, isMythic: true, personality: true, description: true } },
          },
        }),
        this.prisma.soulmate.findMany({ where: { userId }, select: { characterId: true } }),
        this.prisma.haremMessage.findMany({
          where: {
            userId,
            cycleDate: { gte: new Date(cycleDate.getTime() - 3 * 86_400_000), lt: cycleDate },
          },
          select: { characterId: true },
        }),
        this.prisma.haremMessage.findMany({
          where: {
            userId,
            reaction: { not: null },
            cycleDate: { gte: new Date(cycleDate.getTime() - 7 * 86_400_000), lt: cycleDate },
          },
          select: { characterId: true, reaction: true },
        }),
      ]);
      if (!user) return;
      const seen = new Set<string>();
      const inputs: PickInput[] = [];
      for (const entry of [...entries, ...mythicEntries]) {
        if (seen.has(entry.character.id)) continue;
        seen.add(entry.character.id);
        inputs.push({
          characterId: entry.character.id,
          baseRarity: entry.character.baseRarity,
          keys: entry.keys ?? 1,
          isFavorite: entry.isFavorite,
          isMythic: entry.character.isMythic,
          personality: entry.character.personality,
          description: entry.character.description,
        });
      }
      const affinity = new Map<string, number>();
      for (const row of reactionRows) {
        affinity.set(row.characterId, (affinity.get(row.characterId) ?? 0) + (row.reaction === 'LIKE' ? 1 : -1));
      }
      const picks = selectHaremMessagePicks(inputs, {
        soulmateIds: new Set(soulmateRows.map((r) => r.characterId)),
        recentCharacterIds: new Set(recentRows.map((r) => r.characterId)),
        affinityByCharacter: affinity,
      });
      if (picks.length === 0) return;
      for (const pick of picks) {
        await this.prisma.haremMessage.upsert({
          where: { userId_characterId_cycleDate: { userId, characterId: pick.characterId, cycleDate } },
          update: {},
          create: { userId, characterId: pick.characterId, cycleDate, bucket: pick.bucket },
        });
      }
      // Geração espaçada: processa um por vez, sem concorrência entre personagens.
      for (const pick of picks) {
        await this.generateOne(userId, pick.characterId, cycleDate, pick.bucket);
      }
    });
  }


  /** Dossiê 360 enxuto da ravena (facts do !fatos), cacheado 10 min. Fail-open: null em qualquer erro. */
  async fetchDossier(userId: string): Promise<{ displayName?: string; facts: string[] } | null> {
    const cacheKey = `harem:dossier:${userId}`;
    try {
      if (this.redis) {
        const cached = await this.redis.get(cacheKey).catch(() => null);
        if (cached) return JSON.parse(cached) as { displayName?: string; facts: string[] };
      }
      const base = (config.DOSSIER_API_URL || config.RAVENA_API_URL || '').replace(/\/$/, '');
      if (!base || !config.DOSSIER_API_USER || !config.DOSSIER_API_PASS) return null;
      const fetchFn = this.options.fetchFn ?? fetch;
      const res = await fetchFn(`${base}/api/dossies/user/${encodeURIComponent(userId)}`, {
        headers: { Authorization: `Basic ${Buffer.from(`${config.DOSSIER_API_USER}:${config.DOSSIER_API_PASS}`).toString('base64')}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { display_name?: string; facts?: Array<{ fact_text?: string; confidence?: number }> };
      const facts = (data.facts || [])
        .filter((f) => f.fact_text)
        .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))
        .slice(0, 5)
        .map((f) => String(f.fact_text).slice(0, 160));
      const slim = { displayName: data.display_name, facts };
      if (this.redis) await this.redis.set(cacheKey, JSON.stringify(slim), 'EX', 600).catch(() => undefined);
      return slim;
    } catch {
      return null;
    }
  }

  /** Gera (sob demanda, 1ª vez) e devolve o áudio Kokoro da mensagem; cacheia no audioUrl. */
  async ensureAudio(userId: string, messageId: string): Promise<string> {
    const row = await this.prisma.haremMessage.findUnique({
      where: { id: messageId },
      include: { character: { select: { gender: true } } },
    });
    if (!row || row.userId !== userId || row.status !== 'DONE' || !row.text) {
      throw new DomainError('MESSAGE_NOT_FOUND', 'Mensagem não encontrada.', 404);
    }
    if (row.audioUrl) return row.audioUrl;
    if (!config.KOKORO_TTS_URL) throw new DomainError('TTS_FAILED', 'TTS não configurado neste servidor.', 503);
    const voice = row.character?.gender === 'MALE' ? 'homem' : 'mulher';
    const fetchFn = this.options.fetchFn ?? fetch;
    const res = await fetchFn(`${config.KOKORO_TTS_URL.replace(/\/$/, '')}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(config.KOKORO_TTS_KEY ? { Authorization: `Bearer ${config.KOKORO_TTS_KEY}` } : {}) },
      body: JSON.stringify({ model: 'kokoro-tts', input: row.text, voice, response_format: 'mp3' }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new DomainError('TTS_FAILED', 'Não foi possível gerar o áudio agora.', 503);
    const buffer = Buffer.from(await res.arrayBuffer());
    const audioUrl = `data:audio/mpeg;base64,${buffer.toString('base64')}`;
    await this.prisma.haremMessage.update({ where: { id: messageId }, data: { audioUrl } });
    return audioUrl;
  }

  async generateOne(userId: string, characterId: string, cycleDate: Date, bucket: HaremMessageBucket): Promise<void> {
    const row = await this.prisma.haremMessage.findUnique({
      where: { userId_characterId_cycleDate: { userId, characterId, cycleDate } },
    });
    if (!row || row.status === 'DONE') return;
    await this.prisma.haremMessage.update({ where: { id: row.id }, data: { status: 'GENERATING' as HaremMessageStatus } });
    try {
      const [user, entry] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, kakera: true } }),
        this.prisma.haremEntry.findUnique({
          where: { userId_characterId: { userId, characterId } },
          select: {
            keys: true,
            isFavorite: true,
            character: { select: { name: true, series: true, baseRarity: true, isMythic: true, personality: true, description: true, tags: true } },
          },
        }),
      ]);
      if (!user || !entry) throw new Error('user/entry missing');
      const trimmedPersonality = (entry.character?.personality || '').trim();
      const voiceSource = trimmedPersonality || (entry.character?.description || '').trim().slice(0, 240);
      if (!voiceSource) throw new Error('personality/description missing');
      const char = entry.character;
      const isSoulmate = entry.keys >= config.SOULMATE_KEYS_REQUIRED;
      const system = `Você é ${char.name} (${char.series}), raridade ${char.baseRarity}${char.isMythic ? ', versão mítica criada por um fã' : ''}. ${trimmedPersonality ? `Personalidade: ${trimmedPersonality}.` : `Descrição (use como base de voz e traços): ${voiceSource}.`} Escreva UMA frase curta, preferencialmente abaixo de 200 caracteres e no máximo 300, em português, na primeira pessoa, com a voz e os tiques. Seja direto: sem enrolação, sem repetir o mesmo gancho. Só mencione riqueza se a personalidade for explicitamente obcecada por dinheiro/riqueza (ex.: reis, gananciosos, ambiciosos) — e nesse caso diga apenas "zínthos", sem número. Nunca use a palavra "kakera", nunca cite saldo, valores ou números de moeda. Sem aspas, sem nome de personagem falando, sem hashtags.`;
      const dossier = await this.fetchDossier(userId).catch(() => null);
      const dossierLine = dossier?.facts.length
        ? ` O que você sabe dele (dossiê, use com leveza, no máximo um detalhe): ${dossier.facts.join(' | ')}.`
        : '';
      const prompt = `Escreva uma frase curta para ${dossier?.displayName || user.name || 'seu dono'} hoje. Contexto: ${char.name} tem ${entry.keys} chaves no harém${entry.isFavorite ? ', é favorita dele' : ''}${isSoulmate ? ', é soulmate dele' : ''}. NUNCA mencione kakera, saldo, dinheiro ou números de moeda — só fale de riqueza ("zínthos", sem número) se a personalidade for explicitamente obcecada por dinheiro/riqueza.${dossierLine}`;
      const { text, model } = await this.callLlm(prompt, system);
      await this.prisma.haremMessage.update({
        where: { id: row.id },
        data: { status: 'DONE', text, model, generatedAt: new Date(), nextRetryAt: null },
      });
    } catch {
      const retryCount = row.retryCount + 1;
      const delay = HAREM_MESSAGE_RETRY_DELAYS_MIN[Math.min(retryCount - 1, HAREM_MESSAGE_RETRY_DELAYS_MIN.length - 1)];
      await this.prisma.haremMessage.update({
        where: { id: row.id },
        data: {
          status: 'FAILED',
          retryCount,
          nextRetryAt: retryCount <= HAREM_MESSAGE_MAX_RETRIES ? new Date(Date.now() + delay * 60_000) : null,
        },
      });
    }
  }

  async retryPending(now = new Date()): Promise<number> {
    const staleBefore = new Date(now.getTime() - 10 * 60_000);
    const due = await this.prisma.haremMessage.findMany({
      where: {
        retryCount: { lte: HAREM_MESSAGE_MAX_RETRIES },
        OR: [
          { status: { in: ['FAILED', 'PENDING'] }, nextRetryAt: { not: null, lte: now } },
          // Recupera linhas travadas em PENDING (sem nextRetryAt) ou GENERATING após restart.
          { status: { in: ['PENDING', 'GENERATING'] }, nextRetryAt: null, updatedAt: { lte: staleBefore } },
        ],
      },
      orderBy: [{ nextRetryAt: 'asc' }, { updatedAt: 'asc' }],
      take: 100,
    });
    let done = 0;
    for (const row of due) {
      if (row.retryCount > HAREM_MESSAGE_MAX_RETRIES) continue;
      await this.generateOne(row.userId, row.characterId, row.cycleDate, row.bucket);
      done += 1;
    }
    return done;
  }

  async generateDaily(now = new Date()): Promise<number> {
    const cycleDate = currentCycleDate(now);
    const users = await this.prisma.haremEntry.findMany({
      distinct: ['userId'],
      select: { userId: true },
      take: 2000,
    });
    let generated = 0;
    for (const { userId } of users) {
      const lockKey = `haremmsg:lock:${cycleDate.toISOString()}:${userId}`;
      if (this.redis) {
        const acquired = await this.redis.set(lockKey, '1', 'NX', 'EX', 25 * 3600).catch(() => null);
        if (acquired === null || acquired === undefined || (acquired as any).status === 'SKIPPED') continue;
        if (acquired !== 'OK' && acquired !== true) {
          const existing = await this.redis.get(lockKey).catch(() => null);
          if (existing) continue;
        }
      }
      try {
        await this.generateForUser(userId, cycleDate);
        generated += 1;
      } catch {
        // Um usuário falhando não derruba o ciclo dos demais.
      }
    }
    return generated;
  }

  async listForUser(userId: string, opts: { onlyCurrentCycle?: boolean; limit?: number } = {}) {
    const cycleDate = currentCycleDate();
    const where: any = { userId };
    if (opts.onlyCurrentCycle) where.cycleDate = cycleDate;
    const rows = await this.prisma.haremMessage.findMany({
      where,
      orderBy: [{ cycleDate: 'desc' }, { createdAt: 'desc' }],
      take: opts.limit ?? 50,
      include: {
        character: { select: { id: true, name: true, series: true, baseRarity: true, isMythic: true, imageUrls: true } },
      },
    });
    const unseen = await this.prisma.haremMessage.count({
      where: { userId, cycleDate, status: 'DONE', seenAt: null },
    });
    return {
      data: rows.map((r) => ({
        id: r.id,
        characterId: r.characterId,
        characterName: r.character.name,
        series: r.character.series,
        baseRarity: r.character.baseRarity,
        isMythic: r.character.isMythic,
        imageUrl: r.character.imageUrls[0] ?? null,
        cycleDate: r.cycleDate.toISOString().slice(0, 10),
        bucket: r.bucket,
        text: r.text,
        status: r.status,
        reaction: r.reaction,
        isPublic: r.isPublic,
        seenAt: r.seenAt,
        generatedAt: r.generatedAt,
      })),
      unseenCount: unseen,
    };
  }

  async setReaction(userId: string, messageId: string, reaction: HaremMessageReaction) {
    const row = await this.prisma.haremMessage.findUnique({ where: { id: messageId } });
    if (!row || row.userId !== userId) throw new DomainError('MESSAGE_NOT_FOUND', 'Mensagem não encontrada.', 404);
    const next = row.reaction === reaction ? null : reaction;
    return this.prisma.haremMessage.update({ where: { id: messageId }, data: { reaction: next } });
  }

  async markSeen(userId: string, messageId: string) {
    const row = await this.prisma.haremMessage.findUnique({ where: { id: messageId } });
    if (!row || row.userId !== userId) throw new DomainError('MESSAGE_NOT_FOUND', 'Mensagem não encontrada.', 404);
    if (row.seenAt) return row;
    return this.prisma.haremMessage.update({ where: { id: messageId }, data: { seenAt: new Date() } });
  }


  /** Opções do modal admin "+Msg": harém do usuário ordenado soulmate > mítica > favorita > raridade. */
  async listAdminOptions(userId: string) {
    const [entries, soulmateRows] = await Promise.all([
      this.prisma.haremEntry.findMany({
        where: { userId },
        select: {
          keys: true,
          isFavorite: true,
          character: { select: { id: true, name: true, series: true, baseRarity: true, isMythic: true } },
        },
      }),
      this.prisma.soulmate.findMany({ where: { userId }, select: { characterId: true } }),
    ]);
    const soulmateIds = new Set(soulmateRows.map((r) => r.characterId));
    const rarityRank: Record<string, number> = { LEGENDARY: 0, EPIC: 1, RARE: 2, UNCOMMON: 3, COMMON: 4 };
    return entries
      .map((e) => ({
        characterId: e.character.id,
        name: e.character.name,
        series: e.character.series,
        baseRarity: e.character.baseRarity,
        isMythic: e.character.isMythic,
        isFavorite: e.isFavorite,
        keys: e.keys ?? 1,
        isSoulmate: soulmateIds.has(e.character.id) || (e.keys ?? 1) >= config.SOULMATE_KEYS_REQUIRED,
      }))
      .sort((a, b) =>
        Number(b.isSoulmate) - Number(a.isSoulmate) ||
        Number(b.isMythic) - Number(a.isMythic) ||
        Number(b.isFavorite) - Number(a.isFavorite) ||
        (rarityRank[a.baseRarity] ?? 5) - (rarityRank[b.baseRarity] ?? 5) ||
        b.keys - a.keys
      );
  }

  /** Mensagem manual do admin: entra como DONE no ciclo atual, como se o personagem tivesse enviado. */
  async insertManual(userId: string, characterId: string, text: string) {
    const entry = await this.prisma.haremEntry.findUnique({
      where: { userId_characterId: { userId, characterId } },
      select: { keys: true, isFavorite: true, character: { select: { isMythic: true } } },
    });
    if (!entry) throw new DomainError('CHARACTER_NOT_IN_HAREM', 'Personagem não está no harém do usuário.', 404);
    const soulmate = await this.prisma.soulmate.findUnique({ where: { userId_characterId: { userId, characterId } } });
    const isSoulmate = Boolean(soulmate) || (entry.keys ?? 1) >= config.SOULMATE_KEYS_REQUIRED;
    const bucket: HaremMessageBucket = entry.character.isMythic
      ? 'MYTHIC'
      : isSoulmate
        ? 'SOULMATE'
        : entry.isFavorite
          ? 'FAVORITE'
          : 'RANDOM';
    const cycleDate = currentCycleDate();
    return this.prisma.haremMessage.upsert({
      where: { userId_characterId_cycleDate: { userId, characterId, cycleDate } },
      update: {
        bucket,
        text,
        status: 'DONE',
        model: 'admin-manual',
        promptVersion: 0,
        generatedAt: new Date(),
        nextRetryAt: null,
        retryCount: 0,
        audioUrl: null,
        seenAt: null,
        reaction: null,
      },
      create: { userId, characterId, cycleDate, bucket, text, status: 'DONE', model: 'admin-manual', promptVersion: 0, generatedAt: new Date() },
    });
  }

  async setPublic(userId: string, messageId: string, isPublic: boolean) {
    const row = await this.prisma.haremMessage.findUnique({ where: { id: messageId } });
    if (!row || row.userId !== userId) throw new DomainError('MESSAGE_NOT_FOUND', 'Mensagem não encontrada.', 404);
    return this.prisma.haremMessage.update({ where: { id: messageId }, data: { isPublic } });
  }

  /** Mensagens públicas do ciclo atual de um usuário (para o harém público dele). */
  async listPublicForUser(userId: string) {
    const cycleDate = currentCycleDate();
    const rows = await this.prisma.haremMessage.findMany({
      where: { userId, cycleDate, status: 'DONE', isPublic: true, text: { not: null } },
      orderBy: { generatedAt: 'asc' },
      include: {
        character: { select: { id: true, name: true, series: true, baseRarity: true, isMythic: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      characterId: r.characterId,
      characterName: r.character.name,
      series: r.character.series,
      baseRarity: r.character.baseRarity,
      isMythic: r.character.isMythic,
      text: r.text,
    }));
  }

  async findUserIdByPublicId(publicId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { publicId }, select: { id: true } });
    return user?.id ?? null;
  }
}