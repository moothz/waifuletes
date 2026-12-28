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
      if (want) el._classes.add(c); else el._classes.delete(c);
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
    set: (v: string) => { el._innerHTML = String(v); el.children = []; },
  });
  el.setAttribute = (n: string, v: string) => el._attrs.set(n, String(v));
  el.getAttribute = (n: string) => el._attrs.get(n) ?? null;
  el.appendChild = (child: any) => { el.children.push(child); return child; };
  el.append = (...nodes: any[]) => el.children.push(...nodes);
  el.replaceChildren = (...nodes: any[]) => { el.children = nodes; el._innerHTML = ''; };
  const qsCache = new Map<string, any>();
  el.querySelector = (selector: string) => {
    const token = selector.replace(/^[[\.]*/, '').replace(/\]$/, '');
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
  el.dispatchEvent = (ev: any) => { (el._listeners.get(ev?.type) || []).forEach((fn) => fn()); return true; };
  el.focus = () => {};
  el.click = () => el.dispatchEvent({ type: 'click' });
  return el;
}

const borderItem = {
  id: 'border_gold', name: 'Ouro Solar', description: 'Borda dourada', category: 'BORDER',
  price: 1000, ownedQuantity: 0, equippedCount: 0, isDonation: false,
  config: { borderStyle: 'solid', colorMode: 'solid', glowMode: 'none', borderColor: '#eab308', palette: 'gold' },
};

const invBorderEntry = {
  itemId: 'border_gold', quantity: 1, equippedCount: 0, availableCount: 1, equippedCharacters: [],
  item: borderItem,
};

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
  const fetchMock = async (url: string) => {
    if (String(url).startsWith('/api/web/shop')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { items: [borderItem], userKakera: 5000, nextWeeklyResetAt: null } }) };
    }
    if (String(url).startsWith('/api/web/user/inventory')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { equippedBackgroundId: null, equippedBackground: null, items: [invBorderEntry] } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
  };
  const context: any = {
    document,
    window: null,
    fetch: fetchMock,
    Api: { showToast: () => {}, showConfirm: async () => true, showAlert: async () => true },
    console: { log: () => {}, error: () => {}, warn: () => {}, info: () => {} },
    setTimeout: (fn: any) => setTimeout(fn, 0),
    clearTimeout: (id: any) => clearTimeout(id),
    setInterval: (fn: any) => setInterval(fn, 0),
    clearInterval: (id: any) => clearInterval(id),
    requestAnimationFrame: (cb: any) => cb(),
    URL, URLSearchParams,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    userSessionToken: 'tok-preview',
    escapeHtml: (s: any) => String(s ?? ''),
    openModal: () => {},
    closeModal: () => {},
    loadUserHarem: () => {},
    elementsById,
  };
  context.window = context;
  context.globalThis = context;
  return vm.createContext(context);
}

function haremWith(...chars: any[]) {
  return new Map(chars.map((c) => [c.id, { characterId: c.id, keys: 1, collectionId: null, equippedBorderId: null, character: c }]));
}

