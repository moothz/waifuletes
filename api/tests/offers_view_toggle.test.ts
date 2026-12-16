import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Issue #184 (feedback #69): toggle simplificado/detalhado no modal "Ofertas
// Recebidas". Detalhado mostra imagem + nome + chaves (🔑 N, 💖 Soulmate com
// 10+); simplificado volta aos badges de nome. A escolha persiste em
// localStorage e o toggle só aparece quando há waifus nas propostas.
const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set<string>();
  const children: any[] = [];
  const listeners: Record<string, Function[]> = {};
  let html = '';
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    href: '',
    src: '',
    alt: '',
    disabled: false,
    textContent: '',
    dataset: {},
    style: { setProperty: () => {}, cssText: '' },
    className: '',
    title: '',
    children,
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      contains: (c: string) => classes.has(c),
    },
    get innerHTML() {
      return html;
    },
    set innerHTML(v: string) {
      html = String(v);
      children.length = 0; // semântica DOM: setar innerHTML limpa os filhos
    },
    appendChild: (c: any) => {
      children.push(c);
      return c;
    },
    append: (...cs: any[]) => {
      children.push(...cs);
    },
    replaceChildren: (...cs: any[]) => {
      children.length = 0;
      children.push(...cs);
    },
    addEventListener: (type: string, fn: Function) => {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    dispatchEvent: (ev: any) => {
      (listeners[ev.type] || []).forEach((fn) => fn(ev));
    },
    click: () => {
      (listeners['click'] || []).forEach((fn) => fn({ type: 'click', target: el }));
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    select: () => {},
    isConnected: true,
  };
  return el;
}

function createDomHarness() {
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
  const store = new Map<string, string>();
  const windowObj: any = {
    location: { origin: 'https://waifuletes.test', pathname: '/user/pub_test', search: '', hash: '' },
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
    },
    history: { replaceState: () => {} },
    addEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => cb(),
  };
  return { getEl, document, windowObj, store };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function loadUserJs(offersResponse: any) {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const { getEl, document, windowObj, store } = createDomHarness();
  const ctx = vm.createContext({
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    history: windowObj.history,
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URL,
    URLSearchParams,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    requestAnimationFrame: (cb: () => void) => cb(),
    Api: {
      get: async (url: string) => {
        if (url.includes('/market/listings/') && url.includes('/offers')) return offersResponse;
        return { success: true, data: [] };
      },
      post: async () => ({ success: true }),
      showToast: () => {},
      escapeHtml: (s: string) => String(s),
    },
  });
  vm.runInContext(userJs, ctx);
  vm.runInContext(`userSessionToken = 'tok_user'; userPublicId = 'pub_user';`, ctx);
  return { ctx, getEl, store };
}

const OFFERS_WITH_WAIFUS = {
  success: true,
  data: [
    {
      id: 'off_1',
      status: 'PENDING',
      buyer: { id: 'b1', name: 'Comprador Um', publicId: 'pub_b1' },
      offeredItems: {
        waifuIds: ['char_a', 'char_b'],
        waifus: [
          { id: 'char_a', name: 'Asuka', series: 'Eva', baseRarity: 'EPIC', keys: 3, imageUrl: '/media/characters/asuka.jpg' },
          { id: 'char_b', name: 'Rei', series: 'One Piece', baseRarity: 'LEGENDARY', keys: 12, imageUrl: '/media/characters/rei.jpg' },
        ],
        zinthos: 5000,
      },
    },
  ],
};

