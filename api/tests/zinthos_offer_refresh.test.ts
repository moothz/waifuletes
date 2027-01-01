import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Feedback #191: saldo de Zinthos do modal de oferta atualiza sozinho (abertura
// e ações que alteram Zinthos) e ao clicar na pill #user-zinthos — sem botão
// dedicado. Fonte: GET /api/web/user/:publicId?slim=1 (devolve `kakera`).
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
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = String(v); children.length = 0; },
    appendChild: (c: any) => { children.push(c); return c; },
    append: (...cs: any[]) => { children.push(...cs); },
    replaceChildren: (...cs: any[]) => { children.length = 0; children.push(...cs); },
    addEventListener: (type: string, fn: Function) => { (listeners[type] = listeners[type] || []).push(fn); },
    dispatchEvent: (ev: any) => { (listeners[ev.type] || []).forEach((fn) => fn(ev)); },
    click: () => { (listeners['click'] || []).forEach((fn) => fn({ type: 'click', target: el })); },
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

function loadUserJs(slimResponses: any[]) {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
  };
  const toasts: string[] = [];
  const slimCalls: string[] = [];
  const ctx = vm.createContext({
    window: {
      location: { origin: 'https://waifuletes.test', pathname: '/user/pub_user', search: '', hash: '' },
      localStorage,
      history: { replaceState: () => {} },
      addEventListener: () => {},
      requestAnimationFrame: (cb: () => void) => cb(),
    },
    document: {
      body: createMockElement('body'),
      cookie: '',
      getElementById: (id: string) => getEl(id),
      createElement: (tag: string) => createMockElement(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    localStorage,
    navigator: { userAgent: 'vitest' },
    URL, URLSearchParams,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    requestAnimationFrame: (cb: () => void) => cb(),
    Api: {
      get: async (url: string) => {
        if (url.includes('slim=1')) {
          slimCalls.push(url);
          const next = slimResponses.shift();
          if (next instanceof Error) throw next;
          return next ?? { success: false };
        }
        return { success: true, data: [] };
      },
      post: async () => ({ success: true }),
      showToast: (msg: string) => { toasts.push(String(msg)); },
      escapeHtml: (s: string) => String(s),
    },
  });
  vm.runInContext(userJs, ctx);
  vm.runInContext(`userSessionToken = 'tok_user'; userPublicId = 'pub_user'; userSessionData = { isAdmin: true, kakera: 1000, name: 'Tester' }; visitorSessionData = null;`, ctx);
  return { ctx, getEl, toasts, slimCalls };
}

describe('🔄 Feedback #191 — refresh de Zinthos da oferta', () => {
  it('atualiza sessão, pill e saldo do modal; preserva valor digitado dentro do teto', async () => {
    const { ctx, getEl, slimCalls } = loadUserJs([{ success: true, data: { kakera: 2500 } }]);
    getEl('offer-zinthos-input').value = '2000';
    getEl('offer-user-zinthos-balance').textContent = '1.000';
    const ok = await vm.runInContext('refreshBuyerKakera()', ctx);
    expect(ok).toBe(true);
    expect(slimCalls).toHaveLength(1);
    expect(slimCalls[0]).toContain('/api/web/user/pub_user?token=tok_user&slim=1');
    expect(vm.runInContext('userSessionData.kakera', ctx)).toBe(2500);
    expect(vm.runInContext('getActiveBuyerKakera()', ctx)).toBe(2500);
    expect(getEl('offer-user-zinthos-balance').textContent).toBe('2.500');
    expect(getEl('user-zinthos').innerHTML).toContain('2.500 zinthos');
    // valor digitado (2000) cabe no novo teto (floor(2500*0.95)=2375): preservado
    expect(getEl('offer-zinthos-input').value).toBe('2000');
    // Máximo usa o saldo novo, não o cache velho
    vm.runInContext('setOfferZinthosMax()', ctx);
    expect(getEl('offer-zinthos-input').value).toBe(2375);
  });

  it('ajusta só o valor acima do novo teto, com aviso e nota de spread', async () => {
    const { ctx, getEl, toasts } = loadUserJs([{ success: true, data: { kakera: 500 } }]);
    getEl('offer-zinthos-input').value = '900';
    await vm.runInContext('refreshBuyerKakera()', ctx);
    expect(getEl('offer-zinthos-input').value).toBe('475'); // floor(500*0.95)
    expect(toasts.some((t) => t.includes('novo máximo'))).toBe(true);
    expect(getEl('offer-zinthos-spread-note').textContent).toContain('irá pagar 500');
  });

  it('throttle de 30s: segunda chamada sem force não busca; force ignora', async () => {
    const { ctx, slimCalls } = loadUserJs([
      { success: true, data: { kakera: 2000 } },
      { success: true, data: { kakera: 3000 } },
    ]);
    expect(await vm.runInContext('refreshBuyerKakera()', ctx)).toBe(true);
    expect(await vm.runInContext('refreshBuyerKakera()', ctx)).toBe(false);
    expect(slimCalls).toHaveLength(1);
    expect(await vm.runInContext('refreshBuyerKakera({ force: true })', ctx)).toBe(true);
    expect(slimCalls).toHaveLength(2);
    expect(vm.runInContext('userSessionData.kakera', ctx)).toBe(3000);
  });

  it('erro de rede / resposta sem kakera mantém o valor anterior', async () => {
    const { ctx, getEl } = loadUserJs([new Error('rede'), { success: true, data: {} }]);
    getEl('offer-user-zinthos-balance').textContent = '1.000';
    expect(await vm.runInContext('refreshBuyerKakera()', ctx)).toBe(false);
    expect(await vm.runInContext('refreshBuyerKakera({ force: true })', ctx)).toBe(false);
    expect(vm.runInContext('userSessionData.kakera', ctx)).toBe(1000);
    expect(getEl('offer-user-zinthos-balance').textContent).toBe('1.000');
  });

  it('HTML: pill clicável, sem botão dedicado na aba Zinthos, cache-buster novo', () => {
    const html = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(html).toContain('id="user-zinthos"');
    expect(html).toContain('role="button"');
    expect(html).toContain('Clique para atualizar seu saldo de Zinthos');
    expect(html).toContain('/js/user.js?v=20261231-wishlist-casadas-outros');
    const tab = html.slice(html.indexOf('id="offertab-zinthos"'), html.indexOf('id="offertab-runas"'));
    expect(tab).not.toContain('refreshOfferZinthosBalance');
    expect(tab).not.toContain('Atualizar saldo');
  });

  it('ganchos: abertura do modal força refresh; ações de saldo chamam refresh', () => {
    const src = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
    const start = src.indexOf('async function openOfferModal');
    const open = src.slice(start, src.indexOf('\nasync function ', start + 10));
    expect(open).toContain("refreshBuyerKakera({ force: true })");
    expect(src).toContain("zinthosPill.addEventListener('click'");
    expect(src).toContain('userSessionData.kakera = res.data.newBalance;');
    expect(src).toContain('userSessionData.kakera = res.data.remainingKakera;');
    expect(src).toContain('Sua oferta foi enviada ao vendedor!');
    // pill click/keydown usam throttle (2); abertura do modal + 4 ações de saldo forçam refresh (5)
    expect(src.match(/refreshBuyerKakera\(\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(src.match(/refreshBuyerKakera\(\{\s*force:\s*true\s*\}\)/g)?.length).toBeGreaterThanOrEqual(5);
  });
});
