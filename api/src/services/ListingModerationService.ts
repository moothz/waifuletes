import { PrismaClient, ListingStatus, ListingModerationCategory } from '@prisma/client';
import { config } from '../config.js';
import { withBusinessSpan, setAttrs, setOutcome, userIdAttr } from '../telemetry.js';
import type { TelegramNotificationService } from './TelegramNotificationService.js';

export interface ListingModerationTarget {
  id: string;
  userId: string;
  characterId: string;
  interest: string;
  userName?: string | null;
  userPublicId?: string | null;
  characterName?: string | null;
}

export type ListingModerationAction = 'kept' | 'masked' | 'skipped' | 'unavailable';

/** Descrição exibida quando a moderação mascara o texto do anúncio (o anúncio segue ativo). */
export const MASKED_INTEREST = '[Ajuste sua descrição!]';

export interface ListingModerationResult {
  action: ListingModerationAction;
  category?: ListingModerationCategory;
  reason?: string;
  confidence?: number;
  model?: string;
}

export interface ListingModerationOptions {
  telegramService?: Pick<TelegramNotificationService, 'notifyListingModeration'> | null;
  /** Só para testes: substitui o fetch global usado nas chamadas ao LLM. */
  fetchImpl?: typeof fetch;
  /** Só para testes: substitui o flag de config sem tocar no módulo config. */
  enabledOverride?: boolean;
  /** Avisa o dono do anúncio (in-app) quando o anúncio é removido. */
  notifyUser?: (userId: string, title: string, body: string) => Promise<unknown>;
}

interface LlmProvider {
  url: string;
  apiKey: string;
  model: string;
}

const CATEGORIES: ListingModerationCategory[] = [
  'PROFANITY',
  'SPOILER',
  'SEXUAL',
  'HATE',
  'HARASSMENT',
  'SPAM',
  'OTHER',
];

/** Só mascara com confiança razoável: falso positivo esconde descrição legítima. */
const MIN_CONFIDENCE_TO_REMOVE = 0.7;

export const SYSTEM_PROMPT = `Você é o filtro de conteúdo dos classificados do Waifuletes. Regra: SÓ PARECE NEGOCIAÇÃO PASSA.

Um texto só é adequado (adequate=true) se ele claramente expressar o que o vendedor quer em troca: nome/obra/raridade de personagem, quantidade de zinthos, itens, "qualquer oferta", "aceito ofertas", "troco por ...", "procuro ...", "quero ...", condições mínimas ("só lendárias", "acima de 10k", "valor mínimo 15k") ou só o nome de um personagem/valor buscado. Erros de português, gíria leve de troca e emojis são aceitáveis.

O texto NÃO precisa ser totalmente comercial: um nome próprio solto de PESSOA ou de personagem (ex.: "João", "Renato", "Primo do Fogaça", "Bajio", "Antony", "20k") é adequado — significa classificado reservado a uma pessoa específica ou "quero esse personagem/esse valor". Anúncios de doação ou grátis ("Doação", "doando", "grátis", "para pegar") também são adequados. Nome próprio sem verbo NÃO é frase solta.

TUDO o mais é inadequado (adequate=false), mesmo sem palavrão:
- PROFANITY: palavrão, xingamento, linguagem vulgar/ofensiva;
- HATE: racismo, preconceito, discurso de ódio, desumanização ou piada depreciativa sobre raça, cor, gênero, religião, orientação, deficiência etc.;
- SEXUAL: conteúdo sexual explícito ou sexualização;
- HARASSMENT: ameaça, assédio, ataque a pessoa/jogador específico;
- SPOILER: afirma desfecho, morte, retorno, casamento, traição ou plot twist de filme/série/anime/game (ex.: "O Thor morre", "O Tony volta em Doomsday");
- SPAM: spam, propaganda externa, link;
- OTHER: qualquer outro texto que NÃO seja negociação: elogio, conversa fiada, opinião, pergunta, piada, frase solta, texto vazio de sentido comercial. Nomes próprios soltos e doação/grátis NÃO caem aqui (veja acima).

Responda com EXATAMENTE um objeto JSON válido, sem markdown e sem repetir chaves:
{"adequate": true|false, "category": "PROFANITY"|"HATE"|"SPOILER"|"SEXUAL"|"HARASSMENT"|"SPAM"|"OTHER"|null, "reason": "motivo curto em português, sem repetir o texto", "confidence": 0.0 a 1.0}

Se adequate for true, category deve ser null. Na dúvida sobre se é negociação, marque adequate=false e category="OTHER".`;

