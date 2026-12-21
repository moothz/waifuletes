import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set<string>();
  const listeners: Record<string, Array<(e: any) => void>> = {};
  const attrs: Record<string, string> = {};
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    href: '#',
    title: '',
    dataset: {},
    style: { setProperty: () => {} },
    children: [],
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) { classes.has(c) ? classes.delete(c) : classes.add(c); }
        else if (force) classes.add(c); else classes.delete(c);
      },
      contains: (c: string) => classes.has(c),
    },
    appendChild: (child: any) => { el.children.push(child); return child; },
    replaceChildren: () => {},
    addEventListener: (ev: string, fn: (e: any) => void) => {
      (listeners[ev] ||= []).push(fn);
    },
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
    getAttribute: (k: string) => attrs[k] ?? null,
    removeAttribute: (k: string) => { delete attrs[k]; },
    querySelector: () => null,
    querySelectorAll: () => [],
    focus: () => {},
    click: () => {},
  };
  return el;
}

const SHOP_JSON = {
  success: true,
  data: {
    userKakera: 600000,
    items: [
      { id: 'dice_pack', name: 'Jogo de Dados', category: 'CONSUMABLE', description: '+9 rolls imediatos', price: 100000, ownedQuantity: 2, maxOwned: 50, weeklyPurchased: 3, weeklyLimit: 10, remainingThisWeek: 7, cooldownRemainingSeconds: 0, imageUrl: '/assets/shop/dice_pack.png' },
      { id: 'sands_of_time', name: 'Areias do Tempo', category: 'CONSUMABLE', description: 'Reseta cooldowns de casamento', price: 500000, ownedQuantity: 0, maxOwned: 10, weeklyPurchased: 0, weeklyLimit: 2, remainingThisWeek: 2, cooldownRemainingSeconds: 0, imageUrl: '/assets/shop/sands_of_time.png' },
      { id: 'bg_test', name: 'Fundo Teste', category: 'BACKGROUND', price: 1000, ownedQuantity: 0 },
    ],
  },
};

