import { describe, it, expect } from 'vitest';
import { computeOverload, computeHostingCosts } from '../src/services/HostingFeeService.js';
import { config } from '../src/config.js';

/**
 * Taxa de Sobrelotação: haréns acima de HOSTING_OVERLOAD_THRESHOLD pagam
 * HOSTING_OVERLOAD_PERCENT_PER_WAIFU% sobre o total da taxa por personagem excedente,
 * independente de raridade. Abaixo ou no limite, a sobrecarga é zero.
 */
describe('Taxa de Sobrelotação', () => {
  const rates = { COMMON: 1, UNCOMMON: 3, RARE: 8, EPIC: 15, LEGENDARY: 40 };
  const threshold = config.HOSTING_OVERLOAD_THRESHOLD;
  const pct = config.HOSTING_OVERLOAD_PERCENT_PER_WAIFU;

  it('limites padrão conforme o plano do operador (500 e 0.8%)', () => {
    expect(threshold).toBe(500);
    expect(pct).toBe(0.8);
  });

  it('computeOverload: sem sobrecarga até o limite', () => {
    expect(computeOverload(0, 1000)).toEqual({ excess: 0, increasePercent: 0, fee: 0 });
    expect(computeOverload(threshold, 1000)).toEqual({ excess: 0, increasePercent: 0, fee: 0 });
  });

  it('computeOverload: acima do limite soma percentual por personagem excedente', () => {
    // Exemplo do operador: 781 personagens -> 281 excedentes -> +224,8% de aumento
    const info = computeOverload(781, 1000);
    expect(info.excess).toBe(281);
    expect(info.increasePercent).toBeCloseTo(281 * 0.8, 5);
    expect(info.fee).toBe(2248); // 1000 * 224.8% arredondado
  });

  it('computeHostingCosts: totalCost inclui a sobrecarga; baseCost fica separada', () => {
    // 501 personagens comuns: base 501z, 1 excedente -> +0.8% -> 501 * 1.008 = 505 (arredondado)
    const entries = Array.from({ length: threshold + 1 }, () => ({ rarity: 'COMMON' as const, isSoulmate: false }));
    const r = computeHostingCosts(entries, rates);
    expect(r.baseCost).toBe(threshold + 1);
    expect(r.overload.excess).toBe(1);
    expect(r.overload.fee).toBe(Math.round((r.baseCost * r.overload.increasePercent) / 100));
    expect(r.totalCost).toBe(r.baseCost + r.overload.fee);
  });

  it('computeHostingCosts: harém abaixo do limite não paga nada a mais', () => {
    const entries = Array.from({ length: 100 }, () => ({ rarity: 'RARE' as const, isSoulmate: false }));
    const r = computeHostingCosts(entries, rates);
    expect(r.baseCost).toBe(800);
    expect(r.overload).toEqual({ excess: 0, increasePercent: 0, fee: 0 });
    expect(r.totalCost).toBe(800);
  });

  it('computeOverload: parâmetros explícitos ignoram o config (caso de borda no limite)', () => {
    expect(computeOverload(10, 100, 10, 1)).toEqual({ excess: 0, increasePercent: 0, fee: 0 });
    expect(computeOverload(11, 100, 10, 1)).toEqual({ excess: 1, increasePercent: 1, fee: 1 });
  });
});