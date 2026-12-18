import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Issue #188 (feedback #75 da ravena-ai): botão "Cancelar Venda" direto no card
// do harém para personagens anunciados nos classificados. O card só conhece o
// characterId, então o anúncio ativo é localizado via my-listings e o fluxo
// existente de cancelamento (confirmação + DELETE) é reusado por completo.
// Após cancelar, badge 📢 e botão saem do card na hora.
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
    src: '',
    disabled: false,
    textContent: '',
    dataset: {},
    style: { setProperty: () => {}, display: '' },
    className: '',
    title: '',
    children,
    offsetParent: null,
    clientWidth: 0,
    __removed: false,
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
      children.length = 0;
      actionEls.clear();
      // Semântica DOM mínima: extrai os filhos com data-action para bindDataActions
      const re = /<(\w+)\b([^>]*)>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null) {
        const attrs = m[2];
        const am = attrs.match(/data-action="([^"]+)"/);
        if (!am) continue;
        const action = am[1];
        if (actionEls.has(action)) continue;
        const child = createMockElement(m[1]);
        child.dataset.action = action;
        const cm = attrs.match(/class="([^"]+)"/);
        if (cm) cm[1].split(/\s+/).forEach((c) => c && child.classList.add(c));
        actionEls.set(action, child);
        children.push(child);
      }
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
      (listeners['click'] || []).forEach((fn) => fn({ type: 'click', target: el, stopPropagation: () => {} }));
    },
    remove: () => {
      el.__removed = true;
    },
    querySelector: (sel: string) => {
      if (sel === '.badge-listed') {
        for (const c of actionEls.values()) {
          if (!c.__removed && c.classList.contains('badge-listed')) return c;
        }
        return null;
      }
      const m = sel.match(/^\[data-action="([^"]+)"\]$/);
      if (m) {
        const c = actionEls.get(m[1]);
        return c && !c.__removed ? c : null;
      }
      return null;
    },
    querySelectorAll: (sel: string) => {
      if (sel === '[data-action]') return Array.from(actionEls.values()).filter((c) => !c.__removed);
      return [];
    },
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    select: () => {},
    isConnected: true,
  };
  return el;
}

function createHarness() {
  const elements = new Map<string, any>();
  const allCreated: any[] = [];
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const body = createMockElement('body');
  const document: any = {
    body,
    cookie: '',
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => {
      const el = createMockElement(tag);
      allCreated.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: (sel: string) => {
      if (sel === '[id^="harem-card-"]') {
        return allCreated.filter(
          (el) => typeof el.id === 'string' && el.id.startsWith('harem-card-') && !el.__removed
        );
      }
      return [];
    },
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
    getComputedStyle: () => ({ getPropertyValue: () => '', columnGap: '', paddingLeft: '', paddingRight: '' }),
    innerWidth: 1280,
  };
  return { getEl, document, windowObj, store, allCreated };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function loadUserJs() {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const { document, windowObj, getEl, allCreated } = createHarness();
  const calls = { get: [] as string[], del: [] as string[], confirm: [] as any[], toast: [] as any[] };
  // Estado "no servidor": o DELETE remove o anúncio, então relidas seguintes
  // veem a lista sem ele (igual ao backend real).
  let serverListings: any[] = [];
  let myListingsResponseOverride: any = null;
  let confirmAnswer = true;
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
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Api: {
      get: async (url: string) => {
        calls.get.push(url);
        if (url.includes('/market/my-listings')) {
          return myListingsResponseOverride !== null
            ? myListingsResponseOverride
            : { success: true, data: serverListings };
        }
        return { success: true, data: [] };
      },
      post: async () => ({ success: true }),
      delete: async (url: string) => {
        calls.del.push(url);
        const m = url.match(/\/market\/listings\/([^?/]+)/);
        if (m) serverListings = serverListings.filter((l) => l.id !== decodeURIComponent(m[1]));
        return { success: true };
      },
      showConfirm: async (opts: any) => {
        calls.confirm.push(opts);
        return confirmAnswer;
      },
      showToast: (msg: string, icon: string) => {
        calls.toast.push({ msg, icon });
      },
      formatMarriedAt: () => '',
      escapeHtml: (s: string) => String(s),
    },
  });
  vm.runInContext(userJs, ctx);
  return {
    ctx,
    calls,
    getEl,
    allCreated,
    setListings: (l: any[]) => {
      serverListings = l;
    },
    setMyListingsResponse: (res: any) => {
      myListingsResponseOverride = res;
    },
    setConfirm: (v: boolean) => {
      confirmAnswer = v;
    },
  };
}

const LISTING_REM = () => ({
  id: 'lst_rem',
  characterId: 'char_rem',
  character: {
    id: 'char_rem',
    name: 'Rem',
    series: 'Re:Zero',
    baseRarity: 'LEGENDARY',
    imageUrl: '/media/characters/rem.jpg',
  },
  interest: 'Zinthos',
  keys: 1,
  offers: [],
  createdAt: new Date().toISOString(),
});

function seedHarem(ctx: vm.Context) {
  vm.runInContext(
    `
    userSessionToken = 'tok_test';
    userPublicId = 'pub_test';
    userSessionData = {
      listedCharacterIds: ['char_rem', 'char_mythic'],
      harem: [
        { character: { id: 'char_rem', name: 'Rem', series: 'Re:Zero', baseRarity: 'LEGENDARY', imageUrl: '/media/characters/rem.jpg' }, isLocked: false, keys: 1 },
        { character: { id: 'char_nezuko', name: 'Nezuko', series: 'Demon Slayer', baseRarity: 'EPIC', imageUrl: '/media/characters/nezuko.jpg' }, isLocked: false, keys: 1 },
        { character: { id: 'char_mythic', name: 'Mítica', series: '', baseRarity: 'MYTHIC', isMythic: true }, isLocked: false, keys: 1 },
      ],
    };
    `,
    ctx
  );
}

