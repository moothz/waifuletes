import { describe, it, expect, beforeAll } from 'vitest';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';

/**
 * #179 — UI da Lojinha para itens de doação (shop.js em VM):
 * - Itens donationOnly aparecem com selo "🎁 Doação", pill de nível e botão
 *   DESABILITADO "🎁 Recompensa Doação" (sem data-buy-id).
 * - Itens normais mantêm o botão de compra comum.
 * - applyCardShopBorder aplica classes/variáveis de borda de doação (lados
 *   por lado, enfeite, espessura por nível) e limpa tudo ao re-equipar borda normal.
 */

const SHOP_JS = fs.readFileSync(
  path.resolve(__dirname, '../public/js/shop.js'),
  'utf-8'
);

function makeElement(tag = 'div') {
  const el: any = {
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {} as Record<string, string>,
    children: [] as any[],
    _innerHTML: '',
    _listeners: new Map<string, Array<() => void>>(),
    _style: new Map<string, string>(),
    _classes: new Set<string>(),
    _attrs: new Map<string, string>(),
    isConnected: true,
    disabled: false,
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
    get length() {
      return el._classes.size;
    },
  };

  el.style = {
    setProperty: (name: string, value: string) => el._style.set(name, String(value)),
    removeProperty: (name: string) => el._style.delete(name),
    getPropertyValue: (name: string) => el._style.get(name) || '',
  };

  Object.defineProperty(el, 'innerHTML', {
    get: () => el._innerHTML,
    set: (v: string) => {
      el._innerHTML = String(v);
      el.children = [];
    },
  });

  el.setAttribute = (name: string, value: string) => el._attrs.set(name, String(value));
  el.getAttribute = (name: string) => el._attrs.get(name) ?? null;

  el.appendChild = (child: any) => {
    el.children.push(child);
    return child;
  };
  el.append = (...nodes: any[]) => {
    el.children.push(...nodes);
  };
  el.replaceChildren = (...nodes: any[]) => {
    el.children = nodes;
    el._innerHTML = '';
  };

  const qsCache = new Map<string, any>();
  el.querySelector = (selector: string) => {
    // Realismo DOM: só devolve nó se o seletor "aparece" no innerHTML atual
    const token = selector.replace(/^[\[\].]/, '').replace(/\]$/, '');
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
  el.removeEventListener = (type: string, fn: () => void) => {
    const list = el._listeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  };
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

  const apiCalls: Array<{ method: string; url: string; body?: any }> = [];
  const Api = {
    get: async (url: string) => ({ success: true, data: {} }),
    post: async (url: string, body?: any) => {
      apiCalls.push({ method: 'post', url, body });
      return { success: true, data: {} };
    },
    put: async () => ({ success: true }),
    patch: async () => ({ success: true }),
    delete: async () => ({ success: true }),
    showToast: () => {},
    showConfirm: async () => true,
    showAlert: async () => true,
    showLoading: () => {},
    hideLoading: () => {},
    getShareUrl: (u: string) => u,
    formatMarriedAt: (v: any) => String(v ?? ''),
    escapeHtml: (s: any) => String(s ?? ''),
    copyToClipboard: async () => true,
    uploadWithProgress: async () => ({}),
    compressImageFile: async (f: any) => f,
  };

  let fetchPayload: any = null;
  const fetchMock = async (url: string) => {
    if (String(url).startsWith('/api/web/shop') && fetchPayload) {
      return { ok: true, status: 200, json: async () => fetchPayload };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
  };

  const context: any = {
    document,
    window: null,
    fetch: fetchMock,
    Api,
    console: { log: () => {}, error: () => {}, warn: () => {}, info: () => {} },
    setTimeout: (fn: any) => setTimeout(fn, 0),
    clearTimeout: (id: any) => clearTimeout(id),
    setInterval: (fn: any) => setInterval(fn, 0),
    clearInterval: (id: any) => clearInterval(id),
    requestAnimationFrame: (cb: any) => cb(),
    IntersectionObserver: undefined,
    URL,
    URLSearchParams,
    localStorage: (() => {
      const store = new Map<string, string>();
      return {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, String(v)),
        removeItem: (k: string) => store.delete(k),
      };
    })(),
    userSessionToken: 'tok-doacao-teste',
    escapeHtml: (s: any) => String(s ?? ''),
    apiCalls,
    setFetchPayload: (p: any) => {
      fetchPayload = p;
    },
    elementsById,
  };
  context.window = context;
  context.globalThis = context;
  return vm.createContext(context);
}

