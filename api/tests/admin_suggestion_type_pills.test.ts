import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');

// Pílulas de tipo exatamente como admin.html as renderiza (data-type + rótulo).
const TYPE_PILLS: Array<{ type: string; label: string }> = [
  { type: 'all', label: 'Todos' },
  { type: 'IMAGE_REPLACE', label: 'Trocar Foto' },
  { type: 'IMAGE_ADD', label: 'Adicionar Foto' },
  { type: 'IMAGE_DELETE', label: 'Excluir Foto' },
  { type: 'MARRIAGE_PHOTO', label: '💍 Foto Casamento' },
  { type: 'REPORT_REMOVE', label: 'Denúncia/Remover' },
  { type: 'RARITY', label: 'Troca Raridade' },
  { type: 'NEW_CHARACTER', label: 'Novo Personagem' },
  { type: 'EDIT', label: 'Dados Gerais' },
];

function createMockElement(tagName = 'div', id = '') {
  const listeners: Record<string, Array<(e: any) => void>> = {};
  const classes = new Set<string>();
  const children: any[] = [];
  const el: any = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    dataset: {} as Record<string, string>,
    style: { setProperty: () => {} },
    children,
    classList: {
      add: (...c: string[]) => c.forEach((x) => classes.add(x)),
      remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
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
    dispatchEvent: (ev: any) => (listeners[ev.type] || []).forEach((fn) => fn(ev)),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
  };
  return el;
}