describe('📢 Cancelar Venda direto do card do harém (feedback #75)', () => {
  it('card de personagem anunciado exibe badge 📢 e botão Cancelar Venda', () => {
    const { ctx } = loadUserJs();
    seedHarem(ctx);
    const card = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[0])`, ctx);

    expect(card.innerHTML).toContain('Cancelar Venda');
    expect(card.innerHTML).toContain('data-action="cancel-listing-harem"');
    expect(card.innerHTML).toContain('btn-danger');
    expect(card.querySelector('.badge-listed')).not.toBeNull();
  });

  it('personagem não anunciado e mítico não exibem o botão', () => {
    const { ctx } = loadUserJs();
    seedHarem(ctx);
    const unlisted = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[1])`, ctx);
    const mythic = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[2])`, ctx);

    expect(unlisted.innerHTML).not.toContain('Cancelar Venda');
    expect(unlisted.querySelector('.badge-listed')).toBeNull();
    // Mítica está em listedCharacterIds mas o badge/botão não se aplica a míticos
    expect(mythic.innerHTML).not.toContain('Cancelar Venda');
    expect(mythic.querySelector('.badge-listed')).toBeNull();
  });

  it('cancelar pelo harém passa pela confirmação, DELETEia o anúncio e limpa o card', async () => {
    const { ctx, calls, setListings, setConfirm } = loadUserJs();
    seedHarem(ctx);
    setListings([LISTING_REM()]);
    setConfirm(true);
    const card = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[0])`, ctx);

    card.querySelector('[data-action="cancel-listing-harem"]').click();
    await flush();
    await flush();
    await flush();

    // Confirmação menciona o personagem
    expect(calls.confirm).toHaveLength(1);
    expect(calls.confirm[0].message).toContain('Rem');
    expect(calls.confirm[0].title).toBe('Cancelar Anúncio');
    // DELETE no anúncio certo
    expect(calls.del).toHaveLength(1);
    const delUrl = new URL(calls.del[0], 'https://waifuletes.test');
    expect(delUrl.pathname).toBe('/api/web/user/pub_test/market/listings/lst_rem');
    expect(delUrl.searchParams.get('token')).toBe('tok_test');
    // Toast de sucesso
    expect(calls.toast.some((t) => t.msg === 'Anúncio cancelado com sucesso.')).toBe(true);
    // Estado local atualizado
    const listed = vm.runInContext(`userSessionData.listedCharacterIds`, ctx);
    expect(listed).not.toContain('char_rem');
    // Badge e botão saíram do card
    expect(card.querySelector('.badge-listed')).toBeNull();
    expect(card.querySelector('[data-action="cancel-listing-harem"]')).toBeNull();
  });

  it('confirmação cancelada não chama o DELETE e mantém o card anunciado', async () => {
    const { ctx, calls, setListings, setConfirm } = loadUserJs();
    seedHarem(ctx);
    setListings([LISTING_REM()]);
    setConfirm(false);
    const card = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[0])`, ctx);

    card.querySelector('[data-action="cancel-listing-harem"]').click();
    await flush();
    await flush();

    expect(calls.del).toHaveLength(0);
    expect(card.querySelector('.badge-listed')).not.toBeNull();
    expect(card.querySelector('[data-action="cancel-listing-harem"]')).not.toBeNull();
    const listed = vm.runInContext(`userSessionData.listedCharacterIds`, ctx);
    expect(listed).toContain('char_rem');
  });

  it('anúncio já inativo: toast informativo e card limpo sem chamar DELETE', async () => {
    const { ctx, calls, setListings } = loadUserJs();
    seedHarem(ctx);
    setListings([]); // servidor não tem mais o anúncio
    const card = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[0])`, ctx);

    card.querySelector('[data-action="cancel-listing-harem"]').click();
    await flush();
    await flush();

    expect(calls.del).toHaveLength(0);
    expect(calls.toast.some((t) => t.msg === 'Este anúncio não está mais ativo.')).toBe(true);
    const listed = vm.runInContext(`userSessionData.listedCharacterIds`, ctx);
    expect(listed).not.toContain('char_rem');
    expect(card.querySelector('.badge-listed')).toBeNull();
    expect(card.querySelector('[data-action="cancel-listing-harem"]')).toBeNull();
  });

  it('falha transitória em my-listings mostra erro e preserva badge e botão do card', async () => {
    const { ctx, calls, setMyListingsResponse } = loadUserJs();
    seedHarem(ctx);
    setMyListingsResponse({ success: false, error: { message: 'Serviço indisponível' } });
    const card = vm.runInContext(`createPrivateHaremCard(userSessionData.harem[0])`, ctx);

    card.querySelector('[data-action="cancel-listing-harem"]').click();
    await flush();
    await flush();

    expect(calls.del).toHaveLength(0);
    expect(calls.toast.some((t) => t.msg === 'Serviço indisponível')).toBe(true);
    const listed = vm.runInContext(`userSessionData.listedCharacterIds`, ctx);
    expect(listed).toContain('char_rem');
    expect(card.querySelector('.badge-listed')).not.toBeNull();
    expect(card.querySelector('[data-action="cancel-listing-harem"]')).not.toBeNull();
  });
});