describe('Prévia de bordas com personagem — UI (shop.js em VM)', () => {
  it('Lojinha: seletor lista só não-míticos (deduplicado) e o card usa a foto do primeiro', async () => {
    const ctx = buildContext() as any;
    ctx.haremEntryCache = haremWith(
      { id: 'leg', name: 'Leg', series: 'S', baseRarity: 'LEGENDARY', imageUrl: '/leg.jpg' },
      { id: 'myth', name: 'Mítico', series: 'S', baseRarity: 'RARE', isMythic: true, imageUrl: '/myth.jpg' },
      { id: 'leg', name: 'Leg', series: 'S', baseRarity: 'LEGENDARY', imageUrl: '/leg.jpg' },
    );
    vm.runInContext(SHOP_JS, ctx);
    await ctx.window.loadShopTab();

    const sel = ctx.elementsById.get('shop-border-preview-model');
    expect(sel._innerHTML).toContain('value="leg"');
    expect(sel._innerHTML).not.toContain('Mítico');
    expect(sel.value).toBe('leg');

    const grid = ctx.elementsById.get('shop-borders-grid');
    expect(grid.children).toHaveLength(1);
    expect(grid.children[0]._innerHTML).toContain('src="/leg.jpg"');
    expect(grid.children[0]._innerHTML).toContain('shop-border-preview-img');
    expect(grid.children[0]._innerHTML).not.toContain('Preview da Borda');
    expect(grid.children[0]._classes.has('equipped-border-card')).toBe(true);
  });

  it('Lojinha: trocar o modelo no seletor reflete no grid', async () => {
    const ctx = buildContext() as any;
    ctx.haremEntryCache = haremWith(
      { id: 'leg', name: 'Leg', series: 'S', baseRarity: 'LEGENDARY', imageUrl: '/leg.jpg' },
      { id: 'rare', name: 'Raro', series: 'S', baseRarity: 'RARE', imageUrl: '/rare.jpg' },
    );
    vm.runInContext(SHOP_JS, ctx);
    await ctx.window.loadShopTab();
    const sel = ctx.elementsById.get('shop-border-preview-model');
    sel.value = 'rare';
    sel.dispatchEvent({ type: 'change' });
    const grid = ctx.elementsById.get('shop-borders-grid');
    expect(grid.children[0]._innerHTML).toContain('src="/rare.jpg"');
    expect(grid.children[0]._innerHTML).not.toContain('src="/leg.jpg"');
  });

  it('Lojinha: sem harém elegível usa foto genérica', async () => {
    const ctx = buildContext() as any;
    vm.runInContext(SHOP_JS, ctx);
    await ctx.window.loadShopTab();
    const sel = ctx.elementsById.get('shop-border-preview-model');
    expect(sel._innerHTML).toContain('Prévia genérica');
    const grid = ctx.elementsById.get('shop-borders-grid');
    expect(grid.children[0]._innerHTML).toContain('src="/media/characters/default.jpg"');
    expect(grid.children[0]._innerHTML).toContain('Prévia genérica');
  });

  it('Modal Escolher Borda: usa a foto do próprio personagem alvo', async () => {
    const ctx = buildContext() as any;
    const entry = { characterId: 'alvo', keys: 2, collectionId: null, equippedBorderId: null,
      character: { id: 'alvo', name: 'Alvo', series: 'S', baseRarity: 'EPIC', imageUrl: '/alvo.jpg' } };
    ctx.haremEntryCache = new Map([['alvo', entry]]);
    vm.runInContext(SHOP_JS, ctx);
    await ctx.window.openChooseBorderModal('alvo');
    const grid = ctx.elementsById.get('choose-border-grid');
    expect(grid.children).toHaveLength(1);
    expect(grid.children[0]._innerHTML).toContain('src="/alvo.jpg"');
    expect(grid.children[0]._innerHTML).toContain('shop-border-preview-img');
    expect(grid.children[0]._classes.has('equipped-border-card')).toBe(true);
  });

  it('Lojinha: seletor é populado mesmo quando filtro retorna 0 bordas e está dentro da aba #shop-cat-borders', async () => {
    const ctx = buildContext() as any;
    ctx.haremEntryCache = haremWith(
      { id: 'leg', name: 'Leg', series: 'S', baseRarity: 'LEGENDARY', imageUrl: '/leg.jpg' },
    );
    vm.runInContext(SHOP_JS, ctx);
    await ctx.window.loadShopTab();

    // Aplica filtro que não casa com borderItem (glowMode: 'none' vs 'pulse')
    const glowSel = ctx.elementsById.get('shop-border-filter-glow');
    glowSel.value = 'pulse';
    glowSel.dispatchEvent({ type: 'change' });

    const sel = ctx.elementsById.get('shop-border-preview-model');
    expect(sel._innerHTML).toContain('value="leg"');

    // Integração com os 3 submenus (#303): seletor de prévia vive dentro do painel de bordas
    const html = fs.readFileSync(path.resolve(__dirname, '../public/user.html'), 'utf-8');
    const bordersPos = html.indexOf('id="shop-cat-borders"');
    const selectPos = html.indexOf('id="shop-border-preview-model"');
    const gridPos = html.indexOf('id="shop-borders-grid"');
    expect(bordersPos).toBeGreaterThan(-1);
    expect(selectPos).toBeGreaterThan(bordersPos);
    expect(selectPos).toBeLessThan(gridPos);
  });
});