function shopPayload(overrides: Record<string, any> = {}) {
  const donationBg = {
    id: 'bg_don_goldrush',
    name: 'Febre do Ouro',
    description: 'Ondas fluidas de ouro derretido. Nv. 3.',
    category: 'BACKGROUND',
    price: 5_000_000,
    ownedQuantity: 0,
    equippedCount: 0,
    isEquippedBackground: false,
    config: {
      bgType: 'textured',
      cssClass: 'harem-bg-don-goldrush',
      previewLight: '#fef9c3',
      previewDark: '#2a1c05',
      accentColor: '#eab308',
      donationOnly: true,
      tier: 3,
    },
  };
  const normalBg = {
    id: 'bg_solid_sakura',
    name: 'Fundo Sakura',
    description: 'Cor sólida rosa.',
    category: 'BACKGROUND',
    price: 100_000,
    ownedQuantity: 0,
    equippedCount: 0,
    isEquippedBackground: false,
    config: { bgType: 'solid', cssClass: 'harem-bg-solid-sakura', donationOnly: false },
  };
  const donationBorder = {
    id: 'border_don_gemframe',
    name: 'Moldura Gemada',
    description: 'Moldura de joalheria. Nv. 2.',
    category: 'BORDER',
    price: 500_000,
    ownedQuantity: 0,
    equippedCount: 0,
    config: {
      palette: 'don_jewel',
      paletteLabel: 'Cofre de Joias',
      borderStyle: 'solid',
      colorMode: 'solid',
      borderColor: '#e11d48',
      borderColor2: '#10b981',
      glowMode: 'static',
      glowColor: '#fb7185',
      donationOnly: true,
      tier: 2,
      perSide: true,
      sides: { top: 'solid', right: 'dotted', bottom: 'solid', left: 'dotted' },
      sideColors: { top: '#e11d48', right: '#10b981', bottom: '#e11d48', left: '#10b981' },
      ornament: 'gems',
    },
  };
  const normalBorder = {
    id: 'border_gold_solid',
    name: 'Borda Ouro Sólida',
    description: 'Borda comprada padrão.',
    category: 'BORDER',
    price: 15_000,
    ownedQuantity: 0,
    equippedCount: 0,
    config: {
      palette: 'gold',
      paletteLabel: 'Ouro Solar',
      borderStyle: 'solid',
      colorMode: 'solid',
      borderColor: '#eab308',
      borderColor2: '#f97316',
      glowMode: 'none',
      glowColor: '#facc15',
    },
  };
  const consumable = {
    id: 'dice_pack',
    name: 'Jogo de Dados',
    description: '+9 rolagens.',
    category: 'CONSUMABLE',
    price: 100_000,
    ownedQuantity: 0,
    equippedCount: 0,
    config: { effect: 'ADD_ROLLS', rollsAmount: 9 },
  };

  return {
    success: true,
    data: {
      items: [donationBg, normalBg, donationBorder, normalBorder, consumable, ...Object.values(overrides)],
      nextWeeklyResetAt: null,
      userKakera: 9_999_999,
      equippedBackgroundId: null,
    },
  };
}

