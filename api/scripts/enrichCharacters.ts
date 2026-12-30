/**
 * 🤖 ENRIQUECIMENTO DE PERSONAGENS COM IA LOCAL + CONTEXTO FACTUAL (AniList / Wikipedia / DuckDuckGo)
 *
 * Atualiza:
 *   - `description`: personagens com descrição vazia ou genérica ("X é um(a) personagem de Y.")
 *   - `gender`: personagens atualmente marcados como `OTHER` (corrige falsos OTHER e mantém legítimos)
 *
 * Exclui automaticamente personagens inativos (`isActive = false`) e míticos de usuários (`isMythic = true`).
 *
 * Exemplos de uso (apontando para o Tempest com Gemma 4 26B-A4B):
 *   # 1) Dry-run (padrão — não grava no banco) nos 2 exemplos:
 *   npx tsx scripts/enrichCharacters.ts \
 *     --llm-url=https://llm.local/v1 --llm-model=seu-modelo \
 *     --id=yor-forger-spy-family,hange-zoe
 *
 *   # 2) Dry-run nos 10 primeiros Lendários:
 *   npx tsx scripts/enrichCharacters.ts \
 *     --llm-url=https://llm.local/v1 --llm-model=seu-modelo \
 *     --rarity=LEGENDARY --limit=10
 *
 *   # 3) Aplicar em produção nos Lendários (com checkpoint retomável e 3 workers):
 *   npx tsx scripts/enrichCharacters.ts \
 *     --llm-url=https://llm.local/v1 --llm-model=seu-modelo \
 *     --rarity=LEGENDARY --concurrency=3 --apply
 *
 *   # 4) Reprocessar apenas os que falharam no checkpoint anterior:
 *   npx tsx scripts/enrichCharacters.ts \
 *     --llm-url=https://llm.local/v1 --llm-model=seu-modelo \
 *     --retry-failed --apply
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient, Gender, Rarity } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carrega .env da raiz do projeto ou da pasta api/
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

// Quando rodado fora do Docker, converte host interno `postgres:5432` para `127.0.0.1:POSTGRES_PORT`
if (
  !fs.existsSync('/.dockerenv') &&
  process.env.DATABASE_URL &&
  process.env.DATABASE_URL.includes('@postgres:5432')
) {
  const pgPort = process.env.POSTGRES_PORT || '5433';
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace(
    '@postgres:5432',
    `@127.0.0.1:${pgPort}`
  );
}

const prisma = new PrismaClient();

// ============================================================================
// CLI & CONFIGURAÇÃO
// ============================================================================

type Confidence = 'high' | 'medium' | 'low';

interface CliOptions {
  apply: boolean;
  llmUrl: string;
  llmModel: string;
  llmKey: string;
  timeoutMs: number;
  concurrency: number;
  retries: number;
  retryDelayMs: number;
  rarities: Rarity[];
  ids: string[];
  onlyDescription: boolean;
  onlyGender: boolean;
  onlyPersonality: boolean;
  forcePersonality: boolean;
  includeShort: boolean;
  limit: number;
  offset: number;
  minConfidence: 'high' | 'medium';
  checkpointPath: string;
  resume: boolean;
  retryFailed: boolean;
  retryLow: boolean;
  enableThinking: boolean;
  noWeb: boolean;
  verbose: boolean;
  logEvery: number;
}

const VALID_RARITIES: Rarity[] = ['LEGENDARY', 'EPIC', 'RARE', 'UNCOMMON', 'COMMON'];
const VALID_GENDERS: Gender[] = ['FEMALE', 'MALE', 'OTHER'];

function getArgValue(args: string[], prefix: string): string | undefined {
  const found = args.find((a) => a.startsWith(`${prefix}=`));
  return found ? found.slice(prefix.length + 1) : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function printHelp(): void {
  console.log(`
Uso: npx tsx scripts/enrichCharacters.ts [opções]

Conexão LLM:
  --llm-url=URL           Endpoint OpenAI-compatible (default: ENRICH_LLM_URL ou LLM_URL)
  --llm-model=MODEL       ID do modelo (default: ENRICH_LLM_MODEL ou LLM_MODEL)
  --llm-key=KEY           API key Bearer opcional (default: ENRICH_LLM_KEY ou LLM_KEY do .env)
  --timeout=MS            Timeout por chamada LLM em ms (default: 60000)
  --thinking              Habilita modo thinking no modelo (default: desligado)

Escopo e filtros:
  --apply                 Grava alterações no PostgreSQL (sem esta flag roda em DRY-RUN)
  --dry-run               Modo somente leitura (padrão)
  --rarity=LIST           Filtra raridades separadas por vírgula (ex: LEGENDARY,EPIC)
  --id=LIST               Processa apenas IDs específicos separados por vírgula
  --only-description      Atualiza apenas descrições genéricas/vazias
  --only-personality      Preenche apenas personality (inclui míticos; sem personalidade não envia mensagens no harém)
  --force-personality     Com --only-personality: ignora checkpoint de outros modos e processa todo personagem sem personality
  --only-gender           Atualiza apenas gênero OTHER
  --include-short         Inclui descrições curtas (< 45 chars) além do template genérico
  --limit=N               Limite máximo de personagens nesta execução (0 = sem limite)
  --offset=N              Pula os N primeiros personagens da fila

Execução, retry e checkpoint:
  --concurrency=N         Workers paralelos (default: 8)
  --retries=N             Tentativas automáticas por personagem em erro/JSON inválido (default: 3)
  --retry-delay=MS        Backoff base entre retries em ms (default: 1500)
  --min-confidence=LEVEL  Confiança mínima para gravar: high ou medium (default: medium)
  --checkpoint=PATH       Arquivo JSONL de checkpoint/relatório (default: scripts/.enrich_checkpoint.jsonl)
  --no-resume             Ignora checkpoint anterior e reprocessa a fila
  --retry-failed          Reprocessa APENAS os IDs com status "failed" no checkpoint
  --retry-low             Reprocessa IDs com status "failed" ou "skipped_low_confidence" no checkpoint
  --no-web                Desabilita pré-busca externa (não recomendado)
  --log-every=N           Exibe progresso com velocidade/ETA a cada N personagens (default: 10)
  --verbose               Mostra detalhes completos de cada personagem processado
  --help                  Exibe esta ajuda
`);
}

function parseCli(): CliOptions {
  const args = process.argv.slice(2);
  if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
    printHelp();
    process.exit(0);
  }

  const rawRarities = getArgValue(args, '--rarity');
  let rarities: Rarity[] = [...VALID_RARITIES];
  if (rawRarities) {
    rarities = rawRarities
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s): s is Rarity => VALID_RARITIES.includes(s as Rarity));
    if (rarities.length === 0) {
      throw new Error(`--rarity inválido: "${rawRarities}". Use: ${VALID_RARITIES.join(', ')}`);
    }
  }

  const rawIds = getArgValue(args, '--id');
  const ids = rawIds
    ? rawIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const minConfRaw = (getArgValue(args, '--min-confidence') || 'medium').toLowerCase();
  const minConfidence: 'high' | 'medium' = minConfRaw === 'high' ? 'high' : 'medium';

  const apply = hasFlag(args, '--apply') && !hasFlag(args, '--dry-run');
  const onlyDescription = hasFlag(args, '--only-description');
  const onlyGender = hasFlag(args, '--only-gender');
  const onlyPersonality = hasFlag(args, '--only-personality');
  const forcePersonality = hasFlag(args, '--force-personality');

  if ((onlyDescription ? 1 : 0) + (onlyGender ? 1 : 0) + (onlyPersonality ? 1 : 0) > 1) {
    throw new Error('Combine no máximo um de --only-description, --only-gender e --only-personality.');
  }

  const llmUrl = (
    getArgValue(args, '--llm-url') || process.env.ENRICH_LLM_URL || process.env.LLM_URL || process.env.HYPERION_LLM_URL || ''
  ).replace(/\/+$/, '');
  const llmModel = getArgValue(args, '--llm-model') || process.env.ENRICH_LLM_MODEL || process.env.LLM_MODEL || process.env.HYPERION_LLM_MODEL || '';
  if (!llmUrl || !llmModel) {
    throw new Error('Defina --llm-url/--llm-model (ou ENRICH_LLM_URL/ENRICH_LLM_MODEL, LLM_URL/LLM_MODEL, HYPERION_LLM_URL/HYPERION_LLM_MODEL).');
  }

  const defaultCheckpoint = path.resolve(__dirname, '.enrich_checkpoint.jsonl');

  return {
    apply,
    llmUrl,
    llmModel,
    llmKey:
      getArgValue(args, '--llm-key') ??
      process.env.ENRICH_LLM_KEY ??
      process.env.LLM_KEY ??
      process.env.HYPERION_LLM_KEY ??
      '',
    timeoutMs: Math.max(10000, Number(getArgValue(args, '--timeout') || 60000)),
    concurrency: Math.max(1, Math.min(16, Number(getArgValue(args, '--concurrency') || 8))),
    retries: Math.max(1, Math.min(8, Number(getArgValue(args, '--retries') || 3))),
    retryDelayMs: Math.max(300, Number(getArgValue(args, '--retry-delay') || 1500)),
    rarities,
    ids,
    onlyDescription,
    onlyGender,
    onlyPersonality,
    forcePersonality,
    includeShort: hasFlag(args, '--include-short'),
    limit: Math.max(0, Number(getArgValue(args, '--limit') || 0)),
    offset: Math.max(0, Number(getArgValue(args, '--offset') || 0)),
    minConfidence,
    checkpointPath: path.resolve(getArgValue(args, '--checkpoint') || defaultCheckpoint),
    resume: !hasFlag(args, '--no-resume'),
    retryFailed: hasFlag(args, '--retry-failed'),
    retryLow: hasFlag(args, '--retry-low'),
    enableThinking: hasFlag(args, '--thinking'),
    noWeb: hasFlag(args, '--no-web'),
    verbose: hasFlag(args, '--verbose'),
    logEvery: Math.max(1, Number(getArgValue(args, '--log-every') || 10)),
  };
}

// ============================================================================
// UTILITÁRIOS E DETECÇÃO DE DESCRIÇÃO GENÉRICA
// ============================================================================

const GENERIC_DESC_REGEX = /^.+ é uma? personagem de .+\.?$/i;
const GENERIC_ARTIST_REGEX = /^.+ é uma? personagem do artista .+\.?$/i;

function isGenericDescription(desc: string | null | undefined, includeShort = false): boolean {
  if (!desc) return true;
  const trimmed = desc.trim();
  if (trimmed.length === 0) return true;
  if (GENERIC_DESC_REGEX.test(trimmed)) return true;
  if (GENERIC_ARTIST_REGEX.test(trimmed)) return true;
  if (includeShort && trimmed.length < 45) return true;
  return false;
}

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanAniListBio(raw?: string | null, maxLen = 520): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/~!([\s\S]*?)!~/g, '') // remove spoilers do AniList
    .replace(/<[^>]+>/g, ' ')
    .replace(/__|\*\*|~~/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trim()}...` : cleaned;
}

// ============================================================================
// PRÉ-BUSCA DETERMINÍSTICA DE CONTEXTO (100% GRATUITA)
// ============================================================================

let anilistCooldownUntil = 0;
let ddgCooldownUntil = 0;

interface ContextSource {
  source: string;
  text: string;
  strongMatch: boolean;
}

async function fetchAniListContext(name: string, series: string): Promise<ContextSource | null> {
  if (Date.now() < anilistCooldownUntil) {
    return null;
  }

  const gql = `
    query ($search: String) {
      Page(perPage: 5) {
        characters(search: $search, sort: FAVOURITES_DESC) {
          name { full native alternative }
          gender
          age
          favourites
          description(asHtml: false)
          media(perPage: 4, sort: POPULARITY_DESC) {
            edges {
              characterRole
              node { title { romaji english } type seasonYear }
            }
          }
        }
      }
    }
  `;

  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: gql, variables: { search: name } }),
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 429) {
      const retryAfterSec = Number(res.headers.get('retry-after') || '30');
      anilistCooldownUntil = Date.now() + Math.min(retryAfterSec, 60) * 1000;
      return null;
    }

    if (!res.ok) return null;

    const json = (await res.json()) as any;
    const chars: any[] = json?.data?.Page?.characters || [];
    if (chars.length === 0) return null;

    const normName = normalizeText(name);
    const normSeries = normalizeText(series);

    const scored = chars.map((c) => {
      let score = 0;
      const fullNorm = normalizeText(c.name?.full || '');
      const altNorms = (c.name?.alternative || []).map((a: string) => normalizeText(a));
      if (fullNorm === normName || altNorms.includes(normName)) score += 4;
      else if (fullNorm.includes(normName) || normName.includes(fullNorm)) score += 2;

      const mediaTitles = (c.media?.edges || []).flatMap((e: any) => [
        normalizeText(e.node?.title?.romaji || ''),
        normalizeText(e.node?.title?.english || ''),
      ]);
      const seriesMatched = mediaTitles.some(
        (t: string) => t && normSeries && (t.includes(normSeries) || normSeries.includes(t))
      );
      if (seriesMatched) score += 6;
      return { c, score, seriesMatched };
    });

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best || best.score < 4) {
      return null;
    }

    const c = best.c;
    const bio = cleanAniListBio(c.description);
    const works = (c.media?.edges || [])
      .map((e: any) => {
        const title = e.node?.title?.english || e.node?.title?.romaji || 'N/A';
        return `${title} (${e.characterRole || 'N/A'})`;
      })
      .join(', ');

    const lines = [
      `[AniList] Nome: ${c.name?.full || name}`,
      `Gênero (AniList): ${c.gender || 'Não informado'}`,
      c.age ? `Idade: ${c.age}` : null,
      works ? `Obras: ${works}` : null,
      bio ? `Biografia: ${bio}` : 'Biografia: (sem texto no AniList)',
    ].filter(Boolean);

    return {
      source: 'anilist',
      text: lines.join('\n'),
      strongMatch: best.seriesMatched && bio.length >= 60,
    };
  } catch {
    return null;
  }
}

async function fetchWikipediaContext(
  query: string,
  lang: 'pt' | 'en'
): Promise<ContextSource | null> {
  try {
    const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&srlimit=2&format=json`;
    const res = await fetch(searchUrl, {
      headers: { 'User-Agent': 'WaifuletesEnricher/1.0 (https://waifuletes.moothz.com)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;

    const data = (await res.json()) as any;
    const hits: any[] = data?.query?.search || [];
    if (hits.length === 0) return null;

    const titles = hits.map((h) => h.title).join('|');
    const extUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=true&explaintext=true&exchars=750&titles=${encodeURIComponent(
      titles
    )}&format=json`;
    const extRes = await fetch(extUrl, {
      headers: { 'User-Agent': 'WaifuletesEnricher/1.0 (https://waifuletes.moothz.com)' },
      signal: AbortSignal.timeout(8000),
    });
    if (!extRes.ok) return null;

    const extData = (await extRes.json()) as any;
    const pages: any[] = Object.values(extData?.query?.pages || {});
    const formatted = pages
      .map((p) => {
        const extract = String(p.extract || '').replace(/\s+/g, ' ').trim();
        if (!extract) return null;
        return `[Wiki-${lang.toUpperCase()}] ${p.title}: ${extract.slice(0, 620)}`;
      })
      .filter(Boolean);

    if (formatted.length === 0) return null;

    const joined = formatted.join('\n');
    const normQuery = normalizeText(query);
    const firstWord = normQuery.split(' ')[0] || '';
    const strongMatch = firstWord.length >= 2 && normalizeText(joined).includes(firstWord);

    return {
      source: `wiki-${lang}`,
      text: joined,
      strongMatch,
    };
  } catch {
    return null;
  }
}

async function fetchDuckDuckGoContext(query: string): Promise<ContextSource | null> {
  if (Date.now() < ddgCooldownUntil) {
    return null;
  }

  try {
    const res = await fetch(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
        },
        signal: AbortSignal.timeout(8000),
      }
    );

    if (res.status === 429 || res.status === 202) {
      ddgCooldownUntil = Date.now() + 30000;
      return null;
    }

    if (!res.ok) return null;

    const html = await res.text();
    const regex = /<a[^>]+class="result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
    const snippets: string[] = [];
    let match: RegExpExecArray | null;

    while ((match = regex.exec(html)) !== null && snippets.length < 4) {
      const cleaned = match[1]
        .replace(/<[^>]+>/g, '')
        .replace(/&#x27;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned) snippets.push(`- ${cleaned}`);
    }

    if (snippets.length === 0) return null;

    return {
      source: 'ddg',
      text: `[Web]\n${snippets.join('\n')}`,
      strongMatch: snippets.length >= 2,
    };
  } catch {
    return null;
  }
}

interface FetchedContext {
  sources: string[];
  text: string;
}

async function gatherCharacterContext(
  name: string,
  series: string,
  tags: string[],
  noWeb: boolean
): Promise<FetchedContext> {
  if (noWeb) {
    return {
      sources: [],
      text: '(Pré-busca web desabilitada via --no-web.)',
    };
  }

  const collected: ContextSource[] = [];
  const searchQuery = `${name} ${series}`.trim();

  // 1) AniList (excelente para anime/mangá/LN — já traz gênero + bio limpa)
  const anilist = await fetchAniListContext(name, series);
  if (anilist) {
    collected.push(anilist);
  }

  // 2) Se o AniList já deu match forte com bio completa, não precisa bater em Wiki/DDG
  if (!anilist?.strongMatch) {
    const wikiPt = await fetchWikipediaContext(searchQuery, 'pt');
    if (wikiPt) {
      collected.push(wikiPt);
    }

    // Se Wiki PT não trouxe match forte, consulta Wiki EN
    if (!wikiPt?.strongMatch) {
      const wikiEn = await fetchWikipediaContext(searchQuery, 'en');
      if (wikiEn) {
        collected.push(wikiEn);
      }
    }

    // 3) Se ainda não temos um match forte, usa DuckDuckGo como fallback
    const hasStrong = collected.some((c) => c.strongMatch);
    if (!hasStrong) {
      const ddgQuery = tags.includes('game')
        ? `${name} ${series} character wiki`
        : `${name} ${series} character`;
      const ddg = await fetchDuckDuckGoContext(ddgQuery);
      if (ddg) {
        collected.push(ddg);
      }
    }
  }

  if (collected.length === 0) {
    return {
      sources: [],
      text: 'Nenhuma fonte externa (AniList, Wikipedia ou Web) retornou dados confiáveis para este personagem.',
    };
  }

  return {
    sources: collected.map((c) => c.source),
    text: collected.map((c) => c.text).join('\n\n'),
  };
}

// ============================================================================
// PROMPT E CHAMADA AO LLM (COM RETRY AUTOMÁTICO + VALIDAÇÃO)
// ============================================================================

const SYSTEM_PROMPT = `Você é um editor especializado em cultura pop (animes, mangás, games, séries, desenhos e HQs) para o catálogo do jogo Waifuletes.
Sua tarefa é preencher/corrigir os metadados solicitados de um personagem em Português do Brasil (PT-BR), usando prioritariamente o CONTEXTO FACTUAL fornecido.

REGRAS PARA DESCRIÇÃO (quando solicitada):
- Escreva de 2 a 3 frases objetivas, naturais e envolventes em PT-BR (entre 140 e 360 caracteres).
- Escreva 100% em Português do Brasil natural e correto. NUNCA misture palavras em inglês ou espanhol no meio das frases (exceto nomes próprios/títulos oficiais).
- Apresente quem é o personagem na obra, seu papel/ocupação, personalidade marcante ou habilidade principal.
- NÃO use frases genéricas vazias como "X é um(a) personagem de Y."
- NÃO inclua spoilers pesados do final da obra.
- NÃO use markdown (sem **negrito**, sem listas, sem títulos). Apenas texto limpo.
- ANTI-ALUCINAÇÃO (CRÍTICO): se o contexto factual vier vazio e você NÃO tiver certeza real sobre este personagem (por exemplo, personagem obscuro/indie), NÃO invente nem chute pelo nome: retorne "description": null e "confidence": "low".

REGRAS PARA PERSONALIDADE (quando solicitada):
- Escreva 2 a 3 traços de personalidade, a voz/tom de fala e 1 a 2 tiques característicos, em PT-BR (entre 140 e 360 caracteres). Texto limpo, sem markdown e sem aspas.
- Baseie-se no contexto factual e na descrição atual; se não houver certeza real sobre o personagem, retorne "personality": null e "confidence": "low". Não invente traços de personagens obscuros.

REGRAS PARA GÊNERO (quando solicitado):
- Valores permitidos: "FEMALE", "MALE" ou "OTHER".
- Use "FEMALE" para personagens femininas (incluindo casos amplamente retratados como mulher no anime/mídia/fandom quando o gênero original for ambíguo, salvo se o personagem for explicitamente não-binário, sem gênero, robô/criatura sem gênero ou objeto).
- Use "MALE" para personagens masculinos.
- Mantenha "OTHER" apenas quando o personagem realmente não tem gênero definido (robô sem gênero como BMO, criatura/monstro como Godzilla, entidade abstrata, personagem canonicamente não-binário/agênero, objeto ou avatar customizável).
- Se não houver informação suficiente para ter segurança ao mudar de OTHER, mantenha "OTHER" e marque "confidence": "low".

FORMATO DE SAÍDA OBRIGATÓRIO:
Responda APENAS com um objeto JSON válido (sem blocos \`\`\`json e sem texto extra):
{
  "description": "nova descrição em PT-BR (ou null se não solicitada ou sem certeza factual)",
  "gender": "FEMALE" | "MALE" | "OTHER" | null,
  "personality": "personalidade em PT-BR (ou null se não solicitada ou sem certeza)",
  "confidence": "high" | "medium" | "low",
  "reason": "justificativa curta em 1 linha"
}`;

interface LlmParsedOutput {
  description: string | null;
  gender: Gender | null;
  personality: string | null;
  confidence: Confidence;
  reason: string;
}

interface CharacterRow {
  id: string;
  name: string;
  series: string;
  description: string | null;
  personality: string | null;
  gender: Gender;
  baseRarity: Rarity;
  rank: number | null;
  tags: string[];
}

function validateAndNormalizeOutput(
  rawText: string,
  needsDesc: boolean,
  needsGender: boolean,
  needsPersonality = false
): { ok: true; data: LlmParsedOutput } | { ok: false; error: string } {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return { ok: false, error: 'Resposta não contém objeto JSON válido' };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch (e: any) {
    return { ok: false, error: `Falha ao fazer parse do JSON: ${e.message}` };
  }

  const confRaw = String(parsed.confidence || 'low').toLowerCase();
  const confidence: Confidence =
    confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'low';

  let description: string | null = null;
  if (needsDesc && typeof parsed.description === 'string') {
    const d = parsed.description
      .replace(/\*\*/g, '')
      .replace(/__/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (d.length > 0) {
      if (isGenericDescription(d, false)) {
        return { ok: false, error: 'Descrição gerada ainda é genérica' };
      }
      if (d.length < 60) {
        return { ok: false, error: `Descrição curta demais (${d.length} chars)` };
      }
      if (d.length > 650) {
        return { ok: false, error: `Descrição longa demais (${d.length} chars)` };
      }
      description = d;
    }
  }

  let gender: Gender | null = null;
  if (needsGender && parsed.gender != null) {
    const g = String(parsed.gender).trim().toUpperCase() as Gender;
    if (!VALID_GENDERS.includes(g)) {
      return { ok: false, error: `Gênero inválido retornado: "${parsed.gender}"` };
    }
    gender = g;
  }

  let personality: string | null = null;
  if (needsPersonality && typeof parsed.personality === 'string') {
    const p = parsed.personality.replace(/\*\*/g, '').replace(/__/g, '').replace(/\s+/g, ' ').trim();
    // Meta-resposta do LLM ("não é possível determinar...") não é personalidade: vira null.
    if (/^(não é possível|não há|infelizmente|não foram|não se sabe|sem informações)/i.test(p)) {
      personality = null;
    } else if (p.length > 0) {
      if (p.length < 20) return { ok: false, error: `Personalidade curta demais (${p.length} chars)` };
      if (p.length > 360) return { ok: false, error: `Personalidade longa demais (${p.length} chars)` };
      personality = p;
    }
  }

  const reason = typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 300) : '';

  return {
    ok: true,
    data: { description, gender, personality, confidence, reason },
  };
}

