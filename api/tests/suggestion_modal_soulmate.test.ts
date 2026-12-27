import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');
const modalSrc = fs.readFileSync(path.join(publicDir, 'js/suggestion-modal.js'), 'utf8');

function loadLockMethods(getElementById: (id: string) => any) {
  const start = modalSrc.indexOf('    _isSoulmate() {');
  const end = modalSrc.indexOf('    _resetLegendaryVerification() {', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const ctx: any = { console, document: { getElementById } };
  vm.createContext(ctx);
  vm.runInContext(`globalThis.Modal = { ${modalSrc.slice(start, end)} };`, ctx);
  return ctx;
}

function fakeEl() {
  return {
    disabled: false,
    value: 'COMMON',
    classList: {
      _hidden: true,
      toggle(name: string, force?: boolean) { if (name === 'hidden') this._hidden = Boolean(force); },
      contains(name: string) { return name === 'hidden' ? this._hidden : false; },
    },
  };
}

describe('suggestion-modal: raridade desabilitada para soulmate', () => {
  it('desabilita o select e mostra o aviso quando isSoulmate', () => {
    const select: any = fakeEl();
    const warning: any = fakeEl();
    const ctx = loadLockMethods((id: string) => (id === 'suggest-edit-rarity' ? select : id === 'suggest-soulmate-rarity-warning' ? warning : null));
    vm.runInContext(`
      Modal._activeCharacter = { baseRarity: 'EPIC', isSoulmate: true };
      Modal._applySoulmateRarityLock();
    `, ctx);
    expect(select.disabled).toBe(true);
    expect(select.value).toBe('EPIC');
    expect(warning.classList.contains('hidden')).toBe(false);
  });

  it('mantém o select habilitado e esconde o aviso quando não é soulmate', () => {
    const select: any = fakeEl();
    const warning: any = fakeEl();
    const ctx = loadLockMethods((id: string) => (id === 'suggest-edit-rarity' ? select : id === 'suggest-soulmate-rarity-warning' ? warning : null));
    vm.runInContext(`
      Modal._activeCharacter = { baseRarity: 'RARE', isSoulmate: false };
      Modal._applySoulmateRarityLock();
    `, ctx);
    expect(select.disabled).toBe(false);
    expect(warning.classList.contains('hidden')).toBe(true);
  });

  it('tem aviso sob o campo e guarda de submit no arquivo', () => {
    expect(modalSrc).toContain('id="suggest-soulmate-rarity-warning"');
    expect(modalSrc).toContain('Personagens soulmate não aceitam sugestões de troca de raridade.');
    expect(modalSrc).toContain('typeof char.isSoulmate');
  });
});
