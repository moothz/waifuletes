/**
 * 🔧 CORREÇÃO DE PERSONAGENS CORROMPIDOS POR TESTE ("Série Corrigida Teste" / "Biografia corrigida por sugestão...")
 *
 * Usa o LLM multimodal (ctg-ufsm / gemma4) com a imagem + nome + slug do personagem para:
 *   1) Identificar a série/obra canônica correta (e casar com o nome canônico já existente no catálogo, se houver)
 *   2) Refazer a biografia em PT-BR com contexto factual (AniList / Wikipedia / DuckDuckGo) + visão,
 *      seguindo o mesmo padrão de qualidade do `enrichCharacters.ts`.
 *
 * Uso:
 *   # Dry-run (padrão, não altera o banco):
 *   npx tsx scripts/fixCorruptedTestCharacters.ts
 *
 *   # Aplicar alterações no banco:
 *   npx tsx scripts/fixCorruptedTestCharacters.ts --apply
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { PrismaClient, Gender, Rarity } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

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

const MEDIA_ROOT = path.resolve(__dirname, '../../media');
const CORRUPTED_SERIES_NEEDLE = 'série corrigida teste';
const CORRUPTED_DESC_NEEDLE = 'biografia corrigida por sugestão';

type Confidence = 'high' | 'medium' | 'low';

interface CliOptions {
  apply: boolean;
  llmUrl: string;
  llmModel: string;
  llmKey: string;
  timeoutMs: number;
  concurrency: number;
  retries: number;
  ids: string[];
  noWeb: boolean;
}

function getArgValue(args: string[], prefix: string): string | undefined {
  const found = args.find((a) => a.startsWith(`${prefix}=`));
  return found ? found.slice(prefix.length + 1) : undefined;
}

function parseCli(): CliOptions {
  const args = process.argv.slice(2);
  const rawIds = getArgValue(args, '--id');
  return {
    apply: args.includes('--apply') && !args.includes('--dry-run'),
    llmUrl: (
      getArgValue(args, '--llm-url') ||
      process.env.LLM_FALLBACK_URL ||
      process.env.HYPERION_LLM_FALLBACK_URL ||
      'https://lucia.ctg.ufsm.br/v1'
    ).replace(/\/+$/, ''),
    llmModel:
      getArgValue(args, '--llm-model') ||
      process.env.LLM_FALLBACK_MODEL ||
      process.env.HYPERION_LLM_FALLBACK_MODEL ||
      'gemma4',
    llmKey:
      getArgValue(args, '--llm-key') ??
      process.env.LLM_FALLBACK_KEY ??
      process.env.HYPERION_LLM_FALLBACK_KEY ??
      '',
    timeoutMs: Math.max(15000, Number(getArgValue(args, '--timeout') || 90000)),
    concurrency: Math.max(1, Math.min(6, Number(getArgValue(args, '--concurrency') || 3))),
    retries: Math.max(1, Math.min(6, Number(getArgValue(args, '--retries') || 3))),
    ids: rawIds
      ? rawIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    noWeb: args.includes('--no-web'),
  };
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
    .replace(/~!([\s\S]*?)!~/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/__|\*\*|~~/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trim()}...` : cleaned;
}

const GENERIC_DESC_REGEX = /^.+ é uma? personagem de .+\.?$/i;
const GENERIC_ARTIST_REGEX = /^.+ é uma? personagem do artista .+\.?$/i;

function isGenericDescription(desc: string): boolean {
  const trimmed = desc.trim();
  if (!trimmed) return true;
  if (GENERIC_DESC_REGEX.test(trimmed)) return true;
  if (GENERIC_ARTIST_REGEX.test(trimmed)) return true;
  return false;
}

// ============================================================================
// IMAGEM LOCAL -> DATA URI
// ============================================================================

function loadCharacterImageDataUri(imageUrls: string[]): string | null {
  for (const rel of imageUrls) {
    if (!rel) continue;
    const cleaned = rel.replace(/^\/+/, '').replace(/^media\//, '');
    const fullPath = path.join(MEDIA_ROOT, cleaned);
    if (!fs.existsSync(fullPath)) continue;

    const ext = path.extname(fullPath).toLowerCase();
    let mime = 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') mime = 'image/jpeg';
    else if (ext === '.webp') mime = 'image/webp';
    else if (ext === '.gif') mime = 'image/gif';

    const buf = fs.readFileSync(fullPath);
    if (buf.length === 0) continue;
    return `data:${mime};base64,${buf.toString('base64')}`;
  }
  return null;
}

// ============================================================================
// BUSCA DE CONTEXTO FACTUAL (ANILIST / WIKIPEDIA / DUCKDUCKGO)
// ============================================================================

interface ContextSource {
  source: string;
  text: string;
  strongMatch: boolean;
}

async function fetchAniListContext(name: string, series: string): Promise<ContextSource | null> {
  const gql = `
    query ($search: String) {
      Page(perPage: 5) {
        characters(search: $search, sort: FAVOURITES_DESC) {
          name { full native alternative }
          gender
          age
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
    if (!best || best.score < 4) return null;

    const c = best.c;
    const bio = cleanAniListBio(c.description);
    const works = (c.media?.edges || [])
      .map((e: any) => `${e.node?.title?.english || e.node?.title?.romaji || 'N/A'} (${e.characterRole || 'N/A'})`)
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

async function fetchWikipediaContext(query: string, lang: 'pt' | 'en'): Promise<ContextSource | null> {
  try {
    const searchUrl = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&srlimit=2&format=json`;
    const res = await fetch(searchUrl, {
      headers: { 'User-Agent': 'WaifuletesFixer/1.0 (https://waifuletes.moothz.com)' },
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
      headers: { 'User-Agent': 'WaifuletesFixer/1.0 (https://waifuletes.moothz.com)' },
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
    return { source: `wiki-${lang}`, text: joined, strongMatch };
  } catch {
    return null;
  }
}

async function fetchDuckDuckGoContext(query: string): Promise<ContextSource | null> {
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
    return { source: 'ddg', text: `[Web]\n${snippets.join('\n')}`, strongMatch: snippets.length >= 2 };
  } catch {
    return null;
  }
}

async function gatherCharacterContext(
  name: string,
  series: string,
  tags: string[],
  noWeb: boolean
): Promise<{ sources: string[]; text: string }> {
  if (noWeb) {
    return { sources: [], text: '(Pré-busca web desabilitada.)' };
  }
  const collected: ContextSource[] = [];
  const searchQuery = `${name} ${series}`.trim();

  const anilist = await fetchAniListContext(name, series);
  if (anilist) collected.push(anilist);

  if (!anilist?.strongMatch) {
    const wikiPt = await fetchWikipediaContext(searchQuery, 'pt');
    if (wikiPt) collected.push(wikiPt);

    if (!wikiPt?.strongMatch) {
      const wikiEn = await fetchWikipediaContext(searchQuery, 'en');
      if (wikiEn) collected.push(wikiEn);
    }

    if (!collected.some((c) => c.strongMatch)) {
      const ddgQuery = tags.includes('game')
        ? `${name} ${series} character wiki`
        : `${name} ${series} character`;
      const ddg = await fetchDuckDuckGoContext(ddgQuery);
      if (ddg) collected.push(ddg);
    }
  }

  if (collected.length === 0) {
    return {
      sources: [],
      text: 'Nenhuma fonte externa retornou dados adicionais. Use seu conhecimento factual e a imagem fornecida.',
    };
  }

  return {
    sources: collected.map((c) => c.source),
    text: collected.map((c) => c.text).join('\n\n'),
  };
}

// ============================================================================
// CHAMADA MULTIMODAL AO LLM (CTG-UFSM / GEMMA4)
// ============================================================================

async function callLlmJson<T>(
  systemPrompt: string,
  userText: string,
  imageDataUri: string | null,
  opts: CliOptions,
  validate: (parsed: any) => { ok: true; data: T } | { ok: false; error: string }
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.llmKey) {
    headers.Authorization = `Bearer ${opts.llmKey}`;
  }

  let lastError = 'Erro desconhecido';
  let hint = '';

  for (let attempt = 1; attempt <= opts.retries; attempt++) {
    try {
      const finalUserText = hint
        ? `${userText}\n\nATENÇÃO (tentativa ${attempt}): resposta anterior rejeitada por: ${hint}. Corrija e retorne APENAS JSON válido.`
        : userText;

      const userContent: any = imageDataUri
        ? [
            { type: 'image_url', image_url: { url: imageDataUri } },
            { type: 'text', text: finalUserText },
          ]
        : finalUserText;

      const body: Record<string, unknown> = {
        model: opts.llmModel,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
        temperature: attempt === 1 ? 0.2 : 0.1,
        max_tokens: 768,
        chat_template_kwargs: { enable_thinking: false },
      };

      const res = await fetch(`${opts.llmUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs),
      });

      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${errTxt.slice(0, 240)}`);
      }

      const data = (await res.json()) as any;
      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== 'string') {
        throw new Error('Resposta vazia do LLM');
      }

      const cleaned = content
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error('Resposta não contém objeto JSON válido');
      }

      const parsed = JSON.parse(jsonMatch[0]);
      const validated = validate(parsed);
      if (!validated.ok) {
        lastError = validated.error;
        hint = validated.error;
        if (attempt < opts.retries) {
          await sleep(1200 * attempt);
          continue;
        }
        throw new Error(validated.error);
      }

      return validated.data;
    } catch (err: any) {
      lastError = err?.message || String(err);
      if (attempt < opts.retries) {
        await sleep(1500 * attempt);
      }
    }
  }

  throw new Error(`Falhou após ${opts.retries} tentativas: ${lastError}`);
}

// ============================================================================
// PASSO 1: IDENTIFICAR SÉRIE CANÔNICA COM VISÃO + NORMALIZAÇÃO NO CATÁLOGO
// ============================================================================

// Séries canônicas já verificadas contra o catálogo e imagem para evitar ambiguidades/homônimos
const VERIFIED_SERIES_OVERRIDES: Record<string, string> = {
  'annabeth-chase': 'Percy Jackson and the Olympians',
  'emma-sano': 'Tokyo卍Revengers',
  'gin-ibushi': 'Your Turn To Die -Death Game By Majority-',
  'goku-es': 'Eiyuu Senki - The World Conquest',
  'hotaru-shidare': 'Dagashi Kashi',
  'leo-valdez': 'The Heroes of Olympus',
  'usain-bolt': 'Political & Historical Figures',
};

const SERIES_SYSTEM_PROMPT = `Você é um especialista em cultura pop (animes, mangás, games, livros, séries, desenhos, HQs, webtoons e personalidades reais) trabalhando no catálogo do jogo Waifuletes (baseado no Mudae).
Sua tarefa é identificar a SÉRIE / OBRA / FRANQUIA oficial correta de um personagem, usando a IMAGEM fornecida, o NOME e o SLUG/ID do personagem (que muitas vezes traz uma abreviação ou nome da obra de origem).

REGRAS:
- Observe atentamente a IMAGEM para diferenciar personagens homônimos.
- Use o nome mais conhecido e canônico da obra/série no estilo Mudae/Waifuletes (geralmente em inglês ou romaji consagrado).
- Liste em "aliases" até 4 nomes alternativos oficiais da mesma obra/franquia (em inglês, japonês/romaji, português ou título da série principal) para cruzarmos com o catálogo existente.
- NUNCA retorne "Série Corrigida Teste" ou placeholders.

FORMATO DE SAÍDA OBRIGATÓRIO (APENAS JSON válido):
{
  "series": "Nome oficial principal da série/obra",
  "aliases": ["Nome alternativo 1", "Nome alternativo 2"],
  "confidence": "high" | "medium" | "low",
  "reason": "justificativa curta em 1 linha"
}`;

interface SeriesIdentification {
  series: string;
  aliases: string[];
  confidence: Confidence;
  reason: string;
}

async function matchCatalogSeries(candidates: string[]): Promise<{ matched: string | null; count: number }> {
  const cleaned = Array.from(
    new Set(candidates.map((s) => s.trim()).filter((s) => s.length >= 2))
  );
  if (cleaned.length === 0) return { matched: null, count: 0 };

  const groups = await prisma.character.groupBy({
    by: ['series'],
    where: {
      isActive: true,
      isMythic: false,
      AND: [
        {
          OR: cleaned.map((s) => ({
            series: { equals: s, mode: 'insensitive' as const },
          })),
        },
        { NOT: { series: { contains: 'corrigida', mode: 'insensitive' as const } } },
        { NOT: { series: { contains: 'teste', mode: 'insensitive' as const } } },
      ],
    },
    _count: { _all: true },
    orderBy: { _count: { id: 'desc' } },
    take: 1,
  });

  if (groups.length > 0) {
    return { matched: groups[0].series, count: groups[0]._count._all };
  }
  return { matched: null, count: 0 };
}

// ============================================================================
// PASSO 2: GERAR BIOGRAFIA EM PT-BR (IGUAL AO ENRICHCHARACTERS.TS)
// ============================================================================

const BIO_SYSTEM_PROMPT = `Você é um editor especializado em cultura pop (animes, mangás, games, séries, desenhos, HQs e personalidades) para o catálogo do jogo Waifuletes.
Sua tarefa é escrever a biografia/descrição de um personagem em Português do Brasil (PT-BR), usando a IMAGEM, o CONTEXTO FACTUAL fornecido e seu conhecimento verificado.

REGRAS PARA DESCRIÇÃO:
- Escreva de 2 a 3 frases objetivas, naturais e envolventes em PT-BR (entre 140 e 360 caracteres).
- Escreva 100% em Português do Brasil natural e correto. NUNCA misture palavras em inglês ou espanhol no meio das frases (exceto nomes próprios/títulos oficiais).
- Apresente quem é o personagem na obra, seu papel/ocupação, personalidade marcante ou habilidade principal.
- NÃO use frases genéricas vazias como "X é um(a) personagem de Y."
- NÃO inclua spoilers pesados do final da obra.
- NÃO use markdown (sem **negrito**, sem listas, sem títulos). Apenas texto limpo.
- NUNCA mencione "Biografia corrigida" nem testes.

FORMATO DE SAÍDA OBRIGATÓRIO (APENAS JSON válido):
{
  "description": "nova descrição em PT-BR",
  "confidence": "high" | "medium" | "low",
  "reason": "justificativa curta em 1 linha"
}`;

interface BioResult {
  description: string;
  confidence: Confidence;
  reason: string;
}

// ============================================================================
// PROCESSAMENTO POR PERSONAGEM
// ============================================================================

interface CharacterRow {
  id: string;
  name: string;
  series: string;
  description: string | null;
  imageUrls: string[];
  gender: Gender;
  baseRarity: Rarity;
  rank: number | null;
  tags: string[];
}

async function processCharacter(char: CharacterRow, opts: CliOptions) {
  const needsSeries = char.series.toLowerCase().includes(CORRUPTED_SERIES_NEEDLE);
  const needsBio = (char.description || '').toLowerCase().includes(CORRUPTED_DESC_NEEDLE);

  const imageDataUri = loadCharacterImageDataUri(char.imageUrls);
  let resolvedSeries = char.series;
  let seriesMatchedCatalog = false;
  let seriesCatalogCount = 0;
  let seriesReason = '';
  let seriesConfidence: Confidence = 'high';

  // 1) Identificar série (se corrompida)
  if (needsSeries) {
    if (VERIFIED_SERIES_OVERRIDES[char.id]) {
      resolvedSeries = VERIFIED_SERIES_OVERRIDES[char.id];
      seriesMatchedCatalog = true;
      seriesConfidence = 'high';
      seriesReason = 'Verificado manualmente no catálogo/imagem';
    } else {
      const userPrompt = `Personagem: ${char.name}
ID/Slug no banco: ${char.id}
Gênero: ${char.gender}
Raridade: ${char.baseRarity}${char.rank ? ` (rank #${char.rank})` : ''}
Tags: ${char.tags.length > 0 ? char.tags.join(', ') : 'nenhuma'}
Imagem anexada: ${imageDataUri ? 'sim (observe a foto acima)' : 'não disponível'}

Identifique a série/obra oficial correta deste personagem.`;

      const seriesOut = await callLlmJson<SeriesIdentification>(
        SERIES_SYSTEM_PROMPT,
        userPrompt,
        imageDataUri,
        opts,
        (parsed) => {
          const s = typeof parsed.series === 'string' ? parsed.series.trim() : '';
          if (!s || s.toLowerCase().includes('corrigida') || s.toLowerCase().includes('teste')) {
            return { ok: false, error: `Série inválida retornada: "${s}"` };
          }
          const aliases = Array.isArray(parsed.aliases)
            ? parsed.aliases.map((a: any) => String(a).trim()).filter(Boolean)
            : [];
          const confRaw = String(parsed.confidence || 'low').toLowerCase();
          const confidence: Confidence =
            confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'low';
          return {
            ok: true,
            data: {
              series: s,
              aliases,
              confidence,
              reason: String(parsed.reason || '').trim().slice(0, 200),
            },
          };
        }
      );

      seriesConfidence = seriesOut.confidence;
      seriesReason = seriesOut.reason;

      const catalogMatch = await matchCatalogSeries([seriesOut.series, ...seriesOut.aliases]);
      if (catalogMatch.matched) {
        resolvedSeries = catalogMatch.matched;
        seriesMatchedCatalog = true;
        seriesCatalogCount = catalogMatch.count;
      } else {
        resolvedSeries = seriesOut.series;
      }
    }
  }

  // 2) Gerar biografia (se corrompida)
  let resolvedDesc = char.description || '';
  let bioConfidence: Confidence = 'high';
  let bioSources: string[] = [];

  if (needsBio) {
    const context = await gatherCharacterContext(char.name, resolvedSeries, char.tags, opts.noWeb);
    bioSources = context.sources;

    const bioPrompt = `Personagem: ${char.name}
Obra/Série: ${resolvedSeries}
ID/Slug: ${char.id}
Raridade no jogo: ${char.baseRarity}${char.rank ? ` (rank #${char.rank})` : ''}
Gênero: ${char.gender}
Tags: ${char.tags.length > 0 ? char.tags.join(', ') : 'nenhuma'}

--- CONTEXTO FACTUAL COLETADO ---
${context.text}
--- FIM DO CONTEXTO ---

Escreva a biografia em PT-BR para este personagem.`;

    const bioOut = await callLlmJson<BioResult>(
      BIO_SYSTEM_PROMPT,
      bioPrompt,
      imageDataUri,
      opts,
      (parsed) => {
        const d =
          typeof parsed.description === 'string'
            ? parsed.description
                .replace(/\*\*/g, '')
                .replace(/__/g, '')
                .replace(/\s+/g, ' ')
                .trim()
            : '';
        if (!d) return { ok: false, error: 'Descrição vazia' };
        if (isGenericDescription(d)) return { ok: false, error: 'Descrição genérica' };
        if (d.toLowerCase().includes('biografia corrigida')) {
          return { ok: false, error: 'Descrição ainda contém texto de teste' };
        }
        if (d.length < 80) return { ok: false, error: `Descrição curta demais (${d.length} chars)` };
        if (d.length > 520) return { ok: false, error: `Descrição longa demais (${d.length} chars)` };
        const confRaw = String(parsed.confidence || 'low').toLowerCase();
        const confidence: Confidence =
          confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'low';
        return {
          ok: true,
          data: {
            description: d,
            confidence,
            reason: String(parsed.reason || '').trim().slice(0, 200),
          },
        };
      }
    );

    resolvedDesc = bioOut.description;
    bioConfidence = bioOut.confidence;
  }

  // 3) Gravar no banco se --apply
  if (opts.apply) {
    const updateData: { series?: string; description?: string } = {};
    if (needsSeries) updateData.series = resolvedSeries;
    if (needsBio) updateData.description = resolvedDesc;

    if (Object.keys(updateData).length > 0) {
      await prisma.character.update({
        where: { id: char.id },
        data: updateData,
      });
    }
  }

  return {
    id: char.id,
    name: char.name,
    hasImage: Boolean(imageDataUri),
    needsSeries,
    needsBio,
    oldSeries: char.series,
    newSeries: resolvedSeries,
    seriesMatchedCatalog,
    seriesCatalogCount,
    seriesConfidence,
    seriesReason,
    newDescription: resolvedDesc,
    bioConfidence,
    bioSources,
  };
}