async function callLlmWithRetry(
  char: CharacterRow,
  needsDesc: boolean,
  needsGender: boolean,
  context: FetchedContext,
  opts: CliOptions,
  needsPersonality = false
): Promise<{ output: LlmParsedOutput; attempts: number; elapsedMs: number }> {
  const start = Date.now();
  const tasks: string[] = [];
  if (needsDesc) tasks.push('GERAR DESCRIÇÃO em PT-BR (a atual é genérica ou vazia)');
  if (needsGender) tasks.push('REVISAR GÊNERO (atualmente está como OTHER)');
  if (needsPersonality) tasks.push('GERAR PERSONALIDADE em PT-BR (traços, voz e tiques; a atual está vazia)');

  const baseUserPrompt = `Personagem: ${char.name}
Obra/Série: ${char.series}
Raridade no jogo: ${char.baseRarity}${char.rank ? ` (rank Mudae #${char.rank})` : ''}
Gênero atual no banco: ${char.gender}
Descrição atual no banco: ${char.description || '(vazia)'}
Tags: ${char.tags.length > 0 ? char.tags.join(', ') : 'nenhuma'}

--- CONTEXTO FACTUAL COLETADO ---
${context.text}
--- FIM DO CONTEXTO ---

Tarefas solicitadas para este personagem:
- ${tasks.join('\n- ')}

Se uma tarefa NÃO foi solicitada, retorne null no campo correspondente.`;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.llmKey) {
    headers.Authorization = `Bearer ${opts.llmKey}`;
  }

  let lastError = 'Erro desconhecido';
  let correctionHint = '';

  for (let attempt = 1; attempt <= opts.retries; attempt++) {
    try {
      const messages: Array<{ role: string; content: string }> = [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: correctionHint
            ? `${baseUserPrompt}\n\nATENÇÃO (tentativa ${attempt}): a resposta anterior foi rejeitada por: ${correctionHint}. Corrija rigorosamente e retorne apenas JSON válido.`
            : baseUserPrompt,
        },
      ];

      const body: Record<string, unknown> = {
        model: opts.llmModel,
        messages,
        temperature: attempt === 1 ? 0.25 : 0.15,
        max_tokens: 768,
      };

      if (!opts.enableThinking) {
        body.chat_template_kwargs = { enable_thinking: false };
      }

      const res = await fetch(`${opts.llmUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });

      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
      }

      const data = (await res.json()) as any;
      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw new Error('Resposta vazia do LLM');
      }

      const validated = validateAndNormalizeOutput(content, needsDesc, needsGender, needsPersonality);
      if (!validated.ok) {
        lastError = validated.error;
        correctionHint = validated.error;
        if (attempt < opts.retries) {
          await sleep(opts.retryDelayMs * attempt);
          continue;
        }
        throw new Error(validated.error);
      }

      return {
        output: validated.data,
        attempts: attempt,
        elapsedMs: Date.now() - start,
      };
    } catch (err: any) {
      lastError = err?.message || String(err);
      if (attempt < opts.retries) {
        const backoff = opts.retryDelayMs * Math.pow(2, attempt - 1);
        await sleep(backoff);
      }
    }
  }

  throw new Error(`Falhou após ${opts.retries} tentativa(s): ${lastError}`);
}