function loadWaifinder(fetchImpl: any) {
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const store = new Map<string, string>();
  const context: any = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    URLSearchParams,
    fetch: fetchImpl,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    },
    Api: {
      escapeHtml: (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    },
    document: {
      body: createMockElement('body'),
      getElementById: getEl,
      createElement: (tag: string) => createMockElement(tag),
      createTextNode: (t: string) => ({ textContent: t }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
  };
  context.window = context;
  context.location = { search: '?token=tok-teste', href: '' };
  context.addEventListener = () => {};
  context.innerWidth = 400;
  vm.createContext(context);
  const src = fs.readFileSync(path.join(publicDir, 'js/waifinder.js'), 'utf8');
  vm.runInContext(`${src}\n;globalThis.__Waifinder = Waifinder;`, context);
  const W: any = context.__Waifinder;
  W.mode = 'ROLLING';
  W.token = 'tok-teste';
  W.userData = { publicId: 'pub-123' };
  W.isRolling = false;
  W.isMarrying = false;
  W.isHistoryOpen = false;
  W.isItemsOpen = false;
  W.activeRoll = null;
  return { W, getEl };
}

describe('Waifinder — painel de Itens (feedback #85)', () => {
  it('Harém é sempre o link de navegação; Itens é botão separado só em Rollando', () => {
    const { W, getEl } = loadWaifinder(async () => ({ ok: true, json: async () => SHOP_JSON }));
    W.updateHaremLinkButton();
    const link = getEl('waifinder-harem-link');
    const itens = getEl('btn-waifinder-itens');
    expect(link.innerHTML).toContain('💍 Harém');
    expect(link.href).toBe('/user/pub-123?token=tok-teste');
    expect(link.classList.contains('hidden')).toBe(false);
    expect(itens.classList.contains('hidden')).toBe(false);

    W.mode = 'LOOKING';
    W.updateHaremLinkButton();
    expect(link.innerHTML).toContain('💍 Harém');
    expect(link.href).toBe('/user/pub-123?token=tok-teste');
    expect(itens.classList.contains('hidden')).toBe(true);

    // Sem autenticação, Itens fica oculto mesmo em Rollando.
    W.mode = 'ROLLING';
    W.token = '';
    W.updateHaremLinkButton();
    expect(itens.classList.contains('hidden')).toBe(true);
  });

  it('toggleItemsPanel avisa em vez de falhar em silêncio durante roll/casamento', () => {
    const { W } = loadWaifinder(async () => ({ ok: true, json: async () => SHOP_JSON }));
    const toasts: string[] = [];
    W.showToast = (msg: string) => toasts.push(msg);
    W.isRolling = true;
    W.toggleItemsPanel();
    expect(W.isItemsOpen).toBe(false);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('roll/casamento');
  });

  it('HTML tem controles independentes: <a> de Harém e <button> de Itens sem href', () => {
    const html = fs.readFileSync(path.join(publicDir, 'waifinder.html'), 'utf8');
    expect(html).toMatch(/<a id="waifinder-harem-link"[^>]*href="#"/);
    expect(html).toMatch(/<button id="btn-waifinder-itens"[^>]*>/);
    expect(html).not.toMatch(/<button id="btn-waifinder-itens"[^>]*href=/);
    expect(html).toContain('?v=20261221-itens-harem-separados');
  });

  it('renderItemsPanel mostra Usar quando tem posse e Comprar quando não tem', async () => {
    const { W, getEl } = loadWaifinder(async () => ({ ok: true, json: async () => SHOP_JSON }));
    W.isItemsOpen = true;
    await W.renderItemsPanel();
    const deck = getEl('waifinder-deck');
    expect(deck.innerHTML).toContain('waifinder-items-panel');
    expect(deck.innerHTML).toContain('Jogo de Dados');
    expect(deck.innerHTML).toContain('Areias do Tempo');
    expect(deck.innerHTML).toContain('data-use-id="dice_pack"');
    expect(deck.innerHTML).toContain('data-buy-id="sands_of_time"');
    expect(deck.innerHTML).not.toContain('Fundo Teste');
  });

  it('usar e comprar chamam os endpoints web corretos e re-renderizam', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fetchImpl = async (url: string, opts: any = {}) => {
      if (opts.method === 'POST') {
        calls.push({ url, body: JSON.parse(opts.body) });
        return { ok: true, json: async () => ({ success: true, data: { message: 'ok!' } }) };
      }
      return { ok: true, json: async () => SHOP_JSON };
    };
    const { W, getEl } = loadWaifinder(fetchImpl);
    W.isItemsOpen = true;
    // fetchNextBatch após usar: deck vazio sem erro
    W.cards = []; W.currentIndex = 0; W.seenIds = []; W.genderFilter = 'ALL'; W.publicId = 'pub-123';
    await W.useConsumableItem('dice_pack');
    await W.buyConsumableItem('sands_of_time');
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('/api/web/user/inventory/use');
    expect(calls[0].body).toEqual({ token: 'tok-teste', itemId: 'dice_pack' });
    expect(calls[1].url).toBe('/api/web/shop/buy');
    expect(calls[1].body).toEqual({ token: 'tok-teste', itemId: 'sands_of_time', quantity: 1 });
    expect(getEl('waifinder-deck').innerHTML).toContain('waifinder-items-panel');
  });

  it('botão Histórico vira Fechar com itens abertos e toggle fecha o painel', () => {
    const { W, getEl } = loadWaifinder(async () => ({ ok: true, json: async () => SHOP_JSON }));
    W.isItemsOpen = true;
    W.updateHistoryButton();
    const btn = getEl('btn-action-wishlist');
    expect(btn.innerHTML).toContain('Fechar');
    expect(btn.title).toBe('Fechar os itens');
    W.renderRollingReadyState = () => {};
    W.updateModeUI = () => {};
    W.toggleRollHistory();
    expect(W.isItemsOpen).toBe(false);
  });
});
