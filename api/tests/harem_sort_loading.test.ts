import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');

// ---------------------------------------------------------------------------
// Harness DOM enriquecido o bastante para exercitar o render do harém em VM:
// precisa de replaceChildren/append (usados por renderHaremPagedGrid,
// renderHaremHighlightGrid, renderHaremCollectionAccordions) e de querySelector
// estável por (elemento, seletor) para que os mocks de body/sort select
// sobrevivam entre chamadas.
// ---------------------------------------------------------------------------
function createMockElement(tagName = 'div', id = '') {
  const listeners: Record<string, Array<(e: any) => void>> = {};
  const classes = new Set<string>();
  const children: any[] = [];
  const qsCache = new Map<string, any>();
  let html = '';
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    href: '',
    src: '',
    alt: '',
    disabled: false,
    checked: false,
    draggable: false,
    textContent: '',
    dataset: {} as Record<string, string>,
    style: { setProperty: () => {} },
    className: '',
    children,
    isConnected: true,
    // innerHTML fiel ao DOM: ao setar, os filhos atuais são descartados.
    get innerHTML() {
      return html;
    },
    set innerHTML(v: string) {
      html = String(v);
      children.length = 0;
    },
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c: string) => classes.has(c),
    },
    appendChild: (c: any) => {
      children.push(c);
      return c;
    },
    append: (...cs: any[]) => {
      cs.forEach((c) => children.push(c));
    },
    replaceChildren: (...cs: any[]) => {
      children.length = 0;
      cs.forEach((c) => children.push(c));
      html = '';
    },
    addEventListener: (ev: string, fn: (e: any) => void) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    dispatchEvent: (ev: any) => {
      const fns = listeners[ev.type] || [];
      fns.forEach((fn) => fn(ev));
      return true;
    },
    querySelector: (selector: string) => {
      if (!qsCache.has(selector)) qsCache.set(selector, createMockElement('div'));
      return qsCache.get(selector);
    },
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    getAttribute: () => null,
    focus: () => {},
    select: () => {},
    scrollIntoView: () => {},
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
  };
  return el;
}

const mockEscapeHtml = (s: any) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

function createDomEnv(urlString: string) {
  const elements = new Map<string, any>();
  const docListeners: Record<string, Array<(e: any) => void>> = {};

  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };

  const document: any = {
    title: '',
    cookie: '',
    hidden: false,
    body: createMockElement('body'),
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => createMockElement(tag),
    querySelector: (sel: string) => (sel.startsWith('#') ? getEl(sel.slice(1)) : null),
    querySelectorAll: () => [],
    addEventListener: (ev: string, fn: (e: any) => void) => {
      if (!docListeners[ev]) docListeners[ev] = [];
      docListeners[ev].push(fn);
    },
    triggerDOMContentLoaded: () => {
      (docListeners['DOMContentLoaded'] || []).forEach((fn) => fn({ type: 'DOMContentLoaded' }));
    },
  };

  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
  };

  const location: any = {
    href: urlString,
    origin: new URL(urlString).origin,
    pathname: new URL(urlString).pathname,
    search: new URL(urlString).search,
    hash: new URL(urlString).hash,
    replace: () => {},
  };
  const windowObj: any = {
    location,
    history: { replaceState: () => {} },
    addEventListener: () => {},
    scrollTo: () => {},
    open: vi.fn(),
    localStorage,
    URLSearchParams,
    URL,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    innerWidth: 1200,
  };

  return { elements, getEl, document, windowObj, localStorage };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