/**
 * Rede de segurança determinística para spoilers óbvios em frases curtas.
 * Os LLMs disponíveis leem "O thor morre" como pedido de troca (verificado
 * contra primário e fallback em dez/2026), então afirmações curtas de
 * morte/retorno sem intenção de troca são SPOILER sem depender do modelo.
 * Textos longos ou com pedido de troca ("procuro o Thor que morre...") vão
 * para a LLM. Palavras de troca protegem falsos positivos ("morto" em
 * "personagem morto-vivo, troco por...").
 */
export function heuristicSpoiler(text: string): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 60 || t.includes('?')) return false;
  if (/\b(zinthos|troco|troca|oferta|aceito|procuro|quero|tenho|vendo|compro|lendári|épic|raro)\b/i.test(t)) return false;
  return /\bmorr\w*|\bmorto\b|\bmorta\b|\bmorte\b|\bvolta em\b|\bretorna\b/i.test(t);
}

/**
 * Rede de segurança determinística para palavrões claros. Lista deliberada
 * e pequena: só termos cuja presença já é ofensiva por si só (sem contexto
 * de negociação). Racismo, assédio etc. dependem de contexto e ficam com a
 * LLM (categoria HATE/HARASSMENT). Evita falsos positivos de "negro",
 * "puta" como nome próprio de personagem etc. — por isso o match é por
 * palavra inteira e só remove quando o termo aparece.
 */
const PROFANITY_TERMS = [
  'porra', 'caralho', 'merda', 'cu', 'cuzão', 'buceta', 'foda', 'foder', 'filho da puta',
  'puta que pariu', 'vai se foder', 'pqp', 'fdp', 'arrombado', 'desgraça', 'escroto',
  'bostinha', 'pinto', 'xereca', 'rola', 'viado', 'corno', 'otário', 'babaca',
];

const NORMALIZED_PROFANITY_TERMS = PROFANITY_TERMS.map((term) =>
  term.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
);

export function heuristicProfanity(text: string): boolean {
  const t = ` ${String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')} `;
  return NORMALIZED_PROFANITY_TERMS.some((term) => t.includes(` ${term} `));
}