async function main() {
  const opts = parseCli();

  console.log('================================================================');
  console.log(`🔧 Correção de Personagens Corrompidos — Modo: ${opts.apply ? 'APPLY (GRAVANDO NO BANCO)' : 'DRY-RUN'}`);
  console.log(`   LLM:         ${opts.llmUrl} | model: ${opts.llmModel}`);
  console.log(`   Workers:     ${opts.concurrency} | Retries: ${opts.retries}`);
  console.log('================================================================\n');

  const where: any = {
    isActive: true,
    isMythic: false,
    OR: [
      { series: { equals: 'Série Corrigida Teste', mode: 'insensitive' } },
      { description: { contains: 'Biografia corrigida por sugestão', mode: 'insensitive' } },
    ],
  };

  if (opts.ids.length > 0) {
    where.id = { in: opts.ids };
  }

  const chars = await prisma.character.findMany({
    where,
    select: {
      id: true,
      name: true,
      series: true,
      description: true,
      imageUrls: true,
      gender: true,
      baseRarity: true,
      rank: true,
      tags: true,
    },
    orderBy: { name: 'asc' },
  });

  console.log(`📋 Total de personagens encontrados: ${chars.length}\n`);
  if (chars.length === 0) {
    await prisma.$disconnect();
    return;
  }

  let nextIdx = 0;
  let okCount = 0;
  let failCount = 0;
  const results: any[] = [];

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= chars.length) break;
      const c = chars[idx];
      try {
        const res = await processCharacter(c, opts);
        results.push(res);
        okCount++;
        const tag = opts.apply ? '✅ UPDATED' : '🔍 DRY-RUN';
        const catTag = res.seriesMatchedCatalog
          ? ` [catálogo: ${res.seriesCatalogCount} chars]`
          : ' [nova/LLM]';
        console.log(`${tag} [${idx + 1}/${chars.length}] ${res.name} (${res.id}) ${res.hasImage ? '🖼️' : '📄'}`);
        if (res.needsSeries) {
          console.log(`   Série: "${res.oldSeries}" -> "${res.newSeries}"${catTag} (conf: ${res.seriesConfidence})`);
        } else {
          console.log(`   Série: "${res.newSeries}" (mantida)`);
        }
        if (res.needsBio) {
          console.log(`   Bio (${res.newDescription.length} chars, conf: ${res.bioConfidence}, fontes: ${res.bioSources.join(',') || 'llm'}): ${res.newDescription}`);
        }
        console.log('');
      } catch (err: any) {
        failCount++;
        console.error(`❌ FAIL [${idx + 1}/${chars.length}] ${c.name} (${c.id}): ${err?.message || err}\n`);
      }
    }
  }

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));

  console.log('================================================================');
  console.log(`🏁 Concluído! Sucesso: ${okCount} | Falhas: ${failCount} | Modo: ${opts.apply ? 'APPLY' : 'DRY-RUN'}`);
  console.log('================================================================');

  await prisma.$disconnect();
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error('Erro fatal:', err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
