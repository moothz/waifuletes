import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Feedback #170: botão "Editar Anúncio" no card de Meus Anúncios abre um
// prompt com o interest atual e salva via PATCH, recarregando a lista.
const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set<string>();
  const children: any[] = [];
  const actionEls = new Map<string, any>();
  const listeners: Record<string, Function[]> = {};
  let html = '';
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    disabled: false,
    textContent: '',
    dataset: {},
    style: { setProperty: () => {}, display: '' },
    className: '',
    title: '',
    children,
    offsetParent: null,
    __removed: false,
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      contains: (c: string) => classes.has(c),
    },
    get innerHTML() { return html; },
    set innerHTML(v: string) {
      html = String(v);
      children.length = 0;
      actionEls.clear();
      const re = /<(\w+)\b([^>]*)>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null) {
        const am = m[2].match(/data-action="([^"]+)"/);
        if (!am) continue;
        if (actionEls.has(am[1])) continue;
        const child = createMockElement(m[1]);
        child.dataset.action = am[1];
        actionEls.set(am[1], child);
        children.push(child);
      }
    },
    appendChild: (c: any) => { children.push(c); return c; },
    append: (...cs: any[]) => { children.push(...cs); },
    replaceChildren: (...cs: any[]) => { children.length = 0; children.push(...cs); },
    addEventListener: (type: string, fn: Function) => { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent: (ev: any) => { (listeners[ev.type] || []).forEach((fn) => fn(ev)); },
    click: () => { (listeners['click'] || []).forEach((fn) => fn({ type: 'click', target: el, stopPropagation: () => {} })); },
    remove: () => { el.__removed = true; },
    querySelector: (sel: string) => {
      const m = sel.match(/^\[data-action="([^"]+)"\]$/);
      if (m) { const c = actionEls.get(m[1]); return c && !c.__removed ? c : null; }
      return null;
    },
    querySelectorAll: (sel: string) => (sel === '[data-action]' ? Array.from(actionEls.values()).filter((c) => !c.__removed) : []),
    setAttribute: () => {}, removeAttribute: () => {}, focus: () => {}, select: () => {}, isConnected: true,
  };
  return el;
}

function loadUserJs() {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const document: any = {
    body: createMockElement('body'),
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => createMockElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
  };
  const calls = { patch: [] as any[], get: [] as string[], prompt: [] as any[], toast: [] as any[] };
  let promptAnswer: any = null;
  const ctx = vm.createContext({
    window: { location: { origin: 'https://waifuletes.test', pathname: '/user/pub_test', search: '', hash: '' }, localStorage, history: { replaceState: () => {} }, addEventListener: () => {}, requestAnimationFrame: (cb: () => void) => cb(), getComputedStyle: () => ({ getPropertyValue: () => '' }), innerWidth: 1280 },
    document,
    localStorage,
    history: { replaceState: () => {} },
    navigator: { userAgent: 'vitest' },
    URL, URLSearchParams, console: { log: () => {}, warn: () => {}, error: () => {} },
    requestAnimationFrame: (cb: () => void) => cb(),
    setTimeout, clearTimeout, setInterval, clearInterval,
    Api: {
      get: async (url: string) => { calls.get.push(url); return { success: true, data: [] }; },
      post: async () => ({ success: true }),
      patch: async (url: string, data: any) => { calls.patch.push({ url, data }); return { success: true, data: {} }; },
      delete: async () => ({ success: true }),
      showPrompt: async (opts: any) => { calls.prompt.push(opts); return promptAnswer; },
      showToast: (msg: string, icon: string) => { calls.toast.push({ msg, icon }); },
      escapeHtml: (s: string) => String(s),
    },
  });
  vm.runInContext(userJs, ctx);
  vm.runInContext(`userSessionToken = 'tok_test'; userPublicId = 'pub_test'; loadWishlistMarket = () => {}; loadGlobalMarket = () => {}; updateMarketPendingBadge = () => {};`, ctx);
  return { ctx, calls, setPrompt: (v: any) => { promptAnswer = v; } };
}

const LISTING = {
  id: 'lst_1',
  characterId: 'char_1',
  character: { id: 'char_1', name: 'Rem', series: 'Re:Zero', baseRarity: 'LEGENDARY', imageUrl: '/media/characters/rem.jpg' },
  interest: 'Zinthos',
  keys: 1,
  offers: [],
  createdAt: new Date().toISOString(),
};

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('✏️ Editar Anúncio no card de Meus Anúncios (feedback #170)', () => {
  it('card exibe botão Editar Anúncio ao lado de Ver Ofertas e Cancelar', () => {
    const { ctx } = loadUserJs();
    const card = vm.runInContext(`createMyListingCard(${JSON.stringify(LISTING)})`, ctx);
    expect(card.innerHTML).toContain('Editar Anúncio');
    expect(card.innerHTML).toContain('data-action="edit-listing"');
    expect(card.innerHTML).toContain('data-action="cancel-listing"');
  });

  it('clique abre prompt com o interest atual e salva via PATCH, recarregando a lista', async () => {
    const { ctx, calls, setPrompt } = loadUserJs();
    setPrompt('500 Zinthos ou RARE');
    const card = vm.runInContext(`createMyListingCard(${JSON.stringify(LISTING)})`, ctx);

    card.querySelector('[data-action="edit-listing"]').click();
    await flush(); await flush(); await flush();

    expect(calls.prompt).toHaveLength(1);
    expect(calls.prompt[0].defaultValue).toBe('Zinthos');
    expect(calls.patch).toHaveLength(1);
    expect(calls.patch[0].url).toBe('/api/web/user/pub_test/market/listings/lst_1');
    expect(calls.patch[0].data).toEqual({ token: 'tok_test', interest: '500 Zinthos ou RARE' });
    expect(calls.get.some((u) => u.includes('/market/my-listings'))).toBe(true);
    expect(calls.toast.some((t) => t.msg === 'Anúncio atualizado com sucesso!')).toBe(true);
  });

  it('cancelar o prompt não chama PATCH', async () => {
    const { ctx, calls, setPrompt } = loadUserJs();
    setPrompt(null);
    const card = vm.runInContext(`createMyListingCard(${JSON.stringify(LISTING)})`, ctx);

    card.querySelector('[data-action="edit-listing"]').click();
    await flush(); await flush();

    expect(calls.patch).toHaveLength(0);
  });

  it('foto e nome abrem o preview do personagem (feedback #204)', () => {
    const { ctx } = loadUserJs();
    const card = vm.runInContext(`createMyListingCard(${JSON.stringify(LISTING)})`, ctx);
    expect(card.innerHTML).toContain(
      `<div class="card-img-wrapper" style="cursor: pointer;" onclick="openWaifuPreview('char_1')" title="Clique para ver detalhes">`,
    );
    expect(card.innerHTML).toContain(
      `<div class="card-name" style="cursor: pointer;" onclick="openWaifuPreview('char_1')">Rem</div>`,
    );
  });

  it('texto vazio no prompt não chama PATCH', async () => {
    const { ctx, calls, setPrompt } = loadUserJs();
    setPrompt('   ');
    const card = vm.runInContext(`createMyListingCard(${JSON.stringify(LISTING)})`, ctx);

    card.querySelector('[data-action="edit-listing"]').click();
    await flush(); await flush();

    expect(calls.patch).toHaveLength(0);
  });
});
