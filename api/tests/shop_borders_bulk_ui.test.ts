import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';

const SHOP_JS = fs.readFileSync(path.resolve(__dirname, '../public/js/shop.js'), 'utf-8');

function makeElement(tag = 'div') {
  const el: any = {
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {},
    children: [] as any[],
    _innerHTML: '',
    _listeners: new Map<string, Array<() => void>>(),
    _style: new Map<string, string>(),
    _classes: new Set<string>(),
    _attrs: new Map<string, string>(),
    disabled: false,
    checked: false,
    value: '',
    textContent: '',
  };
  el.classList = {
    add: (...cls: string[]) => cls.forEach((c) => el._classes.add(c)),
    remove: (...cls: string[]) => cls.forEach((c) => el._classes.delete(c)),
    toggle: (c: string, force?: boolean) => {
      const has = el._classes.has(c);
      const want = force === undefined ? !has : force;
      if (want) el._classes.add(c);
      else el._classes.delete(c);
      return want;
    },
    contains: (c: string) => el._classes.has(c),
  };
  el.style = {
    setProperty: (n: string, v: string) => el._style.set(n, String(v)),
    removeProperty: (n: string) => el._style.delete(n),
    getPropertyValue: (n: string) => el._style.get(n) || '',
  };
  Object.defineProperty(el, 'innerHTML', {
    get: () => el._innerHTML,
    set: (v: string) => {
      el._innerHTML = String(v);
      el.children = [];
    },
  });
  el.setAttribute = (n: string, v: string) => el._attrs.set(n, String(v));
  el.getAttribute = (n: string) => el._attrs.get(n) ?? null;
  el.appendChild = (child: any) => {
    el.children.push(child);
    return child;
  };
  el.append = (...nodes: any[]) => el.children.push(...nodes);
  el.replaceChildren = (...nodes: any[]) => {
    el.children = nodes;
    el._innerHTML = '';
  };
  const qsCache = new Map<string, any>();
  el.querySelector = (selector: string) => {
    const token = selector.replace(/^[\[.]*/, '').replace(/\]$/, '');
    if (token && !el._innerHTML.includes(token)) return null;
    if (!qsCache.has(selector)) qsCache.set(selector, makeElement('div'));
    return qsCache.get(selector);
  };
  el.querySelectorAll = () => [];
  el.closest = () => null;
  el.addEventListener = (type: string, fn: () => void) => {
    if (!el._listeners.has(type)) el._listeners.set(type, []);
    el._listeners.get(type)!.push(fn);
  };
  el.removeEventListener = () => {};
  el.dispatchEvent = (ev: any) => {
    (el._listeners.get(ev?.type) || []).forEach((fn: () => void) => fn());
    return true;
  };
  el.focus = () => {};
  el.click = () => el.dispatchEvent({ type: 'click' });
  return el;
}

function buildContext() {
  const elementsById = new Map<string, any>();
  const document = {
    getElementById: (id: string) => {
      if (!elementsById.has(id)) elementsById.set(id, makeElement('div'));
      return elementsById.get(id);
    },
    createElement: (tag: string) => makeElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    body: makeElement('body'),
    documentElement: makeElement('html'),
  };
  const bulkCalls: any[] = [];
  const fetchMock = async (url: string, init?: any) => {
    if (String(url).startsWith('/api/web/user/inventory')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            equippedBackgroundId: null,
            equippedBackground: null,
            items: [borderEntry],
          },
        }),
      };
    }
    if (String(url).includes('equip-borders-bulk')) {
      const payload = JSON.parse(init.body);
      bulkCalls.push(payload);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            mode: payload.mode,
            dryRun: Boolean(payload.dryRun),
            applied: payload.dryRun ? 1 : 1,
            assignments: [{ characterId: 'leg', itemId: 'border_x', characterName: 'Leg', itemName: 'Borda X' }],
            cleared: 0,
            skippedMythic: [],
            skippedNotFound: [],
            unassigned: [],
          },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
  };
  const context: any = {
    document,
    window: null,
    fetch: fetchMock,
    Api: {
      showToast: () => {},
      showConfirm: async () => true,
      showAlert: async () => true,
    },
    console: { log: () => {}, error: () => {}, warn: () => {}, info: () => {} },
    setTimeout: (fn: any) => setTimeout(fn, 0),
    clearTimeout: (id: any) => clearTimeout(id),
    setInterval: (fn: any) => setInterval(fn, 0),
    clearInterval: (id: any) => clearInterval(id),
    requestAnimationFrame: (cb: any) => cb(),
    URL,
    URLSearchParams,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    userSessionToken: 'tok-bulk',
    escapeHtml: (s: any) => String(s ?? ''),
    openModal: () => {},
    closeModal: () => {},
    loadUserHarem: () => {},
    bulkCalls,
    elementsById,
  };
  context.window = context;
  context.globalThis = context;
  return vm.createContext(context);
}

const borderEntry = {
  itemId: 'border_x',
  quantity: 2,
  equippedCount: 1,
  availableCount: 1,
  equippedCharacters: [{ id: 'leg', name: 'Leg', series: 'S', baseRarity: 'LEGENDARY' }],
  item: { id: 'border_x', name: 'Borda X', description: 'Teste', category: 'BORDER', price: 1000, config: {} },
};

describe('Bordas em massa — UI (shop.js em VM)', () => {
  it('card de borda tem "Aplicar em..." e o modal lista personagens por raridade/chaves', async () => {
    const ctx = buildContext() as any;
    ctx.haremEntryCache = new Map([
      ['common', { characterId: 'common', keys: 9, collectionId: null, equippedBorderId: null, character: { id: 'common', name: 'Comum', series: 'S', baseRarity: 'COMMON', imageUrl: '/x.jpg' } }],
      ['leg', { characterId: 'leg', keys: 1, collectionId: 'col1', equippedBorderId: 'border_x', character: { id: 'leg', name: 'Leg', series: 'S', baseRarity: 'LEGENDARY', imageUrl: '/x.jpg' } }],
      ['myth', { characterId: 'myth', keys: 1, collectionId: null, equippedBorderId: null, character: { id: 'myth', name: 'Mítico', series: 'S', baseRarity: 'RARE', isMythic: true, imageUrl: '/x.jpg' } }],
    ]);
    ctx.userSessionData = { collections: [{ id: 'col1', name: 'Favoritas' }] };
    vm.runInContext(SHOP_JS, ctx);

    await ctx.window.loadInventoryTab();
    const grid = ctx.elementsById.get('inventory-borders-grid');
    expect(grid.children).toHaveLength(1);
    expect(grid.children[0]._innerHTML).toContain('Aplicar em...');

    ctx.window.openApplyBorderModal(borderEntry);
    const scope = ctx.elementsById.get('apply-border-scope');
    expect(scope._innerHTML).toContain('Favoritas');
    const list = ctx.elementsById.get('apply-border-list');
    expect(list.children).toHaveLength(3);
    expect(list.children[0]._innerHTML).toContain('Leg');
    expect(list.children[1]._innerHTML).toContain('Mítico');
    expect(list.children[2]._innerHTML).toContain('Comum');
    const summary = ctx.elementsById.get('apply-border-summary').textContent;
    expect(summary).toContain('1 selecionado');

    // Confirmar faz dryRun e depois executa.
    await ctx.elementsById.get('btn-apply-border-confirm').onclick();
    expect(ctx.bulkCalls).toHaveLength(2);
    expect(ctx.bulkCalls[0].dryRun).toBe(true);
    expect(ctx.bulkCalls[0].mode).toBe('assign');
    expect(ctx.bulkCalls[1].dryRun).toBeFalsy();
  });
});
