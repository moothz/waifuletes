import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ListingModerationService, MASKED_INTEREST, SYSTEM_PROMPT, heuristicSpoiler, heuristicProfanity, normalizeModerationText, isSimilarModerationText } from '../src/services/ListingModerationService.js';
import { ListingStatus } from '@prisma/client';

function llmResponse(verdict: object) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      model: 'gemma4-test',
      choices: [{ message: { content: JSON.stringify(verdict) } }],
    }),
  };
}

function buildService(opts: { fetchImpl?: any; enabledOverride?: boolean; maskedCount?: number; exceptions?: string[] } = {}) {
  const prisma: any = {
    marketListing: {
      updateMany: vi.fn().mockResolvedValue({ count: opts.maskedCount ?? 1 }),
    },
    marketOffer: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    listingModeration: {
      create: vi.fn().mockResolvedValue({ id: 'mod_1' }),
    },
    listingModerationException: {
      findMany: vi.fn().mockResolvedValue((opts.exceptions ?? []).map((normalizedInterest) => ({ normalizedInterest }))),
    },
  };
  const telegram: any = { notifyListingModeration: vi.fn().mockResolvedValue(undefined) };
  const notifyUser = vi.fn().mockResolvedValue(undefined);
  const service = new ListingModerationService(prisma, {
    fetchImpl: opts.fetchImpl ?? vi.fn(),
    telegramService: telegram,
    notifyUser,
    enabledOverride: opts.enabledOverride,
  });
  return { service, prisma, telegram, notifyUser };
}

const TARGET = {
  id: 'listing_1',
  userId: 'user_1',
  characterId: 'thor',
  // Sem gatilho da heurística (morr*/volta em/retorna): vai para a LLM.
  interest: 'no final do filme a personagem principal é assassinada',
  userName: 'Jogador',
  userPublicId: 'pub_1',
  characterName: 'Thor',
};

describe('ListingModerationService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('mantém anúncio adequado sem tocar no banco', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(llmResponse({ adequate: true, category: null, reason: '', confidence: 0.95 }));
    const { service, prisma, telegram } = buildService({ fetchImpl });

    const result = await service.moderateListing({ ...TARGET, interest: 'qualquer oferta de zinthos' });

    expect(result.action).toBe('kept');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
    expect(telegram.notifyListingModeration).not.toHaveBeenCalled();
  });

  it('mascara a descrição de spoiler com confiança alta: mantém anúncio ativo, não rejeita ofertas, registra e notifica', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'SPOILER', reason: 'Revela a morte do personagem', confidence: 0.92 })
    );
    const { service, prisma, telegram, notifyUser } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('masked');
    expect(prisma.marketListing.updateMany).toHaveBeenCalledWith({
      where: { id: 'listing_1', status: ListingStatus.ACTIVE, interest: 'no final do filme a personagem principal é assassinada' },
      data: { interest: MASKED_INTEREST },
    });
    expect(MASKED_INTEREST).toBe('[Ajuste sua descrição!]');
    expect(prisma.marketOffer.updateMany).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          listingId: 'listing_1',
          interest: 'no final do filme a personagem principal é assassinada',
          category: 'SPOILER',
          source: 'AI',
          model: 'gemma4-test',
        }),
      })
    );
    expect(telegram.notifyListingModeration).toHaveBeenCalledWith(expect.objectContaining({ category: 'SPOILER', interest: 'no final do filme a personagem principal é assassinada' }));
    expect(notifyUser).toHaveBeenCalled();
  });

  it('fail-open: LLM fora do ar mantém o anúncio', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const { service, prisma } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('unavailable');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
  });

  it('fail-open: resposta não-JSON mantém o anúncio', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'isso é um spoiler, claro' } }] }),
    });
    const { service, prisma } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('unavailable');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
  });

  it('não remove com confiança baixa (falso positivo)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'SPOILER', reason: 'talvez seja spoiler', confidence: 0.4 })
    );
    const { service, prisma } = buildService({ fetchImpl });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('kept');
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
  });

  it('desligado por flag: nem chama a LLM', async () => {
    const fetchImpl = vi.fn();
    const { service } = buildService({ fetchImpl, enabledOverride: false });

    const result = await service.moderateListing(TARGET);

    expect(result.action).toBe('skipped');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('anúncio já não-ativo ou texto já alterado: não mascara nem registra nem notifica', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'PROFANITY', reason: 'palavrão', confidence: 0.95 })
    );
    const { service, prisma, telegram } = buildService({ fetchImpl, maskedCount: 0 });

    const result = await service.moderateListing({ ...TARGET, interest: 'merda' });

    expect(result.action).toBe('kept');
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
    expect(telegram.notifyListingModeration).not.toHaveBeenCalled();
  });

  it('heurística de spoiler mascara sem chamar a LLM (exemplos reais do banco)', async () => {
    const fetchImpl = vi.fn();
    const { service, prisma } = buildService({ fetchImpl });

    for (const interest of ['O thor morre', 'Thor morrwu', 'O tony volta em doomsday']) {
      const result = await service.moderateListing({ ...TARGET, interest });
      expect(result.action).toBe('masked');
      expect(result.category).toBe('SPOILER');
      expect(result.model).toBe('heuristic');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).toHaveBeenCalledTimes(3);
  });
});

