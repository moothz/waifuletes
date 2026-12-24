import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set<string>();
  return {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    checked: false,
    disabled: false,
    src: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: { display: '', setProperty: () => {} },
    className: '',
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c: string) => classes.has(c),
    },
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    select: () => {},
  };
}

function createHarness() {
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const body = createMockElement('body');
  const document: any = {
    body,
    cookie: '',
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => createMockElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const windowObj: any = {
    location: { origin: 'https://waifuletes.test', pathname: '/user/pub_test', search: '', hash: '' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    history: { replaceState: () => {} },
    addEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => cb(),
  };
  return { getEl, document, windowObj };
}

function loadCtx() {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const { getEl, document, windowObj } = createHarness();
  const ctx = vm.createContext({
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    history: windowObj.history,
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URL,
    URLSearchParams,
    console,
    Api: { get: vi.fn(), showToast: () => {}, escapeHtml: (s: string) => String(s) },
  });
  vm.runInContext(userJs, ctx);
  return { ctx, getEl };
}

// Feedback #135: waifus em ofertas PENDING somem do seletor de ofertas.
describe('🚫 Waifus em ofertas pendentes fora do seletor (feedback #135)', () => {
  it('collectPendingOfferWaifuIds só coleta PENDING (cancelada/recusada/aceita liberam)', () => {
    const { ctx } = loadCtx();
    vm.runInContext(
      `globalThis.__pending = collectPendingOfferWaifuIds([
        { status: 'PENDING', offeredItems: { waifuIds: ['a', 'b'] } },
        { status: 'CANCELLED', offeredItems: { waifuIds: ['c'] } },
        { status: 'REJECTED', offeredItems: { waifuIds: ['d'] } },
        { status: 'ACCEPTED', offeredItems: { waifuIds: ['e'] } },
        { status: 'PENDING', offeredItems: {} },
        { status: 'PENDING', offeredItems: { waifuIds: ['b', 'f'] } },
        null,
      ]);`,
      ctx
    );
    const ids = vm.runInContext('[...globalThis.__pending].sort()', ctx);
    expect(ids).toEqual(['a', 'b', 'f']);
    expect(vm.runInContext('collectPendingOfferWaifuIds(null).size', ctx)).toBe(0);
  });

  it('remember/forget atualizam o cache e o picker exclui os pendentes', () => {
    const { ctx } = loadCtx();
    vm.runInContext(
      `
      rememberPendingOfferWaifuIds(['a']);
      globalThis.__afterRemember = [...pendingOfferWaifuIds].sort();
      globalThis.__eligiblePending = getEligibleUnlockedHaremEntries([
        { character: { id: 'a', name: 'Rem', baseRarity: 'LEGENDARY' }, isLocked: false, keys: 1 },
        { character: { id: 'b', name: 'Asuka', baseRarity: 'EPIC' }, isLocked: false, keys: 1 },
      ], pendingOfferWaifuIds);
      forgetPendingOfferWaifuIds(['a']);
      globalThis.__afterForget = [...pendingOfferWaifuIds].sort();
      globalThis.__eligible = getEligibleUnlockedHaremEntries([
        { character: { id: 'a', name: 'Rem', baseRarity: 'LEGENDARY' }, isLocked: false, keys: 1 },
        { character: { id: 'b', name: 'Asuka', baseRarity: 'EPIC' }, isLocked: false, keys: 1 },
      ], pendingOfferWaifuIds);
      `,
      ctx
    );
    expect(vm.runInContext('globalThis.__afterRemember', ctx)).toEqual(['a']);
    expect(vm.runInContext('globalThis.__eligiblePending.map(e => e.character.id)', ctx)).toEqual(['b']);
    expect(vm.runInContext('globalThis.__afterForget', ctx)).toEqual([]);
    // Após liberar (cancelamento), os dois voltam ao seletor.
    expect(vm.runInContext('globalThis.__eligible.map(e => e.character.id)', ctx)).toEqual(['a', 'b']);
  });
});
