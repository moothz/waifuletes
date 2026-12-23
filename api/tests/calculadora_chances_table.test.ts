import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const JS_PATH = path.resolve(process.cwd(), 'public/js/calculadora-chances.js');
const HTML_PATH = path.resolve(process.cwd(), 'public/calculadora-chances.html');

function makeEl(id: string) {
  const el: any = {
    id,
    value: '',
    checked: false,
    textContent: '',
    style: {},
    max: '',
    dataset: {},
    listeners: {} as Record<string, Function[]>,
    addEventListener(type: string, fn: Function) {
      (this.listeners[type] ??= []).push(fn);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    contains: () => false,
  };
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set: (v: string) => { html = v; },
  });
  return el;
}

function constantsFixture() {
  const byRarity = Object.fromEntries(
    (['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'] as const).map((r, i) => [r, {
      total: 100000 - i * 10000, claimed: 10, available: 99990 - i * 10000,
      percentageClaimed: 0.01, scarcityMultiplier: 1, days: 7,
      basePrice: 1000, dynamicPrice: 1000, cotaPrice: 250,
    }]),
  );
  return {
    pool: {
      totalActive: 400000,
      genderCounts: { FEMALE: 200000, MALE: 180000, OTHER: 20000 },
      femaleEligibleRatio: 0.55,
      maleEligibleRatio: 0.5,
      byRarity,
    },
    macro: {
      circulatingKakera: 100_000_000, baseMoneySupply: 100_000_000,
      inflationMultiplier: 1.1, inflationPercent: 10, inflationAlpha: 0.5,
      scarcityBeta: { COMMON: 1, UNCOMMON: 1, RARE: 1, EPIC: 1, LEGENDARY: 1 },
    },
    constants: {
      rarityBaseWeights: { COMMON: 300, UNCOMMON: 250, RARE: 150, EPIC: 60, LEGENDARY: 20 },
      cotaRollMultipliers: {
        COMMON: [4, 10, 25], UNCOMMON: [4, 10, 25], RARE: [8, 10, 50],
        EPIC: [8, 20, 42], LEGENDARY: [10, 30, 60],
      },
      legendaryChanceCap: 0.008, weeklyLegendaryHardCap: 8,
      legendaryPityStepPercent: 50, legendaryPityMaxWeeks: 4, legendaryPityCapPercent: 2.0,
      pityInactivityDays: 5,
      cotaPityStepFreePercent: 50, cotaPityStepMarriedPercent: 75, cotaPityMaxWeeks: 4,
      rollRankMaxDifficulty: 7, rollRankRefCutoff: 20000,
      rollMaxBase: 9, rollRegenSeconds: 300, rollRegenAccelFactor: 1000,
      rollScrapBonusFactor: 0.1, rollScrapBonusCap: 1, wishlistMaxItems: 1000,
      soulmateKeysRequired: 10, rankingBasePoints: {}, keyRankingBaseFactor: 0.75,
      keyRankingFullPoints: {}, soulmateRankingBonusRate: 0,
      daily: { streakMaxDays: 7, streakMissPenalty: 0.5 },
      hosting: {},
      baseDailyZinthos: 50000,
      rarityDays: { COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5 },
      marriedKeyProgressionWeights: [1, 1, 1, 1, 1, 1, 1, 1, 1],
      haremExtraKeySurchargePercent: 0,
      rarityDivorceValues: { COMMON: 100, UNCOMMON: 200, RARE: 300, EPIC: 400, LEGENDARY: 500 },
      rarityKeyDivorceBonus: { COMMON: 10, UNCOMMON: 20, RARE: 30, EPIC: 40, LEGENDARY: 50 },
      soulmateDivorceValues: { COMMON: 1000, UNCOMMON: 2000, RARE: 3000, EPIC: 4000, LEGENDARY: 5000 },
      rankMultiplierMax: 5, rankMultiplierExponent: 2, divorcePenaltyRate: 0.1,
      competitorInvestmentRefundRate: 0.5,
    },
  };
}

async function loadCalculator() {
  const els = new Map<string, any>();
  const getEl = (id: string) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id)!;
  };
  // Valores padrão espelhando o HTML real.
  const defaults: Record<string, { value?: string; checked?: boolean }> = {
    rarity: { value: 'LEGENDARY' }, 'rank-pos': { value: '1' }, 'goal-mode': { value: 'evolve' },
    'keys-current': { value: '1' }, 'keys-target': { value: '10' }, shares: { value: '3' },
    'donor-reais': { value: '0' }, 'wish-size': { value: '1000' }, 'in-wishlist': { checked: true },
    'gender-filter': { value: 'ALL' }, 'weekly-leg': { value: '0' }, 'leg-pity': { value: '0' },
    'cota-pity': { value: '0' }, 'rolls-day': { value: '150' }, 'zinthos-day': { value: '500000' },
    'char-search': { value: '' },
  };
  for (const [id, d] of Object.entries(defaults)) {
    const el = getEl(id);
    if (d.value !== undefined) el.value = d.value;
    if (d.checked !== undefined) el.checked = d.checked;
  }

  let domReady: Function | null = null;
  const documentMock: any = {
    getElementById: getEl,
    addEventListener: (type: string, fn: Function) => { if (type === 'DOMContentLoaded') domReady = fn; },
    querySelectorAll: () => [],
  };
  const context: any = {
    document: documentMock,
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => ({ json: async () => ({ success: true, data: constantsFixture() }) }),
    Api: { initTheme: () => {} },
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(readFileSync(JS_PATH, 'utf8'), context);
  expect(domReady).toBeTruthy();
  await (domReady as unknown as Function)();
  return { els, getEl };
}