// ============================================================================
// CHECKPOINT JSONL (RESUMÍVEL + --retry-failed)
// ============================================================================

type EntryStatus =
  | 'updated'
  | 'dry_run'
  | 'unchanged'
  | 'skipped_low_confidence'
  | 'failed';

interface CheckpointEntry {
  ts: string;
  id: string;
  name: string;
  series: string;
  rarity: Rarity;
  status: EntryStatus;
  sources: string[];
  attempts?: number;
  elapsedMs?: number;
  confidence?: Confidence;
  before: { description: string | null; gender: Gender; personality?: string | null };
  after?: { description?: string; gender?: Gender; personality?: string };
  reason?: string;
  error?: string;
}

function loadCheckpointMap(filePath: string): Map<string, CheckpointEntry> {
  const map = new Map<string, CheckpointEntry>();
  if (!fs.existsSync(filePath)) return map;

  const lines = fs.readFileSync(filePath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed) as CheckpointEntry;
      if (entry.id) {
        map.set(entry.id, entry); // última ocorrência vence
      }
    } catch {
      // ignora linha truncada caso processo anterior tenha sido morto abruptamente
    }
  }
  return map;
}

function appendCheckpoint(filePath: string, entry: CheckpointEntry): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

// ============================================================================
// QUERY DE CANDIDATOS
// ============================================================================

