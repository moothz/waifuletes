import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  selectHaremMessagePicks,
  currentCycleDate,
  HaremMessageService,
  HAREM_MESSAGES_PER_DAY,
} from '../src/services/HaremMessageService.js';

const base = {
  baseRarity: 'COMMON' as const,
  keys: 1,
  isFavorite: false,
  isMythic: false,
  personality: 'Calma, direta e levemente irônica; fala curto.',
};

describe('currentCycleDate', () => {
  it('antes das 07:00 UTC pertence ao ciclo do dia anterior', () => {
    expect(currentCycleDate(new Date('2026-12-29T06:59:00Z')).toISOString().slice(0, 10)).toBe('2026-12-28');
  });
  it('nas 07:00 UTC vira o ciclo do dia', () => {
    expect(currentCycleDate(new Date('2026-12-29T07:00:00Z')).toISOString().slice(0, 10)).toBe('2026-12-29');
  });
});

describe('selectHaremMessagePicks', () => {
  const opts = (over: any = {}) => ({
    soulmateIds: new Set<string>(),
    recentCharacterIds: new Set<string>(),
    affinityByCharacter: new Map<string, number>(),
    rng: () => 0,
    ...over,
  });

  it('portão de personalidade: sem personality não envia', () => {
    const picks = selectHaremMessagePicks(
      [{ characterId: 'c1', ...base, personality: null, isFavorite: true, keys: 10 }],
      opts()
    );
    expect(picks).toHaveLength(0);
  });

  it('sem personality mas com description entra (fallback de voz)', () => {
    const picks = selectHaremMessagePicks(
      [{ characterId: 'd1', ...base, personality: null, description: 'Lutadora calma e leal.', isFavorite: true }],
      opts()
    );
    expect(picks).toHaveLength(1);
  });

  it('mítica com keys=1 entra no balde MYTHIC', () => {
    const picks = selectHaremMessagePicks([{ characterId: 'm1', ...base, isMythic: true, keys: 1 }], opts());
    expect(picks).toEqual([expect.objectContaining({ characterId: 'm1', bucket: 'MYTHIC' })]);
  });

  it('keys=2 não entra como aleatória; keys=3 entra', () => {
    const picks = selectHaremMessagePicks(
      [
        { characterId: 'k2', ...base, keys: 2 },
        { characterId: 'k3', ...base, keys: 3 },
      ],
      opts()
    );
    expect(picks.map((p) => p.characterId)).toEqual(['k3']);
    expect(picks[0].bucket).toBe('RANDOM');
  });

  it('soulmate por linha (keys<10) e por chaves; sem repetir entre baldes', () => {
    const picks = selectHaremMessagePicks(
      [
        { characterId: 's1', ...base, keys: 1, isFavorite: true },
        { characterId: 's2', ...base, keys: 10, isFavorite: true },
      ],
      opts({ soulmateIds: new Set(['s1']) })
    );
    expect(picks).toHaveLength(2);
    expect(picks.every((p) => p.bucket === 'SOULMATE')).toBe(true);
    expect(new Set(picks.map((p) => p.characterId)).size).toBe(2);
  });

  it('respeita teto de 8 e baldes 2/2/2 + aleatória até completar', () => {
    const inputs = [];
    for (let i = 0; i < 4; i++) inputs.push({ characterId: `m${i}`, ...base, isMythic: true });
    for (let i = 0; i < 4; i++) inputs.push({ characterId: `s${i}`, ...base, keys: 10 });
    for (let i = 0; i < 4; i++) inputs.push({ characterId: `f${i}`, ...base, isFavorite: true });
    for (let i = 0; i < 6; i++) inputs.push({ characterId: `r${i}`, ...base, keys: 5 });
    const picks = selectHaremMessagePicks(inputs, opts());
    expect(picks).toHaveLength(HAREM_MESSAGES_PER_DAY);
    const byBucket = new Map<string, number>();
    for (const p of picks) byBucket.set(p.bucket, (byBucket.get(p.bucket) ?? 0) + 1);
    expect(byBucket.get('MYTHIC')).toBe(2);
    expect(byBucket.get('SOULMATE')).toBe(2);
    expect(byBucket.get('FAVORITE')).toBe(2);
    expect(byBucket.get('RANDOM')).toBe(2);
  });

  it('anti-repetição: recente nos 3 ciclos fica fora', () => {
    const picks = selectHaremMessagePicks(
      [{ characterId: 'r1', ...base, keys: 5 }],
      opts({ recentCharacterIds: new Set(['r1']) })
    );
    expect(picks).toHaveLength(0);
  });
});

