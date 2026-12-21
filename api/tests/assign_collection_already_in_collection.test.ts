import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// submitAssignCollection (modal "mover para coleção") deve exibir o erro
// 409 ALREADY_IN_COLLECTION da API ao usuário e NÃO fechar o modal como
// sucesso (feedback #113 / PR #226).

const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set<string>();
  const children: any[] = [];
  return {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    href: '',
    src: '',
    alt: '',
    disabled: false,
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: { setProperty: () => {} },
    className: '',
    children,
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      contains: (c: string) => classes.has(c),
    },
    appendChild: (c: any) => {
      children.push(c);
      return c;
    },
    replaceChildren: (...nodes: any[]) => {
      children.length = 0;
      nodes.forEach((n) => children.push(n));
    },
    append: (...nodes: any[]) => nodes.forEach((n) => children.push(n)),
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    select: () => {},
    isConnected: true,
  };
}

function loadHarness(postResponse: any) {
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const document: any = {
    body: createMockElement('body'),
    cookie: '',
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => createMockElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
  };
  const toasts: Array<{ message: string; icon: string }> = [];
  const closed: string[] = [];
  const postCalls: Array<{ url: string; data: any }> = [];

  const ctx = vm.createContext({
    window: {
      location: { origin: 'https://waifuletes.test', pathname: '/user/pub_test', search: '', hash: '' },
      localStorage,
      history: { replaceState: () => {} },
      addEventListener: () => {},
      requestAnimationFrame: (cb: () => void) => cb(),
    },
    document,
    localStorage,
    history: { replaceState: () => {} },
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URL,
    URLSearchParams,
    console,
    requestAnimationFrame: (cb: () => void) => cb(),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    __toasts: toasts,
    __closed: closed,
    Api: {
      post: async (url: string, data: any) => {
        postCalls.push({ url, data });
        return postResponse;
      },
      delete: async () => postResponse,
      showToast: (message: string, icon = '✨') => toasts.push({ message, icon }),
      showLoading: () => {},
      hideLoading: () => {},
      escapeHtml: (s: string) => String(s),
      get: async () => ({ success: true, data: {} }),
      put: async () => ({ success: true }),
      patch: async () => ({ success: true }),
    },
  });

  vm.runInContext(fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8'), ctx);
  vm.runInContext(
    `userPublicId = 'pub_test'; userSessionToken = 'tok_test'; currentAssignCharId = 'char_1';
     closeModal = (id) => { __closed.push(id); };
     loadUserData = () => { globalThis.__loadedCount = (globalThis.__loadedCount || 0) + 1; };`,
    ctx,
  );

  getEl('assign-col-select').value = 'col_1';
  return {
    ctx,
    getEl,
    toasts,
    closed,
    postCalls,
    get loaded() {
      return (ctx as any).__loadedCount || 0;
    },
  };
}

describe('submitAssignCollection — erro 409 ALREADY_IN_COLLECTION (feedback #113)', () => {
  it('exibe error.message da API, mantém o modal aberto e não recarrega', async () => {
    const h = loadHarness({
      success: false,
      error: { code: 'ALREADY_IN_COLLECTION', message: 'Rem já está nesta coleção ("Isekai").' },
    });
    const btn = h.getEl('btn-submit-assign-collection');
    await h.ctx.submitAssignCollection();

    expect(h.postCalls).toHaveLength(1);
    expect(h.postCalls[0].url).toContain('/api/web/user/pub_test/collections/col_1/characters');
    expect(h.toasts).toContainEqual({
      message: 'Rem já está nesta coleção ("Isekai").',
      icon: '❌',
    });
    expect(h.closed).not.toContain('modal-assign-collection');
    expect(h.loaded).toBe(0);
    expect(btn.disabled).toBe(false);
  });

  it('usa message de nível superior quando não há error.message', async () => {
    const h = loadHarness({
      success: false,
      message: 'Esta waifu já está nesta coleção.',
    });
    await h.ctx.submitAssignCollection();

    expect(h.toasts).toContainEqual({ message: 'Esta waifu já está nesta coleção.', icon: '❌' });
    expect(h.closed).not.toContain('modal-assign-collection');
    expect(h.loaded).toBe(0);
  });

  it('sucesso fecha o modal e recarrega (sanidade do caminho feliz)', async () => {
    const h = loadHarness({ success: true, data: { message: 'Coleção atualizada com sucesso!' } });
    await h.ctx.submitAssignCollection();

    expect(h.toasts).toContainEqual({ message: 'Coleção atualizada com sucesso!', icon: '📁' });
    expect(h.closed).toContain('modal-assign-collection');
    expect(h.loaded).toBe(1);
  });
});
