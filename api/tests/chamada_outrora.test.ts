import { describe, it, expect } from 'vitest';
import { getChamadaOutroraState, applyChamadaOutroraWeight } from '../src/utils/chamadaOutrora.js';

const START = '2027-02-01T00:00:00.000Z';
const startMs = Date.parse(START);
const DAY = 86_400_000;
const base = { startIso: START, peakPercent: 1500, fullDays: 20, decayDays: 10 };

describe('Chamada de Outrora', () => {
  it('desligada sem start ou com start inválido', () => {
    expect(getChamadaOutroraState({ ...base, startIso: '' }).active).toBe(false);
    expect(getChamadaOutroraState({ ...base, startIso: 'não-é-data' }).active).toBe(false);
    expect(getChamadaOutroraState({ ...base, startIso: '' }).multiplier).toBe(1);
  });

  it('inativa antes do início', () => {
    const s = getChamadaOutroraState({ ...base, now: startMs - DAY });
    expect(s.active).toBe(false);
    expect(s.percent).toBe(0);
  });

  it('pico +1500% (16x) nos primeiros 20 dias', () => {
    for (const d of [0, 1, 19.9]) {
      const s = getChamadaOutroraState({ ...base, now: startMs + d * DAY });
      expect(s.active).toBe(true);
      expect(s.percent).toBe(1500);
      expect(s.multiplier).toBe(16);
    }
  });

  it('decaimento linear: metade do pico no dia 25, zero aos 30 dias', () => {
    expect(getChamadaOutroraState({ ...base, now: startMs + 20 * DAY }).percent).toBe(1500);
    expect(getChamadaOutroraState({ ...base, now: startMs + 25 * DAY }).percent).toBe(750);
    expect(getChamadaOutroraState({ ...base, now: startMs + 29 * DAY }).percent).toBe(150);
    const done = getChamadaOutroraState({ ...base, now: startMs + 30 * DAY });
    expect(done.active).toBe(false);
    expect(done.percent).toBe(0);
    expect(done.multiplier).toBe(1);
    expect(getChamadaOutroraState({ ...base, now: startMs + 45 * DAY }).active).toBe(false);
  });

  it('aplica o multiplicador ao peso base e respeita inativo', () => {
    const peak = getChamadaOutroraState({ ...base, now: startMs + DAY });
    expect(applyChamadaOutroraWeight(100, peak)).toBe(1600);
    expect(applyChamadaOutroraWeight(100, getChamadaOutroraState({ ...base, startIso: '' }))).toBe(100);
  });

  it('simulação: 16x divide o 1-em-X base por 16', () => {
    // Base da triagem do feedback #120: Comum 1 em 148.233, Lendário 1 em 2.470.558.
    const peak = getChamadaOutroraState({ ...base, now: startMs + DAY });
    expect(Math.round(148_233 / peak.multiplier)).toBe(9265);
    expect(Math.round(2_470_558 / peak.multiplier)).toBe(154410);
    expect(peak.multiplier).toBeLessThan(31); // 3000% (31x) foi descartado pelo operador
  });
});