describe('🔍 Toggle simplificado/detalhado em Ofertas Recebidas', () => {
  it('modo detalhado (padrão) mostra imagem, nome e chaves de cada waifu', async () => {
    const { ctx, getEl } = loadUserJs(OFFERS_WITH_WAIFUS);
    await vm.runInContext(`openViewOffersModal('lst_1', 'Asuka')`, ctx);
    await flush();
    await flush();

    const container = getEl('offers-list-container');
    expect(container.children).toHaveLength(1);
    const cardHtml = container.children[0].innerHTML;
    // detalhado: imagem + nome + badge de chaves
    expect(cardHtml).toContain('<img');
    expect(cardHtml).toContain('Asuka');
    expect(cardHtml).toContain('Rei');
    expect(cardHtml).toContain('🔑 3');
    expect(cardHtml).toContain('💖 Soulmate'); // 12 chaves ≥ 10
    expect(cardHtml).not.toContain('🔑 12'); // soulmate substitui o badge numérico
    // Feedback #73: borda da waifu ofertada pela raridade (EPIC/LEGENDARY), não roxo fixo
    expect(cardHtml).toContain('border:1px solid #a855f7');
    expect(cardHtml).toContain('border:1px solid #eab308');
    expect(cardHtml).not.toContain('rgba(139,92,246,.35)');
    // moedas seguem visíveis nos dois modos
    expect(cardHtml).toContain('Zinthos');
    // toggle presente com os dois modos
    const toggle = getEl('offers-view-toggle');
    expect(toggle.children).toHaveLength(2);
    expect(toggle.children[0].textContent).toContain('Detalhado');
    expect(toggle.children[1].textContent).toContain('Simples');
  });

  it('clique em "Simples" re-renderiza só com nomes e persiste a escolha', async () => {
    const { ctx, getEl, store } = loadUserJs(OFFERS_WITH_WAIFUS);
    await vm.runInContext(`openViewOffersModal('lst_1', 'Asuka')`, ctx);
    await flush();
    await flush();

    const toggle = getEl('offers-view-toggle');
    toggle.children[1].click(); // ≡ Simples
    await flush();

    const container = getEl('offers-list-container');
    const cardHtml = container.children[0].innerHTML;
    expect(cardHtml).toContain('Asuka');
    expect(cardHtml).not.toContain('<img');
    expect(cardHtml).not.toContain('🔑');
    expect(cardHtml).not.toContain('Soulmate');
    expect(store.get('waifuletes_offers_view_mode')).toBe('simple');
    // o destaque do toggle acompanha o modo escolhido
    expect(toggle.children[1].style.cssText).toContain('#f59e0b');
    expect(toggle.children[0].style.cssText).not.toContain('#f59e0b');

    // o modo salvo vale para a próxima abertura do modal
    const second = loadUserJs(OFFERS_WITH_WAIFUS);
    second.store.set('waifuletes_offers_view_mode', 'simple');
    await vm.runInContext(`openViewOffersModal('lst_1', 'Asuka')`, second.ctx);
    await flush();
    await flush();
    expect(second.getEl('offers-list-container').children[0].innerHTML).not.toContain('🔑');
  });

  it('voltar para "Detalhado" restaura imagem e chaves', async () => {
    const { ctx, getEl, store } = loadUserJs(OFFERS_WITH_WAIFUS);
    store.set('waifuletes_offers_view_mode', 'simple');
    await vm.runInContext(`openViewOffersModal('lst_1', 'Asuka')`, ctx);
    await flush();
    await flush();

    const toggle = getEl('offers-view-toggle');
    expect(getEl('offers-list-container').children[0].innerHTML).not.toContain('🔑');
    toggle.children[0].click(); // 🔍 Detalhado
    await flush();
    expect(getEl('offers-list-container').children[0].innerHTML).toContain('🔑 3');
    expect(store.get('waifuletes_offers_view_mode')).toBe('detailed');
  });

  it('oferta só com moedas (sem waifus) esconde o toggle', async () => {
    const { ctx, getEl } = loadUserJs({
      success: true,
      data: [
        {
          id: 'off_2',
          status: 'PENDING',
          buyer: { id: 'b2', name: 'Comprador Dois', publicId: 'pub_b2' },
          offeredItems: { zinthos: 900 },
        },
      ],
    });
    await vm.runInContext(`openViewOffersModal('lst_1', 'Asuka')`, ctx);
    await flush();
    await flush();

    expect(getEl('offers-view-toggle').children).toHaveLength(0);
    expect(getEl('offers-list-container').children).toHaveLength(1);
    expect(getEl('offers-list-container').children[0].innerHTML).toContain('Zinthos');
  });

  it('waifu sem keys no harém do comprador não ganha badge', async () => {
    const { ctx, getEl } = loadUserJs({
      success: true,
      data: [
        {
          id: 'off_3',
          status: 'PENDING',
          buyer: { id: 'b3', name: 'Comprador Três', publicId: 'pub_b3' },
          offeredItems: {
            waifuIds: ['char_c'],
            waifus: [{ id: 'char_c', name: 'Sem Chave', series: '', baseRarity: 'RARE', imageUrl: '' }],
          },
        },
      ],
    });
    await vm.runInContext(`openViewOffersModal('lst_1', 'Asuka')`, ctx);
    await flush();
    await flush();

    const cardHtml = getEl('offers-list-container').children[0].innerHTML;
    expect(cardHtml).toContain('Sem Chave');
    expect(cardHtml).not.toContain('🔑');
    expect(cardHtml).not.toContain('Soulmate');
  });
});