function createAdminEnv() {
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };

  const typePills = TYPE_PILLS.map(({ type, label }) => {
    const pill = createMockElement('button');
    pill.dataset.type = type;
    pill.textContent = label;
    return pill;
  });

  const document: any = {
    body: createMockElement('body'),
    getElementById: (id: string) => getEl(id),
    createElement: (tag: string) => createMockElement(tag),
    querySelector: (sel: string) => (sel.startsWith('#') ? getEl(sel.slice(1)) : null),
    querySelectorAll: (sel: string) => {
      if (sel === '#suggestion-type-pills .retro-pill') return typePills;
      return [];
    },
    addEventListener: () => {},
  };

  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
  };

  const windowObj: any = {
    location: { href: 'https://waifuletes.test/admin', pathname: '/admin', search: '' },
    addEventListener: () => {},
    localStorage,
    URLSearchParams,
    URL,
  };

  return { elements, getEl, document, windowObj, localStorage, typePills };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('🏷️ Pílulas de tipo + badge automático na moderação de sugestões (admin.js, Issue #182)', () => {
  it('refreshSuggestionTypeCounts pinta pills sem pendentes, anexa (N) nas com pendentes e atualiza o badge', async () => {
    const env = createAdminEnv();
    const adminJs = fs.readFileSync(path.join(publicDir, 'js/admin.js'), 'utf-8');

    // Estado do endpoint: 3 pendentes — 1 Trocar Foto, 2 Troca Raridade.
    let countsPayload = {
      total: 3,
      byType: {
        all: 3,
        IMAGE_REPLACE: 1,
        IMAGE_ADD: 0,
        IMAGE_DELETE: 0,
        MARRIAGE_PHOTO: 0,
        REPORT_REMOVE: 0,
        RARITY: 2,
        NEW_CHARACTER: 0,
        EDIT: 0,
      },
    };

    const apiCalls: string[] = [];
    const ctx = vm.createContext({
      window: env.windowObj,
      document: env.document,
      localStorage: env.localStorage,
      URLSearchParams,
      URL,
      console: { ...console, error: () => {}, warn: () => {} },
      setTimeout,
      clearTimeout,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      Api: {
        get: async (endpoint: string) => {
          apiCalls.push(endpoint);
          if (endpoint.startsWith('/api/admin/suggestions/type-counts')) {
            return { success: true, data: countsPayload };
          }
          if (endpoint.startsWith('/api/admin/suggestions?')) {
            return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
          }
          return { success: true, data: {} };
        },
        post: async () => ({ success: true, data: {} }),
        showToast: () => {},
        showConfirm: async () => true,
        showLoading: () => {},
        hideLoading: () => {},
        escapeHtml: (s: any) => String(s ?? ''),
      },
      escapeHtml: (s: any) => String(s ?? ''),
    });

    vm.runInContext(adminJs, ctx);

    await vm.runInContext('refreshSuggestionTypeCounts()', ctx);
    await flush();

    expect(apiCalls.some((u) => u.startsWith('/api/admin/suggestions/type-counts'))).toBe(true);

    const pillByType = (type: string) => env.typePills.find((p) => p.dataset.type === type);

    // Badge reflete o total de pendentes.
    expect(String(env.getEl('pending-badge').textContent)).toBe('3');

    // Pill com pendentes: rótulo base + (N), sem classe de apagamento.
    const replacePill = pillByType('IMAGE_REPLACE');
    expect(replacePill.textContent).toBe('Trocar Foto (1)');
    expect(replacePill.classList.contains('pill-dim')).toBe(false);

    const rarityPill = pillByType('RARITY');
    expect(rarityPill.textContent).toBe('Troca Raridade (2)');
    expect(rarityPill.classList.contains('pill-dim')).toBe(false);

    // Pill "Todos" mostra o total.
    expect(pillByType('all').textContent).toBe('Todos (3)');

    // Pills sem pendentes: rótulo base restaurado + classe pill-dim.
    const addPill = pillByType('IMAGE_ADD');
    expect(addPill.textContent).toBe('Adicionar Foto');
    expect(addPill.classList.contains('pill-dim')).toBe(true);

    const editPill = pillByType('EDIT');
    expect(editPill.textContent).toBe('Dados Gerais');
    expect(editPill.classList.contains('pill-dim')).toBe(true);
  });

  it('loadSuggestions atualiza badge e pílulas automaticamente após aceitar sugestões (mesmo com filtro ativo)', async () => {
    const env = createAdminEnv();
    const adminJs = fs.readFileSync(path.join(publicDir, 'js/admin.js'), 'utf-8');

    let countsPayload = {
      total: 3,
      byType: {
        all: 3,
        IMAGE_REPLACE: 1,
        IMAGE_ADD: 0,
        IMAGE_DELETE: 0,
        MARRIAGE_PHOTO: 0,
        REPORT_REMOVE: 0,
        RARITY: 2,
        NEW_CHARACTER: 0,
        EDIT: 0,
      },
    };

    const ctx = vm.createContext({
      window: env.windowObj,
      document: env.document,
      localStorage: env.localStorage,
      URLSearchParams,
      URL,
      console: { ...console, error: () => {}, warn: () => {} },
      setTimeout,
      clearTimeout,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      Api: {
        get: async (endpoint: string) => {
          if (endpoint.startsWith('/api/admin/suggestions/type-counts')) {
            return { success: true, data: countsPayload };
          }
          if (endpoint.startsWith('/api/admin/suggestions?')) {
            return { success: true, data: { data: [], total: 0, totalPages: 1, page: 1 } };
          }
          return { success: true, data: {} };
        },
        post: async () => ({ success: true, data: {} }),
        showToast: () => {},
        showConfirm: async () => true,
        showLoading: () => {},
        hideLoading: () => {},
        escapeHtml: (s: any) => String(s ?? ''),
      },
      escapeHtml: (s: any) => String(s ?? ''),
    });

    vm.runInContext(adminJs, ctx);

    // Admin está filtrando por RARITY (cenário em que o badge antigo não atualizava).
    vm.runInContext("suggestionFilterStatus = 'RARITY'; suggestionFilterType = 'RARITY';", ctx);

    await vm.runInContext('loadSuggestions()', ctx);
    await flush();
    expect(String(env.getEl('pending-badge').textContent)).toBe('3');
    expect(env.typePills.find((p) => p.dataset.type === 'RARITY').textContent).toBe('Troca Raridade (2)');

    // Simula o aceite: 1 raridade aprovada → contagens caem.
    countsPayload = {
      total: 2,
      byType: {
        all: 2,
        IMAGE_REPLACE: 1,
        IMAGE_ADD: 0,
        IMAGE_DELETE: 0,
        MARRIAGE_PHOTO: 0,
        REPORT_REMOVE: 0,
        RARITY: 1,
        NEW_CHARACTER: 0,
        EDIT: 0,
      },
    };

    // approveSuggestion/rejectSuggestion chamam loadSuggestions() ao sucesso.
    await vm.runInContext('loadSuggestions()', ctx);
    await flush();

    expect(String(env.getEl('pending-badge').textContent)).toBe('2');
    expect(env.typePills.find((p) => p.dataset.type === 'RARITY').textContent).toBe('Troca Raridade (1)');
    expect(env.typePills.find((p) => p.dataset.type === 'IMAGE_ADD').classList.contains('pill-dim')).toBe(true);
  });
});