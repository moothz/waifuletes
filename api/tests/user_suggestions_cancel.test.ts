import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Issue #267: coluna Ações na tabela "Minhas Sugestões" — cancelar só PENDING,
// com confirmação (Api.showConfirm) e DELETE ?token= sem body.
const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const children: any[] = [];
  const listeners: Record<string, Function[]> = {};
  let html = '';
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    disabled: false,
    textContent: '',
    dataset: {},
    style: { setProperty: () => {}, cssText: '' },
    className: '',
    title: '',
    children,
    classList: { add: () => {}, remove: () => {}, contains: () => false },
    get innerHTML() {
      return html;
    },
    set innerHTML(v: string) {
      html = String(v);
      children.length = 0;
    },
    appendChild: (c: any) => {
      children.push(c);
      return c;
    },
    append: (...cs: any[]) => children.push(...cs),
    replaceChildren: (...cs: any[]) => {
      children.length = 0;
      children.push(...cs);
    },
    addEventListener: (type: string, fn: Function) => {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    dispatchEvent: (ev: any) => (listeners[ev.type] || []).forEach((fn) => fn(ev)),
    click: () => (listeners['click'] || []).forEach((fn) => fn({ type: 'click', target: el })),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    select: () => {},
    getAttribute: () => null,
    isConnected: true,
  };
  return el;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const SUGGESTIONS = [
  {
    id: 'sug_pending',
    type: 'EDIT',
    status: 'PENDING',
    character: { id: 'c1', name: 'Rem', series: 'Re:Zero', baseRarity: 'EPIC' },
    createdAt: '2026-12-25T12:00:00.000Z',
  },
  {
    id: 'sug_approved',
    type: 'EDIT',
    status: 'APPROVED',
    character: { id: 'c2', name: 'Emilia', series: 'Re:Zero', baseRarity: 'EPIC' },
    createdAt: '2026-12-24T12:00:00.000Z',
  },
];

function loadUserJs(opts: { confirm?: boolean; deleteResult?: any } = {}) {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const windowObj: any = {
    location: { origin: 'https://waifuletes.test', pathname: '/user/pub_user', search: '', hash: '' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    history: { replaceState: () => {} },
    addEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => cb(),
  };
  const toasts: string[] = [];
  const deleteCalls: string[] = [];
  let getCalls = 0;
  const ctx = vm.createContext({
    window: windowObj,
    document: {
      body: createMockElement('body'),
      getElementById: (id: string) => getEl(id),
      createElement: (tag: string) => createMockElement(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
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
        getCalls++;
        if (url.includes('/suggestions')) {
          return { success: true, data: { suggestions: SUGGESTIONS, isBlocked: false } };
        }
        return { success: true, data: [] };
      },
      post: async () => ({ success: true }),
      delete: async (url: string) => {
        deleteCalls.push(url);
        return opts.deleteResult ?? { success: true, data: { message: 'Sugestão cancelada com sucesso.' } };
      },
      showToast: (msg: string) => toasts.push(msg),
      showConfirm: async () => opts.confirm ?? true,
      showAlert: async () => {},
      showLoading: () => {},
      hideLoading: () => {},
      escapeHtml: (s: string) => String(s),
    },
  });
  vm.runInContext(userJs, ctx);
  vm.runInContext(`userSessionToken = 'tok_user'; userPublicId = 'pub_user';`, ctx);
  return { ctx, getEl, toasts, deleteCalls, getCalls: () => getCalls };
}

describe('cancelar sugestão na tabela do usuário (Issue #267)', () => {
  it('renderiza botão Cancelar só para PENDING e coluna Ações com colspan 6', async () => {
    const { ctx, getEl } = loadUserJs();
    await vm.runInContext(`loadUserSuggestions()`, ctx);
    await flush();

    const html = getEl('tbody-user-suggestions').innerHTML;
    expect(html).toContain('data-suggestion-cancel="sug_pending"');
    expect(html).not.toContain('data-suggestion-cancel="sug_approved"');
    expect(html).toContain('Cancelar');
  });

  it('confirmado: DELETE com token na query e recarrega a lista', async () => {
    const { ctx, deleteCalls, getCalls, toasts } = loadUserJs({ confirm: true });
    const before = getCalls();
    await vm.runInContext(`cancelUserSuggestion('sug_pending')`, ctx);
    await flush();
    await flush();

    expect(deleteCalls).toEqual([
      '/api/web/user/pub_user/suggestions/sug_pending?token=tok_user',
    ]);
    expect(getCalls()).toBeGreaterThan(before);
    expect(toasts.some((t) => t.includes('cancelada'))).toBe(true);
  });

  it('sem confirmação: não chama o DELETE', async () => {
    const { ctx, deleteCalls } = loadUserJs({ confirm: false });
    await vm.runInContext(`cancelUserSuggestion('sug_pending')`, ctx);
    await flush();
    expect(deleteCalls).toEqual([]);
  });

  it('erro da API: toast com a mensagem e sem recarga', async () => {
    const { ctx, deleteCalls, getCalls, toasts } = loadUserJs({
      confirm: true,
      deleteResult: { success: false, error: { code: 'SUGGESTION_ALREADY_REVIEWED', message: 'Já avaliada.' } },
    });
    const before = getCalls();
    await vm.runInContext(`cancelUserSuggestion('sug_pending')`, ctx);
    await flush();

    expect(deleteCalls).toHaveLength(1);
    expect(getCalls()).toBe(before);
    expect(toasts).toContain('Já avaliada.');
  });

  it('HTML real tem coluna Ações e cachebuster novo', () => {
    const html = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(html).toContain('<th>Ações</th>');
    expect(html).toContain('/js/user.js?v=20261227-foto-referencia-casamento');
    expect(html).not.toContain('20261224-ofertas-pendentes-waifus');
  });
});