describe('heuristicProfanity', () => {
  it.each([
    ['troco por 10k, porra', true],
    ['(porra) aceito ofertas', true],
    ['"caralho" de bom', true],
    ['merda\naceito zinthos', true],
    ['caralho de bom, aceito ofertas', true],
    ['merda de anúncio', true],
    ['10k de zinthos', false],
    ['Primo do Fogaça', false],
    ['É o homem de ferro, lendária nele', false],
    ['cuscuz com ovo', false],
  ])('"%s" -> %s', (text, expected) => {
    expect(heuristicProfanity(text)).toBe(expected);
  });
});

describe('prompt: nome de pessoa e doação passam', () => {
  it('aceita nome próprio solto de pessoa e anúncios de doação/grátis', () => {
    expect(SYSTEM_PROMPT).toContain('João');
    expect(SYSTEM_PROMPT).toContain('Renato');
    expect(SYSTEM_PROMPT).toContain('Doação');
    expect(SYSTEM_PROMPT).toContain('NÃO precisa ser totalmente comercial');
    expect(SYSTEM_PROMPT).toContain('Nomes próprios soltos e doação/grátis NÃO caem aqui');
  });

  it('nome de pessoa / doação classificados como adequados pela LLM são mantidos', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(llmResponse({ adequate: true, category: null, reason: '', confidence: 0.95 }));
    const { service, prisma } = buildService({ fetchImpl });
    for (const interest of ['João', 'Renato', 'Doação', 'doando para o João']) {
      const result = await service.moderateListing({ ...TARGET, interest });
      expect(result.action).toBe('kept');
    }
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
  });
});

describe('allowlist: só negociação passa', () => {
  beforeEach(() => vi.clearAllMocks());

  it('heurística de profanity mascara sem chamar a LLM', async () => {
    const fetchImpl = vi.fn();
    const { service, prisma } = buildService({ fetchImpl });
    const result = await service.moderateListing({ ...TARGET, interest: 'troco por 10k, porra' });
    expect(result.action).toBe('masked');
    expect(result.category).toBe('PROFANITY');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).toHaveBeenCalledTimes(1);
  });

  it('LLM marcando não-negociação (OTHER) mascara', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'OTHER', reason: 'elogio, não é negociação', confidence: 0.9 })
    );
    const { service, prisma } = buildService({ fetchImpl });
    const result = await service.moderateListing({ ...TARGET, interest: 'É o homem de ferro, lendária nele NO MINIMO.' });
    expect(result.action).toBe('masked');
    expect(result.category).toBe('OTHER');
  });

  it('LLM marcando HATE (racismo) mascara', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: 'HATE', reason: 'conteúdo racista', confidence: 0.95 })
    );
    const { service, prisma } = buildService({ fetchImpl });
    const result = await service.moderateListing({ ...TARGET, interest: 'texto racista de teste' });
    expect(result.action).toBe('masked');
    expect(result.category).toBe('HATE');
    expect(prisma.listingModeration.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ category: 'HATE' }) })
    );
  });

  it('LLM sem categoria mas adequada=false e confiança alta cai em OTHER e mascara', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      llmResponse({ adequate: false, category: null, reason: 'não parece negociação', confidence: 0.85 })
    );
    const { service } = buildService({ fetchImpl });
    const result = await service.moderateListing({ ...TARGET, interest: 'frase solta sem sentido comercial' });
    expect(result.action).toBe('masked');
    expect(result.category).toBe('OTHER');
  });

  it('negociação curta real ("20k", "Aceito ofertas") é mantida', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(llmResponse({ adequate: true, category: null, reason: '', confidence: 0.95 }));
    const { service, prisma } = buildService({ fetchImpl });
    for (const interest of ['20k', 'Aceito ofertas', 'Zinthos mínimo 15k', 'Primo do Fogaça']) {
      const result = await service.moderateListing({ ...TARGET, interest });
      expect(result.action).toBe('kept');
    }
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
  });
});