async function fetchCandidates(
  opts: CliOptions,
  checkpointMap: Map<string, CheckpointEntry>
): Promise<CharacterRow[]> {
  // Modo 1: IDs explícitos (--id=...)
  if (opts.ids.length > 0) {
    return prisma.character.findMany({
      where: { id: { in: opts.ids }, isActive: true, ...(opts.onlyPersonality ? {} : { isMythic: false }) },
      select: {
        id: true,
        name: true,
        series: true,
        description: true,
        gender: true,
        baseRarity: true,
        rank: true,
        tags: true,
      },
    });
  }

  // Modo 2: --retry-failed ou --retry-low (lê direto do checkpoint)
  if (opts.retryFailed || opts.retryLow) {
    const targetStatuses = new Set<EntryStatus>(
      opts.retryLow ? ['failed', 'skipped_low_confidence'] : ['failed']
    );
    const retryIds: string[] = [];
    for (const [id, entry] of checkpointMap.entries()) {
      if (targetStatuses.has(entry.status)) {
        if (opts.rarities.includes(entry.rarity)) {
          retryIds.push(id);
        }
      }
    }

    if (retryIds.length === 0) return [];

    const sliced = opts.limit > 0 ? retryIds.slice(opts.offset, opts.offset + opts.limit) : retryIds.slice(opts.offset);
    return prisma.character.findMany({
      where: { id: { in: sliced }, isActive: true, ...(opts.onlyPersonality ? {} : { isMythic: false }) },
      select: {
        id: true,
        name: true,
        series: true,
        description: true,
        gender: true,
        baseRarity: true,
        rank: true,
        tags: true,
      },
    });
  }

  // Modo 3: Fila normal do banco, ordenada por raridade (LEGENDARY -> COMMON) e rank ASC
  const descCond = opts.includeShort
    ? `(description IS NULL OR btrim(description) = '' OR description ~* '^.+ é uma? personagem de .+\.?$' OR description ~* '^.+ é uma? personagem do artista .+\.?$' OR length(btrim(description)) < 45)`
    : `(description IS NULL OR btrim(description) = '' OR description ~* '^.+ é uma? personagem de .+\.?$' OR description ~* '^.+ é uma? personagem do artista .+\.?$')`;

  let filterSql = '';
  if (opts.onlyPersonality) {
    filterSql = `(personality IS NULL OR btrim(personality) = '')`;
  } else if (opts.onlyDescription) {
    filterSql = descCond;
  } else if (opts.onlyGender) {
    filterSql = `gender = 'OTHER'`;
  } else {
    filterSql = `(${descCond} OR gender = 'OTHER')`;
  }

  const rarityListSql = opts.rarities.map((r) => `'${r}'::"Rarity"`).join(', ');

  // --only-personality: prioriza (1) elegíveis (favorita/mítica/keys>2) dos top 80
  // jogadores por kakera, (2) o restante do harém dos top 80, (3) resto, por raridade.
  const prioritySql = opts.onlyPersonality ? `
    WITH top_users AS (SELECT id FROM users ORDER BY kakera DESC LIMIT 80)
    SELECT id, name, series, description, personality, gender, "baseRarity", rank, tags,
      CASE
        WHEN EXISTS (SELECT 1 FROM harem_entries he JOIN top_users tu ON tu.id = he."userId"
                     WHERE he."characterId" = characters.id
                       AND (he."isFavorite" OR he.keys > 2 OR characters."is_mythic")) THEN 0
        WHEN EXISTS (SELECT 1 FROM harem_entries he JOIN top_users tu ON tu.id = he."userId"
                     WHERE he."characterId" = characters.id) THEN 1
        ELSE 2
      END AS priority
    FROM characters
    WHERE "isActive" = true
      AND "baseRarity" IN (${rarityListSql})
      AND ${filterSql}
    ORDER BY priority ASC,
      CASE "baseRarity"
        WHEN 'LEGENDARY' THEN 1
        WHEN 'EPIC' THEN 2
        WHEN 'RARE' THEN 3
        WHEN 'UNCOMMON' THEN 4
        ELSE 5
      END ASC,
      rank ASC NULLS LAST,
      "popularityScore" DESC
  ` : '';
  const rows = prioritySql
    ? await prisma.$queryRawUnsafe<CharacterRow[]>(prioritySql)
    : await prisma.$queryRawUnsafe<CharacterRow[]>(`
    SELECT id, name, series, description, personality, gender, "baseRarity", rank, tags
    FROM characters
    WHERE "isActive" = true
      AND ${opts.onlyPersonality ? "true" : "is_mythic = false"}
      AND "baseRarity" IN (${rarityListSql})
      AND ${filterSql}
    ORDER BY
      CASE "baseRarity"
        WHEN 'LEGENDARY' THEN 1
        WHEN 'EPIC' THEN 2
        WHEN 'RARE' THEN 3
        WHEN 'UNCOMMON' THEN 4
        ELSE 5
      END ASC,
      rank ASC NULLS LAST,
      "popularityScore" DESC
  `);

  const skipStatuses = new Set<EntryStatus>(
    opts.forcePersonality
      ? []
      : opts.apply
        ? ['updated', 'unchanged', 'skipped_low_confidence']
        : ['updated', 'dry_run', 'unchanged', 'skipped_low_confidence']
  );

  const filtered = opts.resume
    ? rows.filter((r) => {
        const prev = checkpointMap.get(r.id);
        return !prev || !skipStatuses.has(prev.status);
      })
    : rows;

  const afterOffset = opts.offset > 0 ? filtered.slice(opts.offset) : filtered;
  return opts.limit > 0 ? afterOffset.slice(0, opts.limit) : afterOffset;
}

