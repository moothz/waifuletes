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
    checked: false,
    href: '#',
    title: '',
    dataset: {},
    style: { setProperty: () => {} },
    children: [],
    __listeners: listeners,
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
    addEventListener: (ev: string, fn: (e: any) => void) => { (listeners[ev] ||= []).push(fn); },
    fire: (ev: string, e: any = {}) => { (listeners[ev] || []).forEach((fn) => fn(e)); },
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

function loadWaifinder() {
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
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) }),
    matchMedia: (q: string) => ({ matches: false }),
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    },
    Api: {
      escapeHtml: (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    },
    WaifinderAudio: {
      playSwipe: () => {}, playPop: () => {}, playError: () => {},
      playWishlist: () => {}, playMarry: () => {}, init: () => {},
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
  W.showToast = () => {};
  W.updateModeUI = () => {};
  W.getHistoryHideOnCd = () => false;
  W.formatCardImg = (u: string) => u;
  const deck: any = getEl('waifinder-deck');
  deck.querySelectorAll = () => [];
  deck.querySelector = () => null;
  return { W, getEl, context };
}

function seedHistory(W: any) {
  const now = Date.now();
  const mk = (id: string, name: string, baseRarity: string) => ({
    character: { id, name, baseRarity, imageUrl: '', claimCount: 0 },
    available: true,
    _expiresAtMs: now + 300_000,
  });
  const rare1 = mk('rare-1', 'Raro Um', 'RARE');
  const rare2 = mk('rare-2', 'Raro Dois', 'RARE');
  const common1 = mk('common-1', 'Comum Um', 'COMMON');
  const epic1 = mk('epic-1', 'Épico Um', 'EPIC');
  W.rollHistory = [rare1, rare2, common1, epic1];
  return { rare1, rare2, common1, epic1 };
}

describe('Waifinder — casamento em massa no histórico (feedback #195)', () => {
  it('marcar uma raridade desabilita as irmãs, dessatura a linha e realça a marcada', () => {
    const { W, getEl } = loadWaifinder();
    const { rare1, rare2, common1 } = seedHistory(W);
    expect(W.toggleBatchMarrySelection(rare1, true)).toBe(true);
    const html: string = getEl('waifinder-deck').innerHTML;
    expect(html).toContain('waifinder-history-batch-checkbox');
    expect(html).toContain('Casar c/ todos (1)');
    const rowWindow = (id: string) => { const needle = 'data-char-id=' + String.fromCharCode(34) + id + String.fromCharCode(34); return html.slice(html.indexOf(needle) - 160, html.indexOf(needle) + 900); };
    const rare1Row = rowWindow('rare-1');
    expect(rare1Row).toContain('is-selected');
    expect(rare1Row).toContain('checked');
    const rare2Row = rowWindow('rare-2');
    expect(rare2Row).toContain('is-batch-disabled');
    expect(rare2Row).toContain('disabled');
    const commonRow = rowWindow('common-1');
    expect(commonRow).not.toContain('is-batch-disabled');
    // Segunda da mesma raridade não entra (1/raridade)
    expect(W.toggleBatchMarrySelection(rare2, true)).toBe(false);
    expect(W.getBatchMarrySelection()).toEqual([rare1]);
    // Desmarcar libera a raridade
    expect(W.toggleBatchMarrySelection(rare1, false)).toBe(true);
    expect(W.getBatchMarrySelection()).toEqual([]);
    expect(W.toggleBatchMarrySelection(common1, true)).toBe(true);
  });

  it('checkbox de raridade em cooldown fica desabilitado e não seleciona', () => {
    const { W } = loadWaifinder();
    const { rare1 } = seedHistory(W);
    W.claimCooldownEndsAt = { RARE: Date.now() + 60_000 };
    expect(W.toggleBatchMarrySelection(rare1, true)).toBe(false);
    expect(W.getBatchMarrySelection()).toEqual([]);
  });

  it('prévia lista seleção e cancelar não faz chamada nem limpa a seleção', () => {
    const { W, getEl, context } = loadWaifinder();
    const { rare1, common1 } = seedHistory(W);
    let fetchCalls = 0;
    context.fetch = async () => { fetchCalls++; return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) }; };
    expect(W.openBatchMarryPreview()).toBe(false);
    W.toggleBatchMarrySelection(rare1, true);
    W.toggleBatchMarrySelection(common1, true);
    expect(W.openBatchMarryPreview()).toBe(true);
    const body: string = getEl('waifinder-batch-marry-modal-body').innerHTML;
    expect(body).toContain('Raro Um');
    expect(body).toContain('Comum Um');
    expect(body).toContain('Raro');
    expect(body).toContain('Comum');
    const footer: string = getEl('waifinder-batch-marry-modal-footer').innerHTML;
    expect(footer).toContain('Cancelar');
    expect(footer).toContain('Confirmar casamentos');
    getEl('waifinder-batch-marry-cancel').fire('click');
    expect(fetchCalls).toBe(0);
    expect(W.getBatchMarrySelection()).toHaveLength(2);
  });

  it('validação rejeita duas seleções da mesma raridade', () => {
    const { W } = loadWaifinder();
    const { rare1, rare2 } = seedHistory(W);
    W.batchMarrySelection = [rare1, rare2];
    expect(W.validateBatchMarrySelection()).toBeNull();
    expect(W.openBatchMarryPreview()).toBe(false);
  });

  it('execução sequencial: falha parcial não aborta os demais e resumo mostra casados e falhas', async () => {
    const { W, getEl, context } = loadWaifinder();
    const { rare1, common1, epic1 } = seedHistory(W);
    const seen: string[] = [];
    const queue: any[] = [
      { ok: true, status: 200, json: async () => ({ success: true, data: { rarityCooldown: { rarity: 'RARE', cooldownSeconds: 60 } } }) },
      { ok: false, status: 400, json: async () => ({ success: false, error: { code: 'CLAIM_COOLDOWN_ACTIVE', rarity: 'COMMON', remainingSeconds: 60, message: 'Cooldown ativo' } }) },
      { ok: true, status: 200, json: async () => ({ success: true, data: {} }) },
    ];
    context.fetch = async (_url: string, opts: any) => {
      seen.push(JSON.parse(opts.body).characterId);
      return queue.shift();
    };
    W.toggleBatchMarrySelection(rare1, true);
    W.toggleBatchMarrySelection(common1, true);
    W.toggleBatchMarrySelection(epic1, true);
    expect(await W.executeBatchMarry()).toBe(true);
    expect(seen).toEqual(['rare-1', 'common-1', 'epic-1']);
    expect(rare1.available).toBe(false);
    expect(epic1.available).toBe(false);
    expect(common1.available).toBe(true);
    expect(W.getBatchMarrySelection()).toEqual([]);
    const body: string = getEl('waifinder-batch-marry-modal-body').innerHTML;
    expect(body).toContain('<b>2</b> casado(s)');
    expect(body).toContain('Raro Um');
    expect(body).toContain('Cooldown ativo');
    expect(body).toContain('Épico Um');
  });

  it('modal, barra e CSS existem com cachebuster novo', () => {
    const page = fs.readFileSync(path.join(publicDir, 'waifinder.html'), 'utf8');
    expect(page).toContain('id="modal-waifinder-batch-marry"');
    expect(page).toContain('id="waifinder-batch-marry-modal-body"');
    expect(page).toContain('/js/waifinder.js?v=20270101-historico-rank-chip');
    expect(page).toContain('/css/waifinder.css?v=20270101-historico-rank-chip');
    const css = fs.readFileSync(path.join(publicDir, 'css/waifinder.css'), 'utf8');
    expect(css).toContain('.waifinder-history-row.is-selected');
    expect(css).toContain('.waifinder-history-row.is-batch-disabled');
    expect(css).toContain('.waifinder-history-batch-bar');
    expect(css).toContain('.waifinder-history-batch-checkbox');
  });
});