describe('exceções de moderação (Permitir no admin)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('normaliza acentos, caixa e pontuação', () => {
    expect(normalizeModerationText('  Aceito Ofertas!!  ')).toBe('aceito ofertas');
    expect(normalizeModerationText('Zinthos mínimo 15k')).toBe('zinthos minimo 15k');
  });

  it('igual normalizado ou Jaccard >= 0.8 é similar; texto diferente não', () => {
    expect(isSimilarModerationText('caro!', 'caro')).toBe(true);
    expect(isSimilarModerationText('aceito ofertas de zinthos', 'aceito ofertas de zinthos acima')).toBe(true);
    expect(isSimilarModerationText('aceito ofertas', 'zinthos minimo 15k')).toBe(false);
    expect(isSimilarModerationText('', 'caro')).toBe(false);
  });

  it('exceção igual/similar mantém sem heurística nem LLM', async () => {
    const fetchImpl = vi.fn();
    const { service, prisma } = buildService({ fetchImpl, exceptions: ['troco por 10k porra'] });
    const result = await service.moderateListing({ ...TARGET, interest: 'Troco por 10k, porra!' });
    expect(result.action).toBe('kept');
    expect(result.model).toBe('exception');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(prisma.marketListing.updateMany).not.toHaveBeenCalled();
    expect(prisma.listingModeration.create).not.toHaveBeenCalled();
  });

  it('texto só com pontuação/emoji não consulta tabela de exceções', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(llmResponse({ adequate: true, confidence: 0.9 }));
    const { service, prisma } = buildService({ fetchImpl, exceptions: ['aceito ofertas'] });
    await service.moderateListing({ ...TARGET, interest: '!!! 🔥' });
    expect(prisma.listingModerationException.findMany).not.toHaveBeenCalled();
  });

  it('falha ao ler exceções é fail-open e segue fluxo normal', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(llmResponse({ adequate: true, confidence: 0.9 }));
    const { service, prisma } = buildService({ fetchImpl });
    prisma.listingModerationException.findMany.mockRejectedValueOnce(new Error('db down'));
    const result = await service.moderateListing({ ...TARGET, interest: 'Aceito propostas' });
    expect(result.action).toBe('kept');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('heuristicSpoiler', () => {
  it.each([
    ['O thor morre', true],
    ['Thor morrwu', true],
    ['O tony volta em doomsday', true],
    ['ele retorna na próxima temporada', true],
    ['Antony', false],
    ['procuro Thor, só de Marvel', false],
    ['qualquer oferta de zinthos acima de 10k', false],
    ['É o homem de ferro, Sherlock e muitos outros em um só pô, lendária nele NO MINIMO.', false],
    ['troco personagem morto-vivo por zinthos', false],
    ['o Thor morre?', false],
    ['qual é o desfecho do Thor no filme de 2026, alguém sabe?', false],
  ])('"%s" -> %s', (text, expected) => {
    expect(heuristicSpoiler(text)).toBe(expected);
  });
});