const parseNum = (s: string) => Number(String(s).replace(/[^\d]/g, ''));
const parsePct = (s: string) => Number(String(s).replace(',', '.').replace('%', ''));

function rowsOf(els: Map<string, any>) {
  const html: string = els.get('shares-tbody')!.innerHTML;
  return [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) => {
    const cells = [...m[1].matchAll(/<td>(.*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]+>/g, ''));
    return { raw: m[0], cells };
  });
}

describe('🧮 calculadora de chances — tabela raridade × cotas (feedback #129)', () => {
  it('renderiza 5 raridades × 0–3 cotas com média, p50, p90 e P(≥1 em 288)', async () => {
    const { els, getEl } = await loadCalculator();
    const rows = rowsOf(els);
    expect(rows).toHaveLength(20);
    expect(getEl('shares-table-window').textContent).toContain('288');
    expect(getEl('shares-table-assumptions').textContent).toMatch(/rank #1/);
    expect(getEl('shares-table-assumptions').textContent).toMatch(/janela de 288 rolls\/dia/);

    const first = rows[0];
    expect(first.cells[0]).toContain('Comum');
    expect(first.cells[1]).toContain('0 (sem cota)');
    expect(first.cells[2]).toBe('1x');
    expect(parseNum(first.cells[3])).toBeGreaterThan(0); // 1 em X
    expect(parseNum(first.cells[4])).toBeGreaterThan(0); // média
    expect(parseNum(first.cells[5])).toBeGreaterThan(0); // p50
    expect(parseNum(first.cells[6])).toBeGreaterThan(parseNum(first.cells[4])); // p90 > média
    expect(parsePct(first.cells[7])).toBeGreaterThan(0);
    expect(parsePct(first.cells[7])).toBeLessThanOrEqual(100);

    // Linha atual (LEGENDARY, 3 cotas) destacada.
    const current = rows.find((r) => r.raw.includes('calc-row-current'));
    expect(current?.cells[0]).toContain('Lendário');
    expect(current?.cells[1]).toContain('3 cotas');
  });

  it('média e P caem/subem monotonicamente com as cotas em cada raridade', async () => {
    const { els } = await loadCalculator();
    const rows = rowsOf(els);
    for (let g = 0; g < 5; g++) {
      const group = rows.slice(g * 4, g * 4 + 4);
      const means = group.map((r) => parseNum(r.cells[4]));
      const p90s = group.map((r) => parseNum(r.cells[6]));
      const probs = group.map((r) => parsePct(r.cells[7]));
      expect(means).toEqual([...means].sort((a, b) => b - a)); // decrescente
      expect(p90s).toEqual([...p90s].sort((a, b) => b - a));
      expect(probs).toEqual([...probs].sort((a, b) => a - b)); // crescente
      expect(means[0]).toBeGreaterThan(means[3]);
      expect(probs[3]).toBeGreaterThan(probs[0]);
    }
    // LEGENDARY 3 cotas = 60x (não 25x).
    expect(rows[19].cells[2]).toBe('60x');
    expect(rows[19].cells[1]).toContain('3 cotas');
    // EPIC 2 cotas = 20x; RARE 1 cota = 8x.
    expect(rows[14].cells[2]).toBe('20x');
    expect(rows[9].cells[2]).toBe('8x');
  });

  it('hint de cotas usa a curva da raridade selecionada', async () => {
    const { getEl } = await loadCalculator();
    // Default do HTML: LEGENDARY selecionada.
    expect(getEl('shares-hint').textContent).toContain('1 cota = 10x');
    expect(getEl('shares-hint').textContent).toContain('3 cotas = 60x');
    expect(getEl('res-onein').textContent).toMatch(/^1 em \d/);
    expect(getEl('res-p50p90').textContent).toMatch(/^p50: [\d.]+ rolls · p90: [\d.]+ rolls$/);
  });

  it('HTML expõe a seção da tabela com o cachebuster único do JS', () => {
    const html = readFileSync(HTML_PATH, 'utf8');
    expect(html).toContain('id="shares-tbody"');
    expect(html).toContain('id="res-onein"');
    expect(html).toContain('id="res-p50p90"');
    expect(html).toContain('id="shares-hint"');
    expect(html).toContain('/js/calculadora-chances.js?v=20261223-tabela-cotas');
    expect(html).not.toContain('?v=20261211-soulmate-ranking');
  });
});