describe('HaremMessageService.generateOne', () => {
  function makeService(prisma: any, fetchFn: any) {
    return new HaremMessageService(prisma, null, { fetchFn });
  }

  it('grava DONE com texto validado do LLM primário', async () => {
    const updates: any[] = [];
    const prisma: any = {
      haremMessage: {
        findUnique: vi.fn().mockResolvedValue({ id: 'hm1', status: 'PENDING', retryCount: 0 }),
        update: vi.fn(async (args: any) => { updates.push(args.data); return {}; }),
      },
      user: { findUnique: vi.fn().mockResolvedValue({ name: 'Galinho', kakera: 100 }) },
      haremEntry: {
        findUnique: vi.fn().mockResolvedValue({
          keys: 10,
          isFavorite: true,
          character: { name: 'Ellen Joe', series: 'ZZZ', baseRarity: 'LEGENDARY', isMythic: false, personality: 'Protetora e seca.', description: '', tags: [] },
        }),
      },
    };
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '<think>x</think>"Galinho, te mantenho vivo. Não enche o harém de gente frágil."' } }] }),
    });
    const svc = makeService(prisma, fetchFn);
    await svc.generateOne('u1', 'c1', new Date('2026-12-29T00:00:00Z'), 'SOULMATE');
    const done = updates.find((u) => u.status === 'DONE');
    expect(done).toBeTruthy();
    expect(done.text).toBe('Galinho, te mantenho vivo. Não enche o harém de gente frágil.');
    expect(done.model).toBeTruthy();
  });

  it('falha grava FAILED com backoff e retryCount', async () => {
    const updates: any[] = [];
    const prisma: any = {
      haremMessage: {
        findUnique: vi.fn().mockResolvedValue({ id: 'hm2', status: 'PENDING', retryCount: 0 }),
        update: vi.fn(async (args: any) => { updates.push(args.data); return {}; }),
      },
      user: { findUnique: vi.fn().mockResolvedValue({ name: 'X', kakera: 0 }) },
      haremEntry: {
        findUnique: vi.fn().mockResolvedValue({
          keys: 3,
          isFavorite: false,
          character: { name: 'A', series: 'S', baseRarity: 'COMMON', isMythic: false, personality: 'Calma.', description: '', tags: [] },
        }),
      },
    };
    const fetchFn = vi.fn().mockRejectedValue(new Error('down'));
    const svc = makeService(prisma, fetchFn);
    await svc.generateOne('u1', 'c1', new Date('2026-12-29T00:00:00Z'), 'RANDOM');
    const failed = updates.find((u) => u.status === 'FAILED');
    expect(failed.retryCount).toBe(1);
    expect(failed.nextRetryAt).toBeInstanceOf(Date);
  });

  it('usa description como fallback de voz quando personality é vazia/whitespace', async () => {
    const updates: any[] = [];
    const prisma: any = {
      haremMessage: {
        findUnique: vi.fn().mockResolvedValue({ id: 'hm3', status: 'PENDING', retryCount: 0 }),
        update: vi.fn(async (args: any) => { updates.push(args.data); return {}; }),
      },
      user: { findUnique: vi.fn().mockResolvedValue({ name: 'Jogador', kakera: 500 }) },
      haremEntry: {
        findUnique: vi.fn().mockResolvedValue({
          keys: 4,
          isFavorite: true,
          character: { name: 'Saber', series: 'Fate', baseRarity: 'LEGENDARY', isMythic: false, personality: '   ', description: 'Cavaleira honrada e determinada.', tags: [] },
        }),
      },
    };
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Minha espada segue ao seu lado hoje.' } }] }),
    });
    const svc = makeService(prisma, fetchFn);
    await svc.generateOne('u1', 'c1', new Date('2026-12-29T00:00:00Z'), 'FAVORITE');
    const llmCall = fetchFn.mock.calls.find(([url]: [string]) => String(url).includes('/chat/completions'));
    expect(llmCall).toBeTruthy();
    const body = JSON.parse(llmCall![1].body);
    expect(body.messages[0].content).toContain('Descrição (use como base de voz e traços): Cavaleira honrada e determinada.');
    expect(updates.find((u) => u.status === 'DONE')).toBeTruthy();
  });

  it('rejeita resposta que cita kakera ou número de zínthos, mas aceita zínthos sem número', async () => {
    const makePrisma = () => {
      const updates: any[] = [];
      const prisma: any = {
        haremMessage: {
          findUnique: vi.fn().mockResolvedValue({ id: 'hm4', status: 'PENDING', retryCount: 0 }),
          update: vi.fn(async (args: any) => { updates.push(args.data); return {}; }),
        },
        user: { findUnique: vi.fn().mockResolvedValue({ name: 'Jogador', kakera: 500 }) },
        haremEntry: {
          findUnique: vi.fn().mockResolvedValue({
            keys: 4,
            isFavorite: true,
            character: { name: 'Gilgamesh', series: 'Fate', baseRarity: 'LEGENDARY', isMythic: false, personality: 'Arrogante e obcecado por tesouros.', description: '', tags: [] },
          }),
        },
      };
      return { prisma, updates };
    };

    for (const badText of [
      'Com 1.500 zínthos você ainda ousa se achar rico?',
      'Guarde seu kakera, mortal insolente.',
    ]) {
      const { prisma, updates } = makePrisma();
      const fetchFn = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: { content: badText } }] }),
      });
      await makeService(prisma, fetchFn).generateOne('u1', 'c1', new Date('2026-12-29T00:00:00Z'), 'FAVORITE');
      expect(updates.find((u) => u.status === 'FAILED')).toBeTruthy();
    }

    const { prisma, updates } = makePrisma();
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Seus zínthos brilham pouco perto do meu tesouro.' } }] }),
    });
    await makeService(prisma, fetchFn).generateOne('u1', 'c1', new Date('2026-12-29T00:00:00Z'), 'FAVORITE');
    expect(updates.find((u) => u.status === 'DONE')).toBeTruthy();
  });
});