/** Normalização usada nas exceções de moderação (acentos/caixa/pontuação). */
export function normalizeModerationText(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Texto é igual (normalizado) ou muito similar a uma exceção permitida por
 * admin? Similaridade = Jaccard dos tokens de palavra >= 0.8.
 */
export function isSimilarModerationText(candidate: string, exceptionNormalized: string): boolean {
  const c = normalizeModerationText(candidate);
  const e = normalizeModerationText(exceptionNormalized);
  if (!c || !e) return false;
  if (c === e) return true;
  const ct = new Set(c.split(' '));
  const et = new Set(e.split(' '));
  let inter = 0;
  for (const tok of ct) if (et.has(tok)) inter++;
  const union = ct.size + et.size - inter;
  return union > 0 && inter / union >= 0.8;
}

/**
 * Moderação em background do texto livre dos classificados.
 *
 * O anúncio já foi publicado quando isto roda (ver MarketService.createListing).
 * Se o texto for flagado, só a descrição é mascarada ('[Ajuste sua descrição!]'):
 * o anúncio segue ativo e as ofertas pendentes são preservadas.
 * Fail-open: LLM fora do ar, resposta inválida ou sem URL configurada mantém o
 * texto original — moderação automática nunca derruba o fluxo por falha de infra.
 */
export class ListingModerationService {
  constructor(
    private prisma: PrismaClient,
    private options: ListingModerationOptions = {}
  ) {}

  /** Fire-and-forget: nunca atrasa nem derruba a criação do anúncio. */
  scheduleModeration(target: ListingModerationTarget): void {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    void this.moderateListing(target).catch((err) => {
      console.error('[ListingModeration] Erro inesperado ao moderar anúncio:', err?.message || err);
    });
  }

  async moderateListing(target: ListingModerationTarget): Promise<ListingModerationResult> {
    if (!this.isEnabled()) return { action: 'skipped' };
    const text = (target.interest || '').trim();
    if (!text) return { action: 'skipped' };

    return withBusinessSpan(
      'market listing.moderate',
      { 'waifu.user.id': userIdAttr(target.userId) },
      async () => {
        // Exceção criada por admin ("Permitir"): texto igual/similar passa sem
        // heurística nem LLM — a decisão humana prevalece sobre a automática.
        if (await this.isExempt(text)) {
          setAttrs({ 'waifu.moderation.exempt': true });
          setOutcome('ok');
          return { action: 'kept', reason: 'Texto permitido por admin (exceção de moderação).', model: 'exception' };
        }
        const heuristic = heuristicSpoiler(text);
        if (heuristic) {
          setAttrs({ 'waifu.moderation.category': 'SPOILER' });
          const masked = await this.maskListing(target, {
            category: 'SPOILER',
            reason: 'Afirma desfecho/morte/retorno de personagem (detecção automática).',
            confidence: 0.9,
            model: 'heuristic',
          });
          setOutcome(masked ? 'ok' : 'rejected', masked ? undefined : 'already_gone');
          return {
            action: masked ? 'masked' : 'kept',
            category: 'SPOILER',
            reason: 'Afirma desfecho/morte/retorno de personagem (detecção automática).',
            confidence: 0.9,
            model: 'heuristic',
          };
        }

        if (heuristicProfanity(text)) {
          setAttrs({ 'waifu.moderation.category': 'PROFANITY' });
          const masked = await this.maskListing(target, {
            category: 'PROFANITY',
            reason: 'Palavrão/linguagem ofensiva detectada (detecção automática).',
            confidence: 0.9,
            model: 'heuristic',
          });
          setOutcome(masked ? 'ok' : 'rejected', masked ? undefined : 'already_gone');
          return {
            action: masked ? 'masked' : 'kept',
            category: 'PROFANITY',
            reason: 'Palavrão/linguagem ofensiva detectada (detecção automática).',
            confidence: 0.9,
            model: 'heuristic',
          };
        }

        const verdict = await this.classify(text);
        if (!verdict) {
          setOutcome('rejected', 'llm_unavailable');
          return { action: 'unavailable' };
        }
        if (verdict.adequate) {
          setOutcome('ok');
          return { action: 'kept' };
        }
        // Allowlist: não-negociação ou conteúdo ruim mascara a descrição;
        // sem categoria do modelo, cai em OTHER (não é negociação).
        if ((verdict.confidence ?? 0) < MIN_CONFIDENCE_TO_REMOVE) {
          setOutcome('ok');
          return { action: 'kept' };
        }
        const category: ListingModerationCategory = verdict.category ?? 'OTHER';
        setAttrs({ 'waifu.moderation.category': category });
        const masked = await this.maskListing(target, { ...verdict, category });
        setOutcome(masked ? 'ok' : 'rejected', masked ? undefined : 'already_gone');
        return {
          action: masked ? 'masked' : 'kept',
          category,
          reason: verdict.reason,
          confidence: verdict.confidence,
          model: verdict.model,
        };
      }
    );
  }

  private async isExempt(text: string): Promise<boolean> {
    const normalized = normalizeModerationText(text);
    if (!normalized) return false;
    try {
      const rows = await this.prisma.listingModerationException?.findMany({ select: { normalizedInterest: true } });
      if (!rows?.length) return false;
      const candidateTokens = new Set(normalized.split(' '));
      for (const r of rows) {
        const ex = r.normalizedInterest;
        if (!ex) continue;
        if (ex === normalized) return true;
        const exTokens = new Set(ex.split(' '));
        let inter = 0;
        for (const tok of candidateTokens) if (exTokens.has(tok)) inter++;
        const union = candidateTokens.size + exTokens.size - inter;
        if (union > 0 && inter / union >= 0.8) return true;
      }
      return false;
    } catch {
      // Fail-open: falha ao ler exceções nunca derruba a moderação normal.
      return false;
    }
  }

  private isEnabled(): boolean {
    if (this.options.enabledOverride !== undefined) return this.options.enabledOverride;
    return Boolean(config.LISTING_MODERATION_ENABLED);
  }

  private providers(): LlmProvider[] {
    const list: LlmProvider[] = [];
    if (config.HYPERION_LLM_URL) {
      list.push({
        url: config.HYPERION_LLM_URL.replace(/\/$/, ''),
        apiKey: config.HYPERION_LLM_KEY || '',
        model: config.HYPERION_LLM_MODEL,
      });
    }
    if (config.HYPERION_LLM_FALLBACK_URL && config.HYPERION_LLM_FALLBACK_URL !== config.HYPERION_LLM_URL) {
      list.push({
        url: config.HYPERION_LLM_FALLBACK_URL.replace(/\/$/, ''),
        apiKey: config.HYPERION_LLM_FALLBACK_KEY || '',
        model: config.HYPERION_LLM_FALLBACK_MODEL || config.HYPERION_LLM_MODEL,
      });
    }
    return list;
  }

  private async classify(
    text: string
  ): Promise<{ adequate: boolean; category: ListingModerationCategory | null; reason: string; confidence: number; model: string } | null> {
    const fetchImpl = this.options.fetchImpl || fetch;
    for (const provider of this.providers()) {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
        const res = await fetchImpl(`${provider.url}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: provider.model,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: `Texto do anúncio:\n${text.slice(0, 500)}` },
            ],
            response_format: { type: 'json_object' },
            max_tokens: 256,
            temperature: 0.1,
          }),
          signal: AbortSignal.timeout(config.LISTING_MODERATION_TIMEOUT_MS),
        });
        if (!res.ok) {
          console.warn(`[ListingModeration] LLM (${provider.url}) retornou HTTP ${res.status}; tentando próximo provedor.`);
          continue;
        }
        const body: any = await res.json();
        const raw = String(body?.choices?.[0]?.message?.content || '').trim();
        const parsed = this.parseVerdict(raw);
        if (!parsed) {
          console.warn(`[ListingModeration] Resposta inválida do LLM (${provider.url}); tentando próximo provedor.`);
          continue;
        }
        return { ...parsed, model: String(body?.model || provider.model) };
      } catch (err: any) {
        console.warn(`[ListingModeration] Falha ao chamar LLM (${provider.url}): ${err?.message || err}`);
      }
    }
    return null;
  }

  private parseVerdict(
    raw: string
  ): { adequate: boolean; category: ListingModerationCategory | null; reason: string; confidence: number } | null {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    let obj: any;
    try {
      obj = JSON.parse(match[0]);
    } catch {
      return null;
    }
    if (typeof obj.adequate !== 'boolean') return null;
    const category =
      typeof obj.category === 'string' && CATEGORIES.includes(obj.category) ? (obj.category as ListingModerationCategory) : null;
    const confidence = Number.isFinite(Number(obj.confidence)) ? Math.min(1, Math.max(0, Number(obj.confidence))) : 0;
    return {
      adequate: obj.adequate,
      category: obj.adequate ? null : category,
      reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 300) : '',
      confidence,
    };
  }

  private async maskListing(
    target: ListingModerationTarget,
    verdict: { category: ListingModerationCategory; reason: string; confidence: number; model: string }
  ): Promise<boolean> {
    // Condicional ao status E ao texto original: se o dono já cancelou/vendeu
    // ou a descrição já mudou, não mascara nem registra nem avisa. O anúncio
    // permanece ACTIVE e as ofertas pendentes são preservadas.
    const masked = await this.prisma.marketListing.updateMany({
      where: { id: target.id, status: ListingStatus.ACTIVE, interest: target.interest },
      data: { interest: MASKED_INTEREST },
    });
    if (masked.count !== 1) return false;

    await this.prisma.listingModeration.create({
      data: {
        listingId: target.id,
        userId: target.userId,
        characterId: target.characterId,
        // Snapshot do texto original: o "Permitir" do admin restaura daqui.
        interest: target.interest,
        category: verdict.category,
        reason: verdict.reason || 'Texto considerado inadequado pela moderação automática.',
        confidence: verdict.confidence,
        model: verdict.model,
        source: 'AI',
      },
    });

    if (this.options.telegramService) {
      try {
        await this.options.telegramService.notifyListingModeration({
          listingId: target.id,
          userId: target.userId,
          userName: target.userName || null,
          userPublicId: target.userPublicId || null,
          characterId: target.characterId,
          characterName: target.characterName || null,
          interest: target.interest,
          category: verdict.category,
          reason: verdict.reason || 'Texto considerado inadequado pela moderação automática.',
          confidence: verdict.confidence,
          model: verdict.model,
        });
      } catch (err: any) {
        console.error('[ListingModeration] Falha ao notificar Telegram:', err?.message || err);
      }
    }

    if (this.options.notifyUser) {
      this.options.notifyUser(
        target.userId,
        '⚠️ Descrição do anúncio ajustada pelos moderadores automáticos',
        `A descrição do seu anúncio de ${target.characterName || 'personagem'} foi substituída por "${MASKED_INTEREST}" porque o texto não pareceu uma negociação válida (${verdict.category.toLowerCase()}). O anúncio continua ativo — ajuste a descrição com o que você quer em troca (personagem, zinthos ou itens).`
      ).catch(() => {});
    }
    return true;
  }
}