describe('🎁 UI da Lojinha — itens de doação (shop.js em VM) (#179)', () => {
  let ctx: any;

  beforeAll(async () => {
    ctx = buildContext();
    vm.runInContext(SHOP_JS, ctx, { filename: 'shop.js' });
    ctx.setFetchPayload(shopPayload());
    await ctx.window.loadShopTab();
  });

  const bgGrid = () => ctx.document.getElementById('shop-backgrounds-grid');
  const borderGrid = () => ctx.document.getElementById('shop-borders-grid');

  it('background de doação renderiza selo, pill de nível, pill de doação e botão desabilitado "Recompensa Doação"', () => {
    const card = bgGrid().children.find((c: any) => c._innerHTML.includes('bg_don_goldrush'));
    expect(card, 'card do background de doação não foi renderizado').toBeTruthy();
    const html = card._innerHTML;
    expect(html).toContain('shop-badge-donation');
    expect(html).toContain('🎁 Doação');
    expect(html).toContain('🎁 Nv. 3 — Joia Rara');
    expect(html).toContain('shop-donation-pill');
    expect(html).toContain('🎁 Exclusivo de Doação');
    expect(html).toContain('btn-donation');
    expect(html).toContain('disabled');
    expect(html).toContain('data-donation-id="bg_don_goldrush"');
    expect(html).toContain('🎁 Recompensa Doação');
    // Sem botão de compra comum nem preço visível
    expect(html).not.toContain('data-buy-id');
    expect(html).not.toContain('shop-price-pill');
  });

  it('background normal continua com botão de compra comum', () => {
    const card = bgGrid().children.find((c: any) => c._innerHTML.includes('bg_solid_sakura'));
    expect(card).toBeTruthy();
    const html = card._innerHTML;
    expect(html).toContain('data-buy-id="bg_solid_sakura"');
    expect(html).toContain('🛒 Comprar');
    expect(html).not.toContain('btn-donation');
    expect(html).toContain('shop-price-pill');
  });

  it('borda de doação renderiza selo, nível e botão desabilitado; borda normal mantém compra', () => {
    const donCard = borderGrid().children.find((c: any) => c._innerHTML.includes('border_don_gemframe'));
    expect(donCard, 'card da borda de doação não foi renderizado').toBeTruthy();
    const donHtml = donCard._innerHTML;
    expect(donHtml).toContain('shop-badge-donation');
    expect(donHtml).toContain('🎁 Nv. 2 — Elaborada');
    expect(donHtml).toContain('btn-donation');
    expect(donHtml).toContain('disabled');
    expect(donHtml).toContain('data-donation-id="border_don_gemframe"');
    expect(donHtml).not.toContain('data-buy-id');

    const normCard = borderGrid().children.find((c: any) => c._innerHTML.includes('border_gold_solid'));
    expect(normCard).toBeTruthy();
    expect(normCard._innerHTML).toContain('data-buy-id="border_gold_solid"');
    expect(normCard._innerHTML).toContain('🛒 Comprar');
    expect(normCard._innerHTML).not.toContain('btn-donation');
  });

  it('applyCardShopBorder aplica lados/enfeite/nível em borda de doação e limpa ao re-equipar normal', () => {
    const card = makeElement('div');
    const donBorder = {
      config: {
        palette: 'don_jewel',
        paletteLabel: 'Cofre de Joias',
        borderStyle: 'solid',
        colorMode: 'solid',
        borderColor: '#e11d48',
        borderColor2: '#10b981',
        glowMode: 'static',
        glowColor: '#fb7185',
        donationOnly: true,
        tier: 2,
        perSide: true,
        sides: { top: 'solid', right: 'dotted', bottom: 'solid', left: 'dotted' },
        sideColors: { top: '#e11d48', right: '#10b981', bottom: '#e11d48', left: '#10b981' },
        ornament: 'gems',
      },
    };

    ctx.window.applyCardShopBorder(card, donBorder);
    expect(card._classes.has('equipped-border-card')).toBe(true);
    expect(card._classes.has('shop-border-donor')).toBe(true);
    expect(card._classes.has('shop-donor-tier-2')).toBe(true);
    expect(card._classes.has('shop-orn-gems')).toBe(true);
    expect(card.style.getPropertyValue('--shop-border-style-top')).toBe('solid');
    expect(card.style.getPropertyValue('--shop-border-style-right')).toBe('dotted');
    expect(card.style.getPropertyValue('--shop-border-style-bottom')).toBe('solid');
    expect(card.style.getPropertyValue('--shop-border-style-left')).toBe('dotted');
    expect(card.style.getPropertyValue('--shop-border-color-top')).toBe('#e11d48');
    expect(card.style.getPropertyValue('--shop-border-color-right')).toBe('#10b981');

    // Re-equipar com borda normal limpa tudo de doação
    ctx.window.applyCardShopBorder(card, {
      config: {
        palette: 'gold',
        borderStyle: 'dashed',
        colorMode: 'gradient',
        borderColor: '#eab308',
        borderColor2: '#f97316',
        glowMode: 'pulse',
        glowColor: '#facc15',
      },
    });
    expect(card._classes.has('shop-border-donor')).toBe(false);
    expect(card._classes.has('shop-donor-tier-2')).toBe(false);
    expect(card._classes.has('shop-orn-gems')).toBe(false);
    expect(card.style.getPropertyValue('--shop-border-style-top')).toBe('');
    expect(card.style.getPropertyValue('--shop-border-color-left')).toBe('');
    expect(card._classes.has('border-style-dashed')).toBe(true);
    expect(card._classes.has('border-color-gradient')).toBe(true);
    expect(card._classes.has('border-glow-pulse')).toBe(true);
  });

  it('borderOrnamentOff oculta só o enfeite (bolinhas), mantendo cor/estilo da borda de doação', () => {
    const donConfig = {
      borderStyle: 'solid',
      colorMode: 'solid',
      borderColor: '#e11d48',
      borderColor2: '#10b981',
      glowMode: 'static',
      glowColor: '#fb7185',
      donationOnly: true,
      tier: 2,
      ornament: 'gems',
    };
    const entry = {
      character: { isMythic: false },
      equippedBorder: { config: donConfig },
      borderOrnamentOff: true,
    };

    const card = makeElement('div');
    ctx.window.applyCardShopBorder(card, entry);
    expect(card._classes.has('shop-border-donor')).toBe(true);
    expect(card._classes.has('shop-donor-tier-2')).toBe(true);
    expect(card._classes.has('shop-orn-gems')).toBe(false);
    expect(card.style.getPropertyValue('--shop-border-color')).toBe('#e11d48');

    // Sem a flag, o enfeite volta
    ctx.window.applyCardShopBorder(card, { ...entry, borderOrnamentOff: false });
    expect(card._classes.has('shop-orn-gems')).toBe(true);

    // Reaplicar com a flag true no mesmo card remove o enfeite mantendo o restante
    ctx.window.applyCardShopBorder(card, { ...entry, borderOrnamentOff: true });
    expect(card._classes.has('shop-orn-gems')).toBe(false);
    expect(card._classes.has('shop-border-donor')).toBe(true);
  });

  it('background de doação já adquirido troca o botão de doação por "Equipar Fundo"', async () => {
    const payload = shopPayload();
    const ownedBg = payload.data.items.find((it: any) => it.id === 'bg_don_goldrush');
    ownedBg.ownedQuantity = 1;
    ctx.setFetchPayload(payload);
    await ctx.window.loadShopTab();

    const card = bgGrid().children.find((c: any) => c._innerHTML.includes('bg_don_goldrush'));
    expect(card).toBeTruthy();
    const html = card._innerHTML;
    expect(html).toContain('data-equip-bg="bg_don_goldrush"');
    expect(html).toContain('🖼️ Equipar Fundo');
    expect(html).not.toContain('data-donation-id');
    expect(html).toContain('🎒 Adquirido');
  });
});