// Carrega user.js num contexto VM com Api controlável. priceCalls registra as
// chamadas a /harem/prices (cada uma com sua deferred para o teste resolver).
function loadUserJs(env: ReturnType<typeof createDomEnv>, priceCalls: Array<{ url: string; d: ReturnType<typeof deferred<any>> }>) {
  const apiGet = vi.fn(async (url: string) => {
    if (url.includes('/harem/prices')) {
      const d = deferred<any>();
      priceCalls.push({ url, d });
      return d.promise;
    }
    // Perfil slim e demais endpoints: vazio/suficientemente permissivo para o
    // init não explodir com os mocks.
    return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1, listings: [], prices: [] } };
  });

  const ctx = vm.createContext({
    window: env.windowObj,
    document: env.document,
    localStorage: env.localStorage,
    history: env.windowObj.history,
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URL,
    URLSearchParams,
    console: { ...console, error: () => {}, warn: () => {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb: () => void) => cb(),
    IntersectionObserver: undefined,
    Api: {
      get: apiGet,
      post: vi.fn(async () => ({ success: true })),
      put: vi.fn(async () => ({ success: true })),
      patch: vi.fn(async () => ({ success: true })),
      delete: vi.fn(async () => ({ success: true })),
      showToast: vi.fn(),
      showConfirm: vi.fn(async () => true),
      showAlert: vi.fn(async () => true),
      showLoading: vi.fn(),
      hideLoading: vi.fn(),
      getShareUrl: (p: string) => p,
      formatMarriedAt: () => '',
      escapeHtml: mockEscapeHtml,
      copyToClipboard: vi.fn(),
      uploadWithProgress: vi.fn(async () => ({ success: true })),
      compressImageFile: vi.fn(async (f: any) => f),
    },
  });

  vm.runInContext(fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8'), ctx);
  return { ctx, apiGet };
}

// Popula userSessionData com um harém de teste (2 personagens, 1 coleção).
function seedHarem(ctx: any, opts: { withCollection?: boolean } = {}) {
  const withCollection = opts.withCollection !== false;
  const collections = withCollection ? [{ id: 'colA', name: 'Pasta A', characterCount: 2 }] : [];
  const harem = [
    {
      id: 'entry-a',
      character: { id: 'charA', name: 'Alpha', series: 'Série A', baseRarity: 'LEGENDARY', imageUrl: '/media/a.jpg' },
      claimedAt: '2026-01-02T00:00:00Z',
      isFavorite: false,
      keys: 0,
      collectionId: withCollection ? 'colA' : null,
      collection: withCollection ? collections[0] : null,
    },
    {
      id: 'entry-b',
      character: { id: 'charB', name: 'Beta', series: 'Série B', baseRarity: 'RARE', imageUrl: '/media/b.jpg' },
      claimedAt: '2026-01-01T00:00:00Z',
      isFavorite: false,
      keys: 0,
      collectionId: withCollection ? 'colA' : null,
      collection: withCollection ? collections[0] : null,
    },
  ];
  vm.runInContext(
    `
    userSessionToken = 'tok_user';
    userPublicId = 'pub_test';
    userSessionData = {
      name: 'Tester',
      isAdmin: true,
      harem: ${JSON.stringify(harem)},
      wishlist: [],
      collections: ${JSON.stringify(collections)},
      totalHarem: ${harem.length},
    };
    haremFilterState.sort = '';
    haremFilterState.search = '';
    haremFilterState.rarity = '';
    haremFilterState.pages.clear();
    haremFilterState.open.clear();
    invalidateHaremPricesCache();
    `,
    ctx
  );
  return { harem, collections };
}

describe('🔄 Harém: loading ao trocar a ordem (feedback #50 / issue #177)', () => {
  it('select de ordem do harém geral esconde os cards e mostra spinner enquanto busca preços', async () => {
    const env = createDomEnv('https://waifuletes.test/user/pub_test');
    const priceCalls: Array<{ url: string; d: ReturnType<typeof deferred<any>> }> = [];
    const { ctx } = loadUserJs(env, priceCalls);

    env.document.triggerDOMContentLoaded();
    await flush();

    seedHarem(ctx, { withCollection: false });
    // Renderiza o harém uma vez para ter cards na tela antes de trocar a ordem.
    vm.runInContext(`renderPrivateHarem(userSessionData.harem)`, ctx);
    const grid = env.getEl('harem-grid');
    expect(grid.children.length).toBe(2);

    // Troca a ordem para preço (cache de preços vazio → fetch assíncrono).
    const sortSelect = env.getEl('harem-sort-select');
    sortSelect.value = 'price-desc';
    sortSelect.dispatchEvent({ type: 'change', target: sortSelect });
    // Drena o nextFrame() do handler: o fetch de preço fica pendente na deferred.
    await flush();

    // Imediatamente: spinner no grid, cards escondidos, fetch de preços em voo.
    expect(grid.innerHTML).toContain('Reordenando harém');
    expect(grid.children.length).toBe(0);
    expect(env.getEl('private-favorites-section').classList.contains('hidden')).toBe(true);
    expect(env.getEl('private-collections-container').classList.contains('hidden')).toBe(true);
    expect(env.getEl('private-harem-general-title').classList.contains('hidden')).toBe(true);
    expect(env.getEl('harem-pagination').classList.contains('hidden')).toBe(true);
    expect(priceCalls.length).toBe(1);

    // Resolve os preços: charB vale mais → price-desc coloca charB primeiro.
    priceCalls[0].d.resolve({
      success: true,
      data: {
        prices: [
          { characterId: 'charA', marketPrice: 100, divorcePrice: 50 },
          { characterId: 'charB', marketPrice: 500, divorcePrice: 250 },
        ],
      },
    });
    await flush();
    await flush();

    // Cards repostos, spinner sumido, ordenação por preço aplicada.
    expect(grid.innerHTML).not.toContain('Reordenando harém');
    expect(grid.children.length).toBe(2);
    expect(grid.children[0].id).toBe('harem-card-charB');
    expect(grid.children[1].id).toBe('harem-card-charA');
    // Container de coleções voltou a ficar visível após o render.
    expect(env.getEl('private-collections-container').classList.contains('hidden')).toBe(false);
  });

  it('ordem que não exige preço (data) mostra loading e conclui sem chamar /harem/prices', async () => {
    const env = createDomEnv('https://waifuletes.test/user/pub_test');
    const priceCalls: Array<{ url: string; d: ReturnType<typeof deferred<any>> }> = [];
    const { ctx } = loadUserJs(env, priceCalls);

    env.document.triggerDOMContentLoaded();
    await flush();
    seedHarem(ctx, { withCollection: false });
    vm.runInContext(`renderPrivateHarem(userSessionData.harem)`, ctx);

    const grid = env.getEl('harem-grid');
    const sortSelect = env.getEl('harem-sort-select');
    sortSelect.value = 'date-desc';
    sortSelect.dispatchEvent({ type: 'change', target: sortSelect });

    // Loading aparece e nenhum fetch de preço é disparado.
    expect(grid.innerHTML).toContain('Reordenando harém');
    expect(priceCalls.length).toBe(0);

    await flush();
    await flush();

    // Render síncrono concluiu: cards de volta, mais recentes primeiro.
    expect(grid.innerHTML).not.toContain('Reordenando harém');
    expect(grid.children.length).toBe(2);
    expect(grid.children[0].id).toBe('harem-card-charA'); // claimedAt 2026-01-02
    expect(priceCalls.length).toBe(0);
  });

  it('ordem local da coleção mostra spinner na pasta e reordena ao resolver preços', async () => {
    const env = createDomEnv('https://waifuletes.test/user/pub_test');
    const priceCalls: Array<{ url: string; d: ReturnType<typeof deferred<any>> }> = [];
    const { ctx } = loadUserJs(env, priceCalls);

    env.document.triggerDOMContentLoaded();
    await flush();
    seedHarem(ctx, { withCollection: true });

    // Abre a sanfona da coleção antes de renderizar para o body ser construído.
    vm.runInContext(`haremFilterState.open.add('colA')`, ctx);
    vm.runInContext(`renderPrivateHarem(userSessionData.harem)`, ctx);

    // Localiza o accordion da coleção e o select de ordem local dentro do body.
    const colContainer = env.getEl('private-collections-container');
    const details = colContainer.children.find((c: any) => c.id === 'collection-block-colA');
    expect(details).toBeDefined();
    const body = details.querySelector('.harem-collection-body');
    const bar = body.children.find((c: any) => c.className === 'collection-local-filter');
    expect(bar).toBeDefined();
    const colSort = bar.querySelector('[data-role="collection-sort"]');
    expect(colSort).toBeDefined();

    // Grid da pasta tem os 2 cards antes de trocar a ordem local.
    const colGrid = body.children.find((c: any) => c.className === 'waifu-grid');
    expect(colGrid).toBeDefined();
    expect(colGrid.children.length).toBe(2);

    colSort.value = 'price-asc';
    colSort.dispatchEvent({ type: 'change', target: colSort });
    await flush(); // drena o nextFrame() do onSort; fetch de preço fica pendente

    // Spinner na pasta + pager oculto enquanto busca preços.
    expect(colGrid.innerHTML).toContain('Reordenando pasta');
    expect(priceCalls.length).toBe(1);

    priceCalls[0].d.resolve({
      success: true,
      data: {
        prices: [
          { characterId: 'charA', marketPrice: 100, divorcePrice: 50 },
          { characterId: 'charB', marketPrice: 500, divorcePrice: 250 },
        ],
      },
    });
    await flush();
    await flush();

    // price-asc → charA (100) primeiro, charB (500) depois.
    expect(colGrid.innerHTML).not.toContain('Reordenando pasta');
    expect(colGrid.children.length).toBe(2);
    expect(colGrid.children[0].id).toBe('harem-card-charA');
    expect(colGrid.children[1].id).toBe('harem-card-charB');
  });
});

describe('🧾 Cachebuster do user.js', () => {
  it('user.html referencia user.js com versão nova (harem-ordem-loading) e única', () => {
    const userHtml = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(userHtml).toMatch(/\/js\/user\.js\?v=20261214-harem-ordem-loading"/);
    // Nenhuma outra versão de user.js sobrou em nenhum HTML.
    const htmlFiles = fs.readdirSync(publicDir).filter((f) => f.endsWith('.html'));
    const versions = new Set<string>();
    for (const file of htmlFiles) {
      const html = fs.readFileSync(path.join(publicDir, file), 'utf-8');
      for (const m of html.matchAll(/\/js\/user\.js\?v=([^"'&#]+)/g)) versions.add(m[1]);
    }
    expect([...versions]).toEqual(['20261214-harem-ordem-loading']);
  });
});