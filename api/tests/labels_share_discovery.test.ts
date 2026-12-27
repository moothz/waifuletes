import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Feedback #162 (issue #279): etiqueta com olho desligado não dá acesso ao
// harém privado, mas nada avisava ao atribuir nem mostrava quem realmente
// tem acesso. O front (user.js) agora avisa ao atribuir etiqueta sem
// compartilhamento, conta visualizadores com/sem acesso por etiqueta e
// marca cada atribuição com 👁️/🚫. O gate no backend não muda: a
// resposta de labels já traz canViewPrivateHarem por etiqueta/atribuição.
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
      children.length = 0;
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

const flush = () => new Promise((r) => setTimeout(r, 0));

function loadUserJs(labelsData: any, assignLabel: any) {
  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const store = new Map<string, string>();
  const toasts: any[] = [];
  const document: any = {
    body: createMockElement('body'),
    cookie: '',
    getElementById: (id: string) => {
      const el = getEl(id);
      // Abas fora de vista: refreshLabelBadgeViews não deve recarregar mercado/catálogo
      if (id === 'tab-catalog' || id === 'tab-market') el.classList.add('hidden');
      return el;
    },
    createElement: (tag: string) => createMockElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const windowObj: any = {
    location: { origin: 'https://waifuletes.test', pathname: '/user/pub_user', search: '', hash: '' },
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
    },
    history: { replaceState: () => {} },
    addEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => cb(),
  };
  const ctx = vm.createContext({
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    history: windowObj.history,
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URL,
    URLSearchParams,
    CSS: { escape: (s: string) => s },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    requestAnimationFrame: (cb: () => void) => cb(),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Api: {
      get: async (url: string) => {
        if (url.includes('/labels')) return { success: true, data: labelsData };
        return { success: true, data: [] };
      },
      post: async (_url: string, payload: any) => ({
        success: true,
        data: { labelId: payload.labelId, targetPublicId: payload.targetPublicId, label: assignLabel },
      }),
      patch: async () => ({ success: true, data: {} }),
      delete: async () => ({ success: true }),
      put: async () => ({ success: true }),
      showToast: (...args: any[]) => toasts.push(args),
      showConfirm: async () => true,
      showAlert: () => {},
      showLoading: () => {},
      hideLoading: () => {},
      escapeHtml: (s: string) => String(s),
      formatMarriedAt: () => '',
      getShareUrl: () => '',
      copyToClipboard: () => {},
      uploadWithProgress: async () => ({}),
      compressImageFile: async (f: any) => f,
    },
  });
  vm.runInContext(userJs, ctx);
  vm.runInContext(`userSessionToken = 'tok_user'; userPublicId = 'pub_user';`, ctx);
  return { ctx, getEl, toasts };
}

const LABEL_ON = { id: 'lbl_on', name: 'VIP', color: '#22c55e', canViewPrivateHarem: true, createdAt: '2026-01-01' };
const LABEL_OFF = { id: 'lbl_off', name: 'Coleção', color: '#334455', canViewPrivateHarem: false, createdAt: '2026-01-01' };

const DATA = {
  labels: [LABEL_ON, LABEL_OFF],
  assignments: [
    { labelId: 'lbl_on', targetPublicId: 'pub_b', targetName: 'Jogador B', targetHaremCount: 3, label: LABEL_ON },
    { labelId: 'lbl_off', targetPublicId: 'pub_c', targetName: 'Jogador C', targetHaremCount: 1, label: LABEL_OFF },
    { labelId: 'lbl_off', targetPublicId: 'pub_d', targetName: 'Jogador D', targetHaremCount: 0, label: LABEL_OFF },
  ],
};

describe('Etiquetas: aviso e contagem de acesso compartilhado (feedback #162)', () => {
  it('conta visualizadores com acesso e sem acesso por etiqueta', async () => {
    const { ctx, getEl } = loadUserJs(DATA, LABEL_OFF);
    vm.runInContext(`userLabelsCache = ${JSON.stringify(DATA)}; renderUserLabels();`, ctx);
    const html = getEl('labels-list').innerHTML;
    expect(html).toContain('👁️ 1 com acesso');
    expect(html).toContain('🚫 2 sem acesso');
  });

  it('marca cada atribuição com acesso real (👁️) ou sem acesso (🚫)', async () => {
    const { ctx, getEl } = loadUserJs(DATA, LABEL_OFF);
    vm.runInContext(`userLabelsCache = ${JSON.stringify(DATA)}; renderUserLabels();`, ctx);
    const html = getEl('labels-assigned-list').innerHTML;
    expect(html).toContain('Jogador B');
    expect(html).toContain('Vê seu harém privado');
    expect(html).toContain('Jogador C');
    expect(html).toContain('Não vê seu harém privado');
    // 1 indicador de acesso e 2 de sem acesso
    expect(html.split('labels-access-indicator is-on').length - 1).toBe(1);
    expect(html.split('labels-access-indicator is-off').length - 1).toBe(2);
  });

  it('avisa ao atribuir etiqueta com olho desligado, sem bloquear', async () => {
    const { ctx, toasts } = loadUserJs(DATA, LABEL_OFF);
    await vm.runInContext(`applyLabelToUser('pub_e', 'lbl_off')`, ctx);
    await flush();
    expect(toasts).toHaveLength(1);
    expect(toasts[0][0]).toContain('não compartilha');
    expect(toasts[0][0]).toContain('Ligue o olho');
    expect(toasts[0][0]).not.toBe('Etiqueta aplicada!');
  });

  it('atribuir etiqueta com olho ligado mantém o sucesso normal', async () => {
    const { ctx, toasts } = loadUserJs(DATA, LABEL_ON);
    await vm.runInContext(`applyLabelToUser('pub_e', 'lbl_on')`, ctx);
    await flush();
    expect(toasts).toEqual([['Etiqueta aplicada!', '🏷️']]);
  });

  it('bump de cachebuster do user.js e do chat.css no user.html', () => {
    const html = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(html).toContain('/js/user.js?v=20261227-etiquetas-acesso');
    expect(html).toContain('/css/chat.css?v=20261227-etiquetas-acesso');
  });
});