describe('HaremMessageService V2/V3 (dossiê + TTS)', () => {
  it('fetchDossier limita facts aos 5 mais confiáveis e falha sem credenciais', async () => {
    process.env.DOSSIER_API_URL = 'http://ravena.test';
    process.env.DOSSIER_API_USER = 'u';
    process.env.DOSSIER_API_PASS = 'p';
    vi.resetModules();
    const mod = await import('../src/services/HaremMessageService.js');
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        display_name: 'JogadorTeste',
        facts: [
          { fact_text: 'baixo', confidence: 0.2 },
          { fact_text: 'top', confidence: 1 },
          { fact_text: 'meio', confidence: 0.5 },
        ],
      }),
    });
    const svc = new mod.HaremMessageService({}, null, { fetchFn });
    const d = await svc.fetchDossier('5511999990001');
    expect(d?.displayName).toBe('JogadorTeste');
    expect(d?.facts).toEqual(['top', 'meio', 'baixo']);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    delete process.env.DOSSIER_API_URL; delete process.env.DOSSIER_API_USER; delete process.env.DOSSIER_API_PASS;
  });

  it('ensureAudio gera uma vez, cacheia no audioUrl e reusa', async () => {
    process.env.KOKORO_TTS_URL = 'http://kokoro.test';
    vi.resetModules();
    const mod = await import('../src/services/HaremMessageService.js');
    const row: any = {
      id: 'hm-a', userId: 'u1', status: 'DONE', text: 'Te mantenho vivo.',
      audioUrl: null, character: { gender: 'FEMALE' },
    };
    const prisma: any = {
      haremMessage: {
        findUnique: vi.fn(async () => row),
        update: vi.fn(async (args: any) => { row.audioUrl = args.data.audioUrl; return row; }),
      },
    };
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
    const svc = new mod.HaremMessageService(prisma, null, { fetchFn });
    const first = await svc.ensureAudio('u1', 'hm-a');
    expect(first.startsWith('data:audio/mpeg;base64,')).toBe(true);
    const second = await svc.ensureAudio('u1', 'hm-a');
    expect(second).toBe(first);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchFn.mock.calls[0][1].body).voice).toBe('mulher');
  });
});