// ============================================================================
// LOOP PRINCIPAL COM CONCORRÊNCIA E GRACEFUL SHUTDOWN
// ============================================================================

function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0s';
  const secs = Math.round(totalSeconds);
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const remSecs = secs % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${remSecs}s`;
  return `${remSecs}s`;
}

function meetsConfidence(actual: Confidence, min: 'high' | 'medium'): boolean {
  if (actual === 'high') return true;
  if (actual === 'medium' && min === 'medium') return true;
  return false;
}

async function run(): Promise<void> {
  const opts = parseCli();

  console.log('================================================================');
  console.log(`🤖 Enriquecimento de Personagens — Modo: ${opts.apply ? 'APPLY (GRAVANDO NO BANCO)' : 'DRY-RUN (SOMENTE LEITURA)'}`);
  console.log(`   LLM:         ${opts.llmUrl} | model: ${opts.llmModel}`);
  console.log(`   Raridades:   ${opts.ids.length > 0 ? `IDs específicos (${opts.ids.length})` : opts.rarities.join(', ')}`);
  console.log(`   Escopo:      ${opts.onlyPersonality ? 'Apenas personalidade (inclui míticos)' : opts.onlyDescription ? 'Apenas descrição' : opts.onlyGender ? 'Apenas gênero OTHER' : 'Descrição + gênero OTHER'}`);
  console.log(`   Workers:     ${opts.concurrency} | Retries: ${opts.retries} | Min conf: ${opts.minConfidence}`);
  console.log(`   Checkpoint:  ${opts.checkpointPath} (resume: ${opts.resume ? 'sim' : 'não'})`);
  if (opts.retryFailed) console.log('   Modo retry:  APENAS falhos do checkpoint (--retry-failed)');
  if (opts.retryLow) console.log('   Modo retry:  Falhos + baixa confiança do checkpoint (--retry-low)');
  console.log('================================================================\n');

  // Healthcheck rápido do endpoint LLM antes de começar
  try {
    const headers: Record<string, string> = {};
    if (opts.llmKey) headers.Authorization = `Bearer ${opts.llmKey}`;
    const healthRes = await fetch(`${opts.llmUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!healthRes.ok) {
      throw new Error(`HTTP ${healthRes.status}`);
    }
  } catch (err: any) {
    console.error(`❌ Não foi possível conectar ao LLM em ${opts.llmUrl}/models: ${err?.message || err}`);
    process.exit(1);
  }

  if (opts.onlyPersonality) {
    const metaWhere = {
      personality: { not: null },
      OR: [
        { personality: { startsWith: 'Não é possível', mode: 'insensitive' as const } },
        { personality: { startsWith: 'Não há', mode: 'insensitive' as const } },
        { personality: { startsWith: 'Infelizmente', mode: 'insensitive' as const } },
        { personality: { startsWith: 'Não foram', mode: 'insensitive' as const } },
        { personality: { startsWith: 'Não se sabe', mode: 'insensitive' as const } },
        { personality: { startsWith: 'Sem informações', mode: 'insensitive' as const } },
      ],
    };
    if (opts.apply) {
      const cleaned = await prisma.character.updateMany({
        where: metaWhere,
        data: { personality: null },
      });
      if (cleaned.count > 0) console.log(`🧹 Limpeza prévia: ${cleaned.count} personalidade(s) meta-resposta zerada(s).`);
    } else {
      const wouldClean = await prisma.character.count({ where: metaWhere });
      if (wouldClean > 0) console.log(`🧪 [DRY-RUN] Limpeza prévia zeraria ${wouldClean} personalidade(s) meta-resposta (use --apply para gravar).`);
    }
  }

  const checkpointMap = loadCheckpointMap(opts.checkpointPath);
  const queue = await fetchCandidates(opts, checkpointMap);

  if (queue.length === 0) {
    console.log('✅ Nenhum personagem pendente para os filtros informados.');
    return;
  }

  console.log(`📋 Fila carregada: ${queue.length} personagem(ns) para processar.\n`);

  let stopping = false;
  const handleSignal = (sig: string) => {
    if (!stopping) {
      stopping = true;
      console.log(`\n⚠️  Sinal ${sig} recebido — aguardando workers atuais finalizarem com segurança...`);
    }
  };
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  const stats = {
    processed: 0,
    updated: 0,
    descUpdated: 0,
    genderUpdated: 0,
    personalityUpdated: 0,
    unchanged: 0,
    lowConf: 0,
    failed: 0,
  };

  const startedAt = Date.now();
  const recentTimestamps: number[] = [];
  const WINDOW_MS = 60_000;
  let cursor = 0;

  function recordAndFormatProgress(currentRarity: Rarity): string {
    const now = Date.now();
    recentTimestamps.push(now);
    const cutoff = now - WINDOW_MS;
    while (recentTimestamps.length > 0 && recentTimestamps[0] < cutoff) {
      recentTimestamps.shift();
    }

    const elapsedSec = Math.max((now - startedAt) / 1000, 1);
    const avgPerMin = (stats.processed / elapsedSec) * 60;

    // Velocidade atual baseada na janela dos últimos 60s (ou tempo decorrido se < 60s)
    const windowSec = Math.min(elapsedSec, WINDOW_MS / 1000);
    const currentPerMin = (recentTimestamps.length / Math.max(windowSec, 1)) * 60;

    const remaining = queue.length - stats.processed;
    const effectiveRatePerSec = (currentPerMin > 0 ? currentPerMin : avgPerMin) / 60;
    const etaSec = effectiveRatePerSec > 0 ? remaining / effectiveRatePerSec : 0;
    const pct = ((stats.processed / queue.length) * 100).toFixed(2);

    return (
      `📊 [${stats.processed}/${queue.length} · ${pct}%] [${currentRarity}] ` +
      `upd=${stats.updated} (desc=${stats.descUpdated}, gen=${stats.genderUpdated}) | ` +
      `keep=${stats.unchanged} | low=${stats.lowConf} | fail=${stats.failed} | ` +
      `vel=${currentPerMin.toFixed(1)}/min (média ${avgPerMin.toFixed(1)}/min) | ` +
      `ETA ~${formatDuration(etaSec)}`
    );
  }

  async function processOne(char: CharacterRow): Promise<void> {
    const needsDesc = !opts.onlyGender && !opts.onlyPersonality && isGenericDescription(char.description, opts.includeShort);
    const needsGender = !opts.onlyDescription && !opts.onlyPersonality && char.gender === 'OTHER';
    const needsPersonality = opts.onlyPersonality && !(char.personality || '').trim();

    if (!needsDesc && !needsGender && !needsPersonality) {
      stats.unchanged++;
      stats.processed++;
      return;
    }

    const context = await gatherCharacterContext(char.name, char.series, char.tags || [], opts.noWeb);

    try {
      const { output, attempts, elapsedMs } = await callLlmWithRetry(
        char,
        needsDesc,
        needsGender,
        context,
        opts,
        needsPersonality
      );

      const updateData: { description?: string; gender?: Gender; personality?: string } = {};

      if (meetsConfidence(output.confidence, opts.minConfidence)) {
        if (needsDesc && output.description) {
          updateData.description = output.description;
        }
        if (needsGender && output.gender && output.gender !== char.gender) {
          updateData.gender = output.gender;
        }
        if (needsPersonality && output.personality) {
          updateData.personality = output.personality;
        }
      }

      const hasChanges = Object.keys(updateData).length > 0;
      let status: EntryStatus;

      if (!meetsConfidence(output.confidence, opts.minConfidence)) {
        status = 'skipped_low_confidence';
        stats.lowConf++;
      } else if (!hasChanges) {
        status = 'unchanged';
        stats.unchanged++;
      } else if (opts.apply) {
        await prisma.character.update({
          where: { id: char.id },
          data: updateData,
        });
        status = 'updated';
        stats.updated++;
        if (updateData.description) stats.descUpdated++;
        if (updateData.gender) stats.genderUpdated++;
        if (updateData.personality) stats.personalityUpdated++;
      } else {
        status = 'dry_run';
        stats.updated++;
        if (updateData.description) stats.descUpdated++;
        if (updateData.gender) stats.genderUpdated++;
        if (updateData.personality) stats.personalityUpdated++;
      }

      const entry: CheckpointEntry = {
        ts: new Date().toISOString(),
        id: char.id,
        name: char.name,
        series: char.series,
        rarity: char.baseRarity,
        status,
        sources: context.sources,
        attempts,
        elapsedMs,
        confidence: output.confidence,
        before: { description: char.description, gender: char.gender, personality: char.personality },
        after: hasChanges ? updateData : undefined,
        reason: output.reason,
      };

      // Em --id ou --apply ou --dry-run grava no checkpoint (exceto dry-run quando --id explícito sem --checkpoint? Grava sempre para auditoria)
      if (opts.apply || opts.ids.length === 0) {
        appendCheckpoint(opts.checkpointPath, entry);
      }

      stats.processed++;
      const progressLine = recordAndFormatProgress(char.baseRarity);

      if (opts.verbose || !opts.apply || opts.ids.length > 0) {
        const badge =
          status === 'updated'
            ? '✅ APPLY'
            : status === 'dry_run'
              ? '🧪 DRY'
              : status === 'skipped_low_confidence'
                ? '⏭️ LOW'
                : '➖ KEEP';
        const changes: string[] = [];
        if (updateData.gender) changes.push(`gender: ${char.gender} -> ${updateData.gender}`);
        if (updateData.description) changes.push(`desc: "${updateData.description}"`);
        if (updateData.personality) changes.push(`personality: "${updateData.personality}"`);
        console.log(
          `[${stats.processed}/${queue.length}] ${badge} ${char.name} (${char.series}) [${char.baseRarity}] (${elapsedMs}ms, src: ${context.sources.join('+') || 'llm'}, conf: ${output.confidence})`
        );
        if (changes.length > 0) {
          console.log(`   -> ${changes.join(' | ')}`);
        } else if (output.reason) {
          console.log(`   -> ${output.reason}`);
        }
        if (stats.processed % opts.logEvery === 0 || stats.processed === queue.length) {
          console.log(progressLine);
        }
      } else if (stats.processed % opts.logEvery === 0 || stats.processed === queue.length) {
        console.log(progressLine);
      }
    } catch (err: any) {
      stats.failed++;
      stats.processed++;
      const errMsg = err?.message || String(err);

      appendCheckpoint(opts.checkpointPath, {
        ts: new Date().toISOString(),
        id: char.id,
        name: char.name,
        series: char.series,
        rarity: char.baseRarity,
        status: 'failed',
        sources: context.sources,
        before: { description: char.description, gender: char.gender, personality: char.personality },
        error: errMsg,
      });

      console.error(`❌ [${stats.processed}/${queue.length}] FALHA ${char.id} (${char.name}): ${errMsg}`);
    }
  }

  const workers = Array.from({ length: opts.concurrency }, async () => {
    while (!stopping) {
      const idx = cursor++;
      if (idx >= queue.length) break;
      await processOne(queue[idx]);
    }
  });

  await Promise.all(workers);

  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('\n================================================================');
  console.log(`🏁 Finalizado em ${totalSec}s (${opts.apply ? 'APPLY' : 'DRY-RUN'})`);
  console.log(`   Processados:    ${stats.processed}/${queue.length}`);
  console.log(`   Alterados:      ${stats.updated} (descrição: ${stats.descUpdated} | gênero: ${stats.genderUpdated} | personalidade: ${stats.personalityUpdated})`);
  console.log(`   Mantidos:       ${stats.unchanged}`);
  console.log(`   Baixa conf.:    ${stats.lowConf}`);
  console.log(`   Falhas:         ${stats.failed}`);
  if (stats.failed > 0) {
    console.log(`   💡 Para tentar novamente os que falharam, rode com --retry-failed`);
  }
  console.log('================================================================');
}

run()
  .then(async () => {
    await prisma.$disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('Erro fatal:', err);
    await prisma.$disconnect();
    process.exit(1);
  });
