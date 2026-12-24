import { PrismaClient, ListingStatus, ListingModerationCategory } from '@prisma/client';
import { config } from '../config.js';
import { withBusinessSpan, setAttrs, setOutcome, recordError, userIdAttr } from '../telemetry.js';
import { rejectPendingOffersForListings } from './MarketService.js';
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

export type ListingModerationAction = 'kept' | 'removed' | 'skipped' | 'unavailable';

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

/** Só remove com confiança razoável: falso positivo apaga anúncio legítimo. */
const MIN_CONFIDENCE_TO_REMOVE = 0.7;

const SYSTEM_PROMPT = `Você é o moderador de conteúdo do Waifuletes, um jogo de coleção de personagens.
Avalie o texto livre ("o que o vendedor busca") de um anúncio dos classificados. O texto pode não ser uma oferta de troca — avalie o CONTEÚDO dele de qualquer forma.

ADEQUADO: pedidos de troca normais (personagens, zinthos, itens, "qualquer oferta", "só lendárias"), nomes de personagens, elogios, brincadeiras leves, erros de português.

INADEQUADO — marque se o texto for, de fato:
- SPOILER: afirma um desfecho, morte, retorno, casamento, traição, plot twist ou evento central de filme/série/anime/game, mesmo dito como fato, boato ou frase curta. Exemplos que DEVEM ser SPOILER: "O Thor morre", "Thor morre", "O Tony volta em Doomsday", "no final ela morre", "o herói morre no último episódio", "ele volta na próxima temporada". Menção neutra sem desfecho ("procuro Thor", "só de Marvel", "quero o Tony") NÃO é spoiler.
- PROFANITY: palavrão, xingamento ou linguagem vulgar/ofensiva (não confundir com gíria comum de troca);
- SEXUAL: conteúdo sexual explícito ou sexualização;
- HATE: discurso de ódio, preconceito ou desumanização de grupo;
- HARASSMENT: ameaça, assédio ou ataque a pessoa/jogador específico;
- SPAM: spam, propaganda externa, link suspeito ou texto sem relação com troca;
- OTHER: qualquer outra inadequação grave para uma comunidade familiar.

Responda com EXATAMENTE um objeto JSON válido, sem markdown e sem repetir chaves:
{"adequate": true|false, "category": "PROFANITY"|"SPOILER"|"SEXUAL"|"HATE"|"HARASSMENT"|"SPAM"|"OTHER"|null, "reason": "motivo curto em português, sem repetir o texto", "confidence": 0.0 a 1.0}

Se adequate for true, category deve ser null. Se o texto afirmar um desfecho de obra, marque adequate=false e category="SPOILER" com confidence alta. Só marque adequate=true quando não houver nenhum dos problemas acima.`;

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
 * Moderação em background do texto livre dos classificados.
 *
 * O anúncio já foi publicado quando isto roda (ver MarketService.createListing).
 * Fail-open: LLM fora do ar, resposta inválida ou sem URL configurada mantém o
 * anúncio — moderação automática nunca derruba o fluxo por falha de infra.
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
        const heuristic = heuristicSpoiler(text);
        if (heuristic) {
          setAttrs({ 'waifu.moderation.category': 'SPOILER' });
          const removed = await this.removeListing(target, {
            category: 'SPOILER',
            reason: 'Afirma desfecho/morte/retorno de personagem (detecção automática).',
            confidence: 0.9,
            model: 'heuristic',
          });
          setOutcome(removed ? 'ok' : 'rejected', removed ? undefined : 'already_gone');
          return {
            action: removed ? 'removed' : 'kept',
            category: 'SPOILER',
            reason: 'Afirma desfecho/morte/retorno de personagem (detecção automática).',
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
        if (!verdict.category || (verdict.confidence ?? 0) < MIN_CONFIDENCE_TO_REMOVE) {
          setOutcome('ok');
          return { action: 'kept' };
        }
        const category: ListingModerationCategory = verdict.category;
        setAttrs({ 'waifu.moderation.category': category });
        const removed = await this.removeListing(target, { ...verdict, category });
        setOutcome(removed ? 'ok' : 'rejected', removed ? undefined : 'already_gone');
        return {
          action: removed ? 'removed' : 'kept',
          category,
          reason: verdict.reason,
          confidence: verdict.confidence,
          model: verdict.model,
        };
      }
    );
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

  private async removeListing(
    target: ListingModerationTarget,
    verdict: { category: ListingModerationCategory; reason: string; confidence: number; model: string }
  ): Promise<boolean> {
    // Condicional ao status: se o dono já cancelou/vendeu, não registra nem avisa.
    const cancelled = await this.prisma.marketListing.updateMany({
      where: { id: target.id, status: ListingStatus.ACTIVE },
      data: { status: ListingStatus.CANCELLED },
    });
    if (cancelled.count !== 1) return false;

    try {
      await rejectPendingOffersForListings(this.prisma, [target.id]);
    } catch (err: any) {
      console.error('[ListingModeration] Falha ao rejeitar ofertas pendentes:', err?.message || err);
    }

    await this.prisma.listingModeration.create({
      data: {
        listingId: target.id,
        userId: target.userId,
        characterId: target.characterId,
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
        '🚫 Anúncio removido pelos moderadores automáticos',
        `Seu anúncio de ${target.characterName || 'personagem'} foi removido porque o texto foi considerado inadequado (${verdict.category.toLowerCase()}). Revise o texto e anuncie novamente sem o trecho problemático.`
      ).catch(() => {});
    }
    return true;
  }
}
