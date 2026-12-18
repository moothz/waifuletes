import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Feedback #58: na página pública de outro jogador (/user/:publicId), a aba Classificados
// precisa de busca + filtro de raridade (como no harém público) e o botão "Fazer Oferta"
// deve abrir o modal de oferta direto para visitante logado, sem voltar aos classificados globais.

const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const listeners: Record<string, Array<(e: any) => void>> = {};
  const classes = new Set<string>();
  const children: any[] = [];
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    href: '',
    src: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: { display: '', setProperty: () => {} },
    className: '',
    children,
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
    appendChild: (child: any) => {
      children.push(child);
      return child;
    },
    addEventListener: (ev: string, fn: (e: any) => void) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    dispatchEvent: (ev: any) => {
      const fns = listeners[ev.type] || [];
      fns.forEach((fn) => fn(ev));
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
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

// Captura as opções passadas a Api.showConfirm (diálogo de confirmação da proposta)
const confirmCalls: any[] = [];

function createDomEnv(urlString: string) {
  const elements = new Map<string, any>();
  const docListeners: Record<string, Array<(e: any) => void>> = {};

  const getEl = (id: string) => {
    if (!elements.has(id)) {
      elements.set(id, createMockElement('div', id));
    }
    return elements.get(id);
  };

  const urlObj = new URL(urlString);
  const document: any = {
    title: '',
    cookie: '',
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
    href: urlObj.href,
    origin: urlObj.origin,
    pathname: urlObj.pathname,
    search: urlObj.search,
    hash: urlObj.hash,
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
  };

  return { elements, getEl, document, windowObj, localStorage };
}

function loadUserJs(env: ReturnType<typeof createDomEnv>, get: (url: string) => Promise<any>, post: (url: string, body?: any) => Promise<any> = async () => ({ success: true })) {
  const ctx = vm.createContext({
    window: env.windowObj,
    document: env.document,
    localStorage: env.localStorage,
    history: env.windowObj.history,
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URLSearchParams,
    URL,
    console: { ...console, error: () => {} },
    setTimeout,
    clearTimeout,
    Api: {
      get,
      post,
      showConfirm: async (opts: any) => {
        confirmCalls.push(opts);
        return true;
      },
      getShareUrl: (p: string) => p,
      showToast: () => {},
      centerActiveTab: () => {},
      escapeHtml: mockEscapeHtml,
    },
    escapeHtml: mockEscapeHtml,
  });
  vm.runInContext(fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8'), ctx);
  return ctx;
}

const LISTINGS = [
  {
    id: 'l1',
    createdAt: '2026-12-01T12:00:00Z',
    interest: 'Zinthos',
    keys: 1,
    character: { id: 'c1', name: 'Rem', series: 'Re:Zero', baseRarity: 'LEGENDARY' },
  },
  {
    id: 'l2',
    createdAt: '2026-12-02T12:00:00Z',
    interest: 'Troca',
    keys: 2,
    character: { id: 'c2', name: 'Asuka', series: 'Evangelion', baseRarity: 'EPIC' },
  },
  {
    id: 'l3',
    createdAt: '2026-12-03T12:00:00Z',
    interest: 'Petalitas',
    keys: 1,
    character: { id: 'c3', name: 'Rem', series: 'Re:Zero', baseRarity: 'COMMON' },
  },
];

function resetGrid(env: ReturnType<typeof createDomEnv>) {
  const grid = env.getEl('public-market-grid');
  grid.children.length = 0;
  grid.innerHTML = '';
}

function rarityClasses(env: ReturnType<typeof createDomEnv>) {
  return env
    .getEl('public-market-grid')
    .children.map((c: any) => String(c.className || '').match(/rarity-(\w+)/)?.[1])
    .filter(Boolean);
}

describe('📢 Feedback #58 — filtros na aba Classificados da página pública', () => {
  let env: ReturnType<typeof createDomEnv>;

  beforeEach(() => {
    env = createDomEnv('https://waifuletes.test/user/pub_other');
  });

  it('renderPublicMarketListings filtra por raridade e por busca (nome/série), como no harém público', () => {
    const ctx = loadUserJs(env, async () => ({ success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } }));
    vm.runInContext(
      `userSessionData = { publicId: 'pub_other', isAdmin: false, name: 'Dono', listings: [] }; userPublicId = 'pub_other';`,
      ctx
    );

    // Sem filtro: os 3 anúncios aparecem
    vm.runInContext(`renderPublicMarketListings(${JSON.stringify(LISTINGS)})`, ctx);
    expect(rarityClasses(env)).toEqual(['legendary', 'epic', 'common']);
    expect(env.getEl('public-market-count').textContent).toBe('3');

    // Filtro de raridade EPIC: só o anúncio da Asuka
    resetGrid(env);
    vm.runInContext(`publicMarketFilterState.rarity = 'EPIC'; renderPublicMarketListings(publicMarketListings);`, ctx);
    expect(rarityClasses(env)).toEqual(['epic']);

    // Busca por nome (case/acento-insensitive) casa os dois "Rem"
    resetGrid(env);
    vm.runInContext(`publicMarketFilterState.rarity = ''; publicMarketFilterState.search = 'rem'; renderPublicMarketListings(publicMarketListings);`, ctx);
    expect(rarityClasses(env)).toEqual(['legendary', 'common']);

    // Busca por série + raridade combinados
    resetGrid(env);
    vm.runInContext(`publicMarketFilterState.search = 'zero'; publicMarketFilterState.rarity = 'COMMON'; renderPublicMarketListings(publicMarketListings);`, ctx);
    expect(rarityClasses(env)).toEqual(['common']);

    // Filtro sem resultado: estado vazio informativo
    resetGrid(env);
    vm.runInContext(`publicMarketFilterState.search = 'inexistente'; renderPublicMarketListings(publicMarketListings);`, ctx);
    expect(env.getEl('public-market-grid').children).toHaveLength(0);
    expect(env.getEl('public-market-grid').innerHTML).toContain('Nenhum anúncio encontrado');
  });

  it('inputs da aba Classificados públicos atualizam o filtro local (busca com debounce, limpar e raridade)', async () => {
    vi.useFakeTimers();
    try {
      const ctx = loadUserJs(env, async () => ({ success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } }));
      env.document.triggerDOMContentLoaded();
      await vi.advanceTimersByTimeAsync(0);

      const searchInput = env.getEl('public-market-search-input');
      const clearBtn = env.getEl('btn-clear-public-market-search');
      const raritySelect = env.getEl('public-market-rarity-select');

      searchInput.value = 'asuka';
      searchInput.dispatchEvent({ type: 'input' });
      expect(clearBtn.classList.contains('hidden')).toBe(false);
      expect(vm.runInContext('publicMarketFilterState.search', ctx)).toBe('');
      await vi.advanceTimersByTimeAsync(350);
      expect(vm.runInContext('publicMarketFilterState.search', ctx)).toBe('asuka');

      clearBtn.dispatchEvent({ type: 'click' });
      expect(searchInput.value).toBe('');
      expect(vm.runInContext('publicMarketFilterState.search', ctx)).toBe('');
      expect(clearBtn.classList.contains('hidden')).toBe(true);

      raritySelect.value = 'LEGENDARY';
      raritySelect.dispatchEvent({ type: 'change' });
      expect(vm.runInContext('publicMarketFilterState.rarity', ctx)).toBe('LEGENDARY');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('🤝 Feedback #58 — oferta direta na página pública de outro jogador', () => {
  let env: ReturnType<typeof createDomEnv>;
  const apiCalls: string[] = [];

  beforeEach(() => {
    apiCalls.length = 0;
    confirmCalls.length = 0;
    env = createDomEnv('https://waifuletes.test/user/pub_other');
  });

  it('visitante logado (sessão em cookie) abre o modal de oferta direto e busca o próprio harém sob demanda', async () => {
    env.localStorage.setItem('waifu_session', 'tok_visitor');
    env.localStorage.setItem('waifu_user_public_id', 'pub_visitor');

    const get = async (url: string) => {
      apiCalls.push(url);
      if (url.includes('/harem?')) {
        return {
          success: true,
          data: {
            data: [{ id: 'e1', character: { id: 'c9', name: 'Minha Waifu', series: 'Teste', baseRarity: 'RARE' }, keys: 1 }],
            total: 1,
            page: 1,
            totalPages: 1,
          },
        };
      }
      if (url.includes('/market/my-inventory')) {
        return { success: true, data: { runas: 5, marketFeatures: {}, fishingBuffs: [], farm: { coins: 0, items: [] }, rates: {} } };
      }
      return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
    };

    const ctx = loadUserJs(env, get);
    vm.runInContext(
      `
      userSessionData = { publicId: 'pub_other', isAdmin: false, name: 'Dono', listings: [] };
      userPublicId = 'pub_other';
      visitorSessionData = { publicId: 'pub_visitor', isAdmin: true, name: 'Visitante', kakera: 50 };
      marketListingsMap.set('l1', ${JSON.stringify(LISTINGS[0])});
      document.getElementById('modal-market-offer').classList.add('hidden');
      `,
      ctx
    );

    await vm.runInContext(`handlePublicOfferClick('l1', 'Rem', '/media/rem.jpg', 'Zinthos')`, ctx);

    // Buscou o harém do visitante (perfil slim não traz o array) e populou visitorSessionData
    const haremCall = apiCalls.find((u) => u.startsWith('/api/web/user/pub_visitor/harem?'));
    expect(haremCall).toBeDefined();
    expect(haremCall).toContain('token=tok_visitor');
    expect(vm.runInContext('Array.isArray(visitorSessionData.harem) && visitorSessionData.harem.length', ctx)).toBe(1);

    // Modal de oferta aberto com o personagem certo
    expect(env.getEl('modal-market-offer').classList.contains('hidden')).toBe(false);
    expect(env.getEl('offer-target-name').textContent).toBe('Rem');
    // Feedback #73: borda por raridade no header do modal — data-rarity vem do anúncio
    expect(env.getEl('offer-target-box').dataset.rarity).toBe('LEGENDARY');
    // Feedback #73: cards do seletor de waifus carregam data-rarity para a borda CSS
    expect(env.getEl('offer-waifus-list').innerHTML).toContain('data-rarity="RARE"');
  });

  it('dono logado na própria página continua abrindo o modal direto (sem refetch de harém)', async () => {
    const get = async (url: string) => {
      apiCalls.push(url);
      if (url.includes('/market/my-inventory')) {
        return { success: true, data: { runas: 0, marketFeatures: {}, fishingBuffs: [], farm: { coins: 0, items: [] }, rates: {} } };
      }
      return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
    };

    const ctx = loadUserJs(env, get);
    vm.runInContext(
      `
      userSessionData = { publicId: 'pub_owner', isAdmin: true, name: 'Dono', kakera: 10, harem: [], listings: [] };
      userPublicId = 'pub_owner';
      userSessionToken = 'tok_owner';
      marketListingsMap.set('l2', ${JSON.stringify(LISTINGS[1])});
      document.getElementById('modal-market-offer').classList.add('hidden');
      `,
      ctx
    );

    await vm.runInContext(`handlePublicOfferClick('l2', 'Asuka', '/media/asuka.jpg', 'Troca')`, ctx);

    expect(apiCalls.some((u) => u.includes('/harem?'))).toBe(false);
    expect(env.getEl('modal-market-offer').classList.contains('hidden')).toBe(false);
    expect(env.getEl('offer-target-name').textContent).toBe('Asuka');
    // Feedback #73: header do modal pinta a borda pela raridade do anúncio (EPIC)
    expect(env.getEl('offer-target-box').dataset.rarity).toBe('EPIC');
  });

  it('visitante sem sessão cai no modal de ajuda com link do WhatsApp (comportamento antigo)', async () => {
    const get = async (url: string) => {
      apiCalls.push(url);
      if (url === '/api/web/ravena-contact') {
        return { success: true, data: { waLink: 'https://wa.me/55000' } };
      }
      return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
    };

    const ctx = loadUserJs(env, get);
    vm.runInContext(
      `
      userSessionData = { publicId: 'pub_other', isAdmin: false, name: 'Dono', listings: [] };
      userPublicId = 'pub_other';
      visitorSessionData = null;
      document.getElementById('modal-public-offer-help').classList.add('hidden');
      `,
      ctx
    );

    await vm.runInContext(`handlePublicOfferClick('l3', 'Rem', '/media/rem.jpg', 'Petalitas')`, ctx);

    expect(env.getEl('modal-public-offer-help').classList.contains('hidden')).toBe(false);
    expect(env.getEl('btn-public-offer-wa-link').href).toBe('https://wa.me/55000');
    expect(apiCalls.some((u) => u.includes('/harem?'))).toBe(false);
  });

  it('feedback #73: o diálogo de confirmação da proposta lista cada waifu com rarity para a borda', async () => {
    const get = async (url: string) => {
      apiCalls.push(url);
      if (url.includes('/market/my-inventory')) {
        return { success: true, data: { runas: 0, marketFeatures: {}, fishingBuffs: [], farm: { coins: 0, items: [] }, rates: {} } };
      }
      return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
    };

    const ctx = loadUserJs(env, get);
    vm.runInContext(
      `
      userSessionData = { publicId: 'pub_owner', isAdmin: true, name: 'Dono', kakera: 10, harem: [], listings: [] };
      userPublicId = 'pub_owner';
      userSessionToken = '***';
      activeOfferListing = { id: 'l2', name: 'Asuka' };
      `,
      ctx
    );

    // Checkboxes marcados no seletor: Miyako LEGENDARY com 2 chaves, Zeta COMMON sem extras
    const cbMiyako = createMockElement('input');
    cbMiyako.value = 'char_miyako';
    cbMiyako.checked = true;
    cbMiyako.dataset = { name: 'Miyako', keys: '2', soulmate: '0', rarity: 'LEGENDARY', img: '/media/miyako.jpg' };
    const cbZeta = createMockElement('input');
    cbZeta.value = 'char_zeta';
    cbZeta.checked = true;
    cbZeta.dataset = { name: 'Zeta', keys: '1', soulmate: '0', rarity: 'COMMON', img: '/media/zeta.jpg' };
    env.document.querySelectorAll = (sel: string) =>
      sel.includes('offer-waifu-cb') ? [cbMiyako, cbZeta] : [];

    await vm.runInContext('submitMarketOffer()', ctx);

    expect(confirmCalls).toHaveLength(1);
    const opts = confirmCalls[0];
    // Uma linha por waifu, cada uma com sua raridade para pintar a borda no diálogo
    // e, desde o feedback #78, com a foto da waifu ofertada
    expect(opts.details).toEqual([
      { label: 'Miyako', value: '2 chaves', rarity: 'LEGENDARY', image: '/media/miyako.jpg' },
      { label: 'Zeta', value: '1 chave', rarity: 'COMMON', image: '/media/zeta.jpg' },
    ]);
    // O aviso de chaves extras continua existindo (Miyako tem 2 chaves)
    expect(opts.title).toBe('Enviar proposta com chaves extras?');
    expect(opts.notice).toContain('Miyako (2 chaves)');
    expect(opts.noticeTone).toBe('danger');
  });

  it('feedback #78: o seletor de waifus carrega data-img e o diálogo de confirmação recebe a foto', async () => {
    const get = async (url: string) => {
      apiCalls.push(url);
      if (url.includes('/market/my-inventory')) {
        return { success: true, data: { runas: 0, marketFeatures: {}, fishingBuffs: [], farm: { coins: 0, items: [] }, rates: {} } };
      }
      return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
    };

    const ctx = loadUserJs(env, get);
    vm.runInContext(
      `
      userSessionData = { publicId: 'pub_owner', isAdmin: true, name: 'Dono', kakera: 10, listings: [],
        harem: [{ id: 'e1', keys: 1, character: { id: 'c9', name: 'Minha Waifu', series: 'Teste', baseRarity: 'RARE' } }] };
      userPublicId = 'pub_owner';
      userSessionToken = '***';
      marketListingsMap.set('l1', ${JSON.stringify(LISTINGS[0])});
      activeOfferListing = { id: 'l1', name: 'Rem' };
      `,
      ctx
    );

    // Abre o modal de oferta para popular o seletor de waifus com o harém do dono
    await vm.runInContext(`openOfferModalById('l1')`, ctx);
    await new Promise((r) => setTimeout(r, 0));

    // O checkbox de cada card carrega a foto (data-img) para o diálogo de confirmação
    const listHtml = env.getEl('offer-waifus-list').innerHTML;
    expect(listHtml).toContain('data-img="/media/characters/default.jpg"');

    // Sem seleção: submit mostra o modal de seleção, sem diálogo de confirmação
    confirmCalls.length = 0;
    env.document.querySelectorAll = () => [];
    await vm.runInContext('submitMarketOffer()', ctx);
    expect(confirmCalls).toHaveLength(0);

    // Com seleção (checkbox com data-img), a linha de detalhe leva a foto
    const cb = createMockElement('input');
    cb.value = 'char_rem';
    cb.checked = true;
    cb.dataset = { name: 'Rem', keys: '1', soulmate: '0', rarity: 'LEGENDARY', img: '/media/rem.jpg' };
    env.document.querySelectorAll = (sel: string) =>
      sel.includes('offer-waifu-cb') ? [cb] : [];
    await vm.runInContext('submitMarketOffer()', ctx);
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0].details).toEqual([
      { label: 'Rem', value: '1 chave', rarity: 'LEGENDARY', image: '/media/rem.jpg' },
    ]);
  });
});