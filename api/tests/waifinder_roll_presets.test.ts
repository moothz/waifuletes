import { describe, it, expect, vi, afterEach } from 'vitest';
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
    addEventListener: (ev: string, fn: (e: any) => void) => {
      (listeners[ev] ||= []).push(fn);
    },
    fire: (ev: string, e: any = {}) => {
      (listeners[ev] || []).forEach((fn) => fn(e));
    },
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

function loadWaifinder(initialStore: Record<string, string> = {}, coarse = false) {
  const elements = new Map<string, any>();
  const getEl = (id: string) => {
    if (!elements.has(id)) elements.set(id, createMockElement('div', id));
    return elements.get(id);
  };
  const store = new Map<string, string>(Object.entries(initialStore));
  const context: any = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    URLSearchParams,
    fetch: async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }),
    matchMedia: (q: string) => ({ matches: q.includes('coarse') ? coarse : false }),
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
  return { W, getEl, store, context };
}

describe('Waifinder — presets de roll x1/x3/x6/x9 (feedback #117)', () => {
  afterEach(() => vi.useRealTimers());

  it('preset inválido volta para 1x e preset salvo é restaurado', () => {
    expect(loadWaifinder({ waifinder_roll_preset: '7' }).W.loadRollPreset()).toBe(1);
    expect(loadWaifinder({ waifinder_roll_preset: 'x9' }).W.loadRollPreset()).toBe(1);
    expect(loadWaifinder({ waifinder_roll_preset: '9' }).W.loadRollPreset()).toBe(9);
    expect(loadWaifinder().W.loadRollPreset()).toBe(1);
  });

  it('selectRollPreset aceita só 1/3/6/9 e persiste a escolha', () => {
    const { W, store } = loadWaifinder();
    expect(W.selectRollPreset(3)).toBe(true);
    expect(W.rollPreset).toBe(3);
    expect(store.get('waifinder_roll_preset')).toBe('3');
    expect(W.selectRollPreset(4)).toBe(false);
    expect(W.selectRollPreset('x6')).toBe(false);
    expect(W.rollPreset).toBe(3);
  });

  it('botão em Rollando mostra dado + badge Nx na parte inferior', () => {
    const { W, getEl } = loadWaifinder();
    W.rollPreset = 6;
    W.updateModeUI();
    const btn = getEl('btn-action-pass');
    expect(btn.innerHTML).toContain('fa-dice');
    expect(btn.innerHTML).toContain('class="roll-preset-badge"');
    expect(btn.innerHTML).toContain('6x');
    expect(getEl('roll-button-wrap').classList.contains('is-roll-dice')).toBe(true);
  });

  it('getEffectiveRollCount limita o preset ao saldo conhecido', () => {
    const { W } = loadWaifinder();
    W.rollPreset = 9;
    expect(W.getEffectiveRollCount()).toBe(9);
    W.rollsInfo = { availableRolls: 2 };
    expect(W.getEffectiveRollCount()).toBe(2);
    W.rollsInfo = { availableRolls: 0 };
    expect(W.getEffectiveRollCount()).toBe(0);
  });

  it('performRollBatch faz N rolls sequenciais e para no primeiro erro', async () => {
    const { W } = loadWaifinder();
    W.rollPreset = 3;
    W.rollsInfo = { availableRolls: 9 };
    let calls = 0;
    W.performRealRoll = async () => { calls++; W.rollsInfo.availableRolls--; return true; };
    expect(await W.performRollBatch('left')).toBe(true);
    expect(calls).toBe(3);

    calls = 0;
    W.performRealRoll = async () => { calls++; return calls < 2; };
    expect(await W.performRollBatch('left')).toBe(true);
    expect(calls).toBe(2); // 1 sucesso + 1 falha, sem tentar o 3º
  });

  it('performRollBatch respeita o saldo: x9 com 2 rolls faz só 2', async () => {
    const { W } = loadWaifinder();
    W.rollPreset = 9;
    W.rollsInfo = { availableRolls: 2 };
    let calls = 0;
    W.performRealRoll = async () => { calls++; W.rollsInfo.availableRolls--; return true; };
    await W.performRollBatch('left');
    expect(calls).toBe(2);
  });

  it('mobile: duplo toque abre o menu sem rolar; toque simples rola após o atraso', () => {
    vi.useFakeTimers();
    const { W, getEl } = loadWaifinder({}, true);
    let batches = 0;
    W.performRollBatch = () => { batches++; return true; };
    W.setupRollButton();
    const btn = getEl('btn-action-pass');

    btn.fire('click');
    expect(batches).toBe(0);
    expect(W._pendingRollTimer).not.toBeNull();
    btn.fire('click'); // segundo toque dentro da janela
    expect(W._rollMenuOpen).toBe(true);
    expect(W._pendingRollTimer).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(batches).toBe(0);

    btn.fire('click');
    vi.advanceTimersByTime(320);
    expect(batches).toBe(1);
  });

  it('mobile: segurar por 1 segundo sobe o menu', () => {
    vi.useFakeTimers();
    const { W, getEl } = loadWaifinder({}, true);
    W.setupRollButton();
    const btn = getEl('btn-action-pass');
    btn.fire('pointerdown');
    vi.advanceTimersByTime(999);
    expect(W._rollMenuOpen).toBe(false);
    vi.advanceTimersByTime(1);
    expect(W._rollMenuOpen).toBe(true);
    btn.fire('click'); // clique do long-press não rola
    expect(W._longPressFired).toBe(false);
  });

  // --- Retry de 429 ROLL_IN_PROGRESS (feedback #126/#128) ---

  function stubRealRollSurface(W: any) {
    W.ROLL_IN_PROGRESS_RETRY_DELAY_MS = 0;
    W.rollsInfo = { availableRolls: 9 };
    W.rollHistory = [];
    W.updateRollsDisplay = () => {};
    W.setClaimCooldown = () => {};
    W.pruneExpiredRollHistory = () => {};
    W.saveRollHistory = () => {};
    W.renderRolledCard = () => {};
    W.renderRollingReadyState = () => {};
    W.updateModeUI = () => {};
  }

  function queueFetch(context: any, responses: Array<{ status: number; body: any }>) {
    let calls = 0;
    context.fetch = async () => {
      const r = responses[Math.min(calls, responses.length - 1)];
      calls++;
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
    };
    return () => calls;
  }

  const successBody = { success: true, data: { character: { id: 'c1', name: 'Teste' }, claimLockSeconds: 300 } };
  const lock429 = { status: 429, body: { success: false, error: { code: 'ROLL_IN_PROGRESS', message: 'Aguarde um instante antes de realizar outro roll.' } } };

  it('performRealRoll faz retry no 429 ROLL_IN_PROGRESS e completa no sucesso seguinte', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    const calls = queueFetch(context, [lock429, { status: 200, body: successBody }]);
    await expect(W.performRealRoll('left')).resolves.toBe(true);
    expect(calls()).toBe(2);
    expect(W.isRolling).toBe(false);
  });

  it('performRealRoll desiste após MAX_RETRIES tentativas de 429', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    const calls = queueFetch(context, [lock429]);
    await expect(W.performRealRoll('left')).resolves.toBe(false);
    expect(calls()).toBe(1 + W.ROLL_IN_PROGRESS_MAX_RETRIES);
    expect(W.isRolling).toBe(false);
  });

  it('performRealRoll NÃO faz retry em erro não-transitório (400)', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    const calls = queueFetch(context, [
      { status: 400, body: { success: false, error: { code: 'COOLDOWN_ACTIVE', message: 'acabou' } } },
    ]);
    await expect(W.performRealRoll('left')).resolves.toBe(false);
    expect(calls()).toBe(1);
  });

  it('performRealRoll NÃO faz retry em 429 sem código ROLL_IN_PROGRESS', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    const calls = queueFetch(context, [
      { status: 429, body: { success: false, error: { code: 'RATE_LIMITED', message: 'muitos' } } },
    ]);
    await expect(W.performRealRoll('left')).resolves.toBe(false);
    expect(calls()).toBe(1);
  });

  it('batch x3 completa mesmo com 429 no 2º roll (regressão #126)', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    W.rollPreset = 3;
    const calls = queueFetch(context, [
      { status: 200, body: successBody }, lock429,
      { status: 200, body: successBody }, { status: 200, body: successBody },
    ]);
    await expect(W.performRollBatch('left')).resolves.toBe(true);
    expect(calls()).toBe(4); // 3 rolls + 1 retry do 429, sem abortar o lote
  });

  // --- Piso/retry do lote (feedback #159) ---
  it('retry do 429 usa backoff acima do piso de 150ms do servidor (200ms)', () => {
    const { W } = loadWaifinder();
    expect(W.ROLL_IN_PROGRESS_RETRY_DELAY_MS).toBe(200);
    expect(W.ROLL_IN_PROGRESS_RETRY_DELAY_MS).toBeGreaterThan(150);
  });

  it('performRealRoll registra lastRollTiming separando fetch de retries', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    queueFetch(context, [lock429, { status: 200, body: successBody }]);
    await expect(W.performRealRoll('left')).resolves.toBe(true);
    expect(W.lastRollTiming).toMatchObject({ retries: 1 });
    expect(W.lastRollTiming.fetchMs).toBeGreaterThanOrEqual(0);
    expect(W.lastRollTiming.totalMs).toBeGreaterThanOrEqual(W.lastRollTiming.fetchMs);
  });

  it('performRollBatch registra lastBatchTiming com count e média', async () => {
    const { W, context } = loadWaifinder();
    stubRealRollSurface(W);
    W.rollPreset = 3;
    queueFetch(context, [
      { status: 200, body: successBody }, { status: 200, body: successBody },
      { status: 200, body: successBody },
    ]);
    await expect(W.performRollBatch('left')).resolves.toBe(true);
    expect(W.lastBatchTiming.count).toBe(3);
    expect(W.lastBatchTiming.totalMs).toBeGreaterThanOrEqual(0);
    expect(W.lastBatchTiming.avgMs).toBeGreaterThanOrEqual(0);
    expect(W.lastBatchTiming.lastRoll).toBe(W.lastRollTiming);
  });

  // --- Preservação do histórico em lotes x9 (feedback #146) ---
  // O servidor mantém um lock Redis por personagem; o sumiço era do registro
  // do cliente. Estes testes NÃO stubam pruneExpiredRollHistory/saveRollHistory:
  // a preservação precisa valer no caminho real de performRealRoll.

  function rollBody(id: string, opts: Record<string, any> = {}) {
    return {
      success: true,
      data: {
        character: {
          id,
          name: `Personagem ${id}`,
          series: 'Série',
          baseRarity: opts.baseRarity || 'COMMON',
          rarity: opts.baseRarity || 'COMMON',
          isMythic: Boolean(opts.isMythic),
          gender: 'FEMALE',
          imageUrl: '',
          imageUrls: [],
        },
        isMythic: Boolean(opts.isMythic),
        instantMarriage: Boolean(opts.instantMarriage),
        available: opts.available !== undefined ? opts.available : true,
        owner: opts.owner || null,
        claimLockSeconds: 300,
        claimCooldowns: {},
        rolls: { availableRolls: 99, maxRolls: 9 },
      },
    };
  }

  function stubRollSurfaceRealHistory(W: any) {
    W.rollsInfo = { availableRolls: 99 };
    W.rollHistory = [];
    W.updateRollsDisplay = () => {};
    W.setClaimCooldown = () => {};
    W.renderRolledCard = () => {};
    W.renderRollingReadyState = () => {};
    W.updateModeUI = () => {};
  }

  it('lote x9 preserva todas as ocorrências livres (livres/casado/repetido/mítico/instantâneo)', async () => {
    const { W, context, store } = loadWaifinder();
    stubRollSurfaceRealHistory(W);
    W.rollPreset = 9;
    const seq = [
      { status: 200, body: rollBody('c-free-1') },
      { status: 200, body: rollBody('c-claimed', { available: false, owner: { name: 'Outro jogador' } }) },
      { status: 200, body: rollBody('c-free-2', { baseRarity: 'RARE' }) },
      { status: 200, body: rollBody('c-free-1') }, // repetido no lote
      { status: 200, body: rollBody('c-free-3', { baseRarity: 'EPIC' }) },
      { status: 200, body: rollBody('c-mythic', { isMythic: true, baseRarity: 'MYTHIC' }) },
      { status: 200, body: rollBody('c-instant', { instantMarriage: true, available: false }) },
      { status: 200, body: rollBody('c-free-4', { baseRarity: 'LEGENDARY' }) },
      { status: 200, body: rollBody('c-free-5') },
    ];
    queueFetch(context, seq);

    expect(await W.performRollBatch('left')).toBe(true);

    // Nenhuma ocorrência válida foi deduplicada/apagada
    expect(W.rollHistory.map((e: any) => e.character.id)).toEqual([
      'c-free-1', 'c-claimed', 'c-free-2', 'c-free-1', 'c-free-3',
      'c-mythic', 'c-instant', 'c-free-4', 'c-free-5',
    ]);
    // Histórico casável: só os livres (6, incluindo as duas ocorrências de c-free-1)
    const marriable = W.getMarriableHistory();
    expect(marriable.map((e: any) => e.character.id).sort()).toEqual([
      'c-free-1', 'c-free-1', 'c-free-2', 'c-free-3', 'c-free-4', 'c-free-5',
    ]);
    // Cooldown de raridade NÃO esconde janela válida no registro casável
    W.claimCooldownEndsAt = { COMMON: Date.now() + 60_000, RARE: Date.now() + 60_000, EPIC: Date.now() + 60_000, LEGENDARY: Date.now() + 60_000 };
    expect(W.getMarriableHistory()).toHaveLength(6);
    // Persistido no localStorage com todas as ocorrências
    const persisted = JSON.parse(store.get(W.getRollHistoryStorageKey())!);
    expect(persisted).toHaveLength(9);
    expect(persisted.filter((e: any) => e.character.id === 'c-free-1')).toHaveLength(2);
  });

  it('openHistoryEntry abre a ocorrência válida mais recente de um personagem repetido', async () => {
    const { W, context } = loadWaifinder();
    stubRollSurfaceRealHistory(W);
    queueFetch(context, [
      { status: 200, body: rollBody('c-free-1') },
      { status: 200, body: rollBody('c-free-2') },
      { status: 200, body: rollBody('c-free-1') },
    ]);
    await W.performRealRoll('left');
    await W.performRealRoll('left');
    await W.performRealRoll('left');

    W.openHistoryEntry('c-free-1');
    expect(W.activeRoll).toBe(W.rollHistory[2]);
    expect(W.rollHistoryIndex).toBe(2);
  });

  it('casar um personagem repetido remove todas as ocorrências dele do histórico casável', async () => {
    const { W, context } = loadWaifinder();
    stubRollSurfaceRealHistory(W);
    W.showMarrySuccessModal = () => {};
    W.userData = { name: 'Jogador' };
    queueFetch(context, [
      { status: 200, body: rollBody('c-free-1') },
      { status: 200, body: rollBody('c-free-2') },
      { status: 200, body: rollBody('c-free-1') },
      { status: 200, body: { success: true, data: { character: { id: 'c-free-1', name: 'Personagem c-free-1' } } } },
    ]);
    await W.performRealRoll('left');
    await W.performRealRoll('left');
    await W.performRealRoll('left');
    expect(W.getMarriableHistory().filter((e: any) => e.character.id === 'c-free-1')).toHaveLength(2);

    W.mode = 'ROLLING';
    await W.performMarry();

    expect(W.getMarriableHistory().map((e: any) => e.character.id)).toEqual(['c-free-2']);
  });

  it('pruneExpiredRollHistory mantém mais de 30 entradas ainda dentro da janela', () => {
    const { W } = loadWaifinder();
    const now = Date.now();
    W.rollHistory = Array.from({ length: 35 }, (_, i) => ({
      character: { id: `c-${i}` },
      _expiresAtMs: now + 300_000,
    }));
    W.activeRoll = null;
    W.pruneExpiredRollHistory();
    expect(W.rollHistory).toHaveLength(35);
  });

  it('HTML tem wrapper + menu x1/x3/x6/x9 e CSS sobe o menu (hover desktop)', () => {
    const html = fs.readFileSync(path.join(publicDir, 'waifinder.html'), 'utf8');
    expect(html).toContain('id="roll-button-wrap"');
    expect(html).toContain('id="roll-preset-menu"');
    for (const n of [1, 3, 6, 9]) expect(html).toContain(`data-roll-preset="${n}"`);
    expect(html).toContain('?v=20270101-historico-rank-chip');
    const css = fs.readFileSync(path.join(publicDir, 'css/waifinder.css'), 'utf8');
    expect(css).toContain('.roll-preset-menu');
    expect(css).toContain('bottom: calc(100% + 10px)');
    expect(css).toContain('@media (hover: hover) and (pointer: fine)');
    expect(css).toContain('.roll-button-wrap.is-menu-open .roll-preset-menu');
    expect(css).toContain('.roll-preset-badge');
  });

  // feedback #148: re-render por expiração não pode devolver a lista ao topo
  it('renderRollHistoryList preserva a linha visível ao re-renderizar após expiração no topo', () => {
    const { W, getEl } = loadWaifinder();
    const makeRow = (id: string, top: number) => ({
      getAttribute: (k: string) => (k === 'data-char-id' ? id : null),
      getBoundingClientRect: () => ({ top, bottom: top + 40, left: 0, right: 0, width: 0, height: 40 }),
    });
    // Lista anterior: rolada 200px; a primeira linha totalmente visível é c-5 (top == topo do container)
    const prevRows = Array.from({ length: 10 }, (_, i) => makeRow(`c-${i}`, 100 + i * 40 - 200));
    const prevList: any = {
      scrollTop: 200, scrollHeight: 1000, clientHeight: 300,
      getBoundingClientRect: () => ({ top: 100, bottom: 400, left: 0, right: 0, width: 0, height: 300 }),
      querySelectorAll: () => prevRows,
    };
    // Lista nova: c-0 expirou e saiu; c-5 agora é a 5ª linha (j=4), scrollTop zerado pelo innerHTML
    const nextRows = Array.from({ length: 9 }, (_, j) => makeRow(`c-${j + 1}`, 100 + j * 40));
    const nextList: any = {
      scrollTop: 0, scrollHeight: 960, clientHeight: 300,
      getBoundingClientRect: () => ({ top: 100, bottom: 400, left: 0, right: 0, width: 0, height: 300 }),
      querySelectorAll: () => nextRows,
    };
    const deck: any = getEl('waifinder-deck');
    let phase: 'before' | 'after' = 'before';
    Object.defineProperty(deck, 'innerHTML', {
      get: () => '',
      set: () => { phase = 'after'; },
      configurable: true,
    });
    deck.querySelector = (sel: string) => (sel === '.waifinder-history-list' ? (phase === 'before' ? prevList : nextList) : null);
    deck.querySelectorAll = () => [];

    let entries = Array.from({ length: 10 }, (_, i) => ({
      character: { id: `c-${i}`, name: `C${i}`, baseRarity: 'COMMON', imageUrl: '' },
      _expiresAtMs: Date.now() + 300_000,
    }));
    W.getMarriableHistory = () => entries;
    W.getHistoryHideOnCd = () => false;
    W.claimCooldownText = () => '';
    W.formatCardImg = (u: string) => u;
    W.activeRoll = null;

    W.renderRollHistoryList({ animate: false });
    // c-5 deve voltar ao mesmo lugar visual: scrollTop = 4 * 40 = 160 (não 200 nem 0)
    expect(nextList.scrollTop).toBe(160);
  });

  // feedback #160: histórico ordenado por raridade, desempate por expiração
  it('getMarriableHistory ordena por raridade desc e expiração asc dentro da raridade', () => {
    const { W } = loadWaifinder();
    const now = Date.now();
    const entry = (id: string, baseRarity: string, expiresIn: number) => ({
      character: { id, name: id, baseRarity, imageUrl: '' },
      available: true,
      _expiresAtMs: now + expiresIn,
    });
    W.rollHistory = [
      entry('c-common-early', 'COMMON', 60_000),
      entry('c-epic-late', 'EPIC', 240_000),
      entry('c-legendary-late', 'LEGENDARY', 280_000),
      entry('c-rare', 'RARE', 30_000),
      entry('c-epic-early', 'EPIC', 120_000),
      entry('c-uncommon', 'UNCOMMON', 10_000),
      entry('c-unknown', 'DESCONHECIDA', 20_000), // peso de COMMON
    ];
    expect(W.getMarriableHistory().map((e: any) => e.character.id)).toEqual([
      'c-legendary-late', 'c-epic-early', 'c-epic-late', 'c-rare',
      'c-uncommon', 'c-unknown', 'c-common-early',
    ]);
  });

  // feedback #203: dentro da mesma raridade, desempate por rank ascendente (menor = mais popular);
  // rank nulo/ausente por último; expiração só como último critério.
  it('getMarriableHistory desempata mesma raridade por rank asc e mostra chip de rank', () => {
    const { W, getEl } = loadWaifinder();
    const now = Date.now();
    const entry = (id: string, rank: number | null, expiresIn: number) => ({
      character: { id, name: id, baseRarity: 'EPIC', imageUrl: '', ...(rank !== null ? { rank } : {}) },
      available: true,
      _expiresAtMs: now + expiresIn,
    });
    // Inserção fora de ordem; o rank 82000 expira primeiro e o sem-rank expira mais cedo que todos.
    W.rollHistory = [
      entry('c-epic-82000', 82000, 60_000),
      entry('c-epic-norank', null, 10_000),
      entry('c-epic-75000', 75000, 240_000),
      entry('c-epic-3000', 3000, 120_000),
    ];
    expect(W.getMarriableHistory().map((e: any) => e.character.id)).toEqual([
      'c-epic-3000', 'c-epic-75000', 'c-epic-82000', 'c-epic-norank',
    ]);

    W.getHistoryHideOnCd = () => false;
    W.claimCooldownText = () => '';
    W.formatCardImg = (u: string) => u;
    W.activeRoll = null;
    const deck: any = getEl('waifinder-deck');
    deck.querySelectorAll = () => [];
    deck.querySelector = () => null;
    W.renderRollHistoryList({ animate: false });
    const html: string = deck.innerHTML;
    expect(html.indexOf('data-char-id="c-epic-3000"')).toBeLessThan(html.indexOf('data-char-id="c-epic-75000"'));
    expect(html.indexOf('data-char-id="c-epic-75000"')).toBeLessThan(html.indexOf('data-char-id="c-epic-82000"'));
    expect(html).toContain('>#3000<');
    expect(html).toContain('>#82000<');
    expect(html).not.toContain('🏅 rank');
    // Badge de rank fica abaixo da raridade, em sua própria linha (.waifinder-history-badges)
    const row3000 = html.slice(html.indexOf('data-char-id="c-epic-3000"'), html.indexOf('data-char-id="c-epic-75000"'));
    expect(row3000.indexOf('waifinder-history-rarity')).toBeLessThan(row3000.indexOf('waifinder-history-badges'));
    expect(row3000.indexOf('waifinder-history-badges')).toBeLessThan(row3000.indexOf('waifinder-history-rank'));
    const norankRow = html.slice(html.indexOf('data-char-id="c-epic-norank"'));
    expect(norankRow).not.toContain('waifinder-history-rank');
    expect(norankRow).not.toContain('waifinder-history-badges');

    // feedback #210: chips de rank/wishlist ficam em linha dedicada abaixo da raridade e não esticam
    const css = fs.readFileSync(path.join(publicDir, 'css/waifinder.css'), 'utf8');
    const metaRule = css.slice(css.indexOf('.waifinder-history-meta {'), css.indexOf('.waifinder-history-badges'));
    expect(metaRule).toContain('flex-wrap: wrap');
    expect(metaRule).toContain('align-items: center');
    const badgesRule = css.slice(css.indexOf('.waifinder-history-badges {'), css.indexOf('.waifinder-history-cd'));
    expect(badgesRule).toContain('display: flex');
    expect(badgesRule).toContain('flex-wrap: wrap');
    expect(badgesRule).toContain('align-items: center');
    for (const cls of ['.waifinder-history-rank', '.waifinder-history-wishlist']) {
      const rule = css.slice(css.indexOf(cls + ' {'), css.indexOf('}', css.indexOf(cls + ' {')));
      expect(rule).toContain('align-self: center');
      expect(rule).toContain('flex-shrink: 0');
      expect(rule).toContain('height: 20px');
      expect(rule).toContain('min-height: 20px');
      expect(rule).toContain('box-sizing: border-box');
      expect(rule).toContain('line-height: 1');
    }
    const page = fs.readFileSync(path.join(publicDir, 'waifinder.html'), 'utf8');
    expect(page).toContain('/css/waifinder.css?v=20270101-historico-rank-chip');
    expect(page).toContain('/js/waifinder.js?v=20270101-historico-rank-chip');
  });

  it('renderRollHistoryList marca is-epic/is-legendary e CSS tem glow dourado', () => {
    const { W, getEl } = loadWaifinder();
    const now = Date.now();
    const entry = (id: string, baseRarity: string) => ({
      character: { id, name: id, baseRarity, imageUrl: '' },
      available: true,
      _expiresAtMs: now + 300_000,
    });
    W.rollHistory = [entry('c-common', 'COMMON'), entry('c-epic', 'EPIC'), entry('c-legendary', 'LEGENDARY')];
    W.getHistoryHideOnCd = () => false;
    W.claimCooldownText = () => '';
    W.formatCardImg = (u: string) => u;
    W.activeRoll = null;
    const deck: any = getEl('waifinder-deck');
    deck.querySelectorAll = () => [];
    deck.querySelector = () => null;

    W.renderRollHistoryList({ animate: false });
    const html: string = deck.innerHTML;
    // Ordem no HTML renderizado segue a raridade, não a ordem de inserção
    expect(html.indexOf('data-char-id="c-legendary"')).toBeLessThan(html.indexOf('data-char-id="c-epic"'));
    expect(html.indexOf('data-char-id="c-epic"')).toBeLessThan(html.indexOf('data-char-id="c-common"'));
    const legendaryRow = html.slice(html.indexOf('data-char-id="c-legendary"') - 120, html.indexOf('data-char-id="c-legendary"'));
    const epicRow = html.slice(html.indexOf('data-char-id="c-epic"') - 120, html.indexOf('data-char-id="c-epic"'));
    const commonRow = html.slice(html.indexOf('data-char-id="c-common"') - 120, html.indexOf('data-char-id="c-common"'));
    expect(legendaryRow).toContain('is-legendary');
    expect(epicRow).toContain('is-epic');
    expect(commonRow).not.toContain('is-epic');
    expect(commonRow).not.toContain('is-legendary');

    const css = fs.readFileSync(path.join(publicDir, 'css/waifinder.css'), 'utf8');
    expect(css).toContain('.waifinder-history-row.is-epic');
    expect(css).toContain('.waifinder-history-row.is-legendary');
    expect(css).toContain('rgba(250, 204, 21');
    const page = fs.readFileSync(path.join(publicDir, 'waifinder.html'), 'utf8');
    expect(page).toContain('/css/waifinder.css?v=20270101-historico-rank-chip');
    expect(page).toContain('/js/waifinder.js?v=20270101-historico-rank-chip');
  });

  // feedback #197: chip "🌟 wishlist" no histórico quando o personagem está na wishlist
  it('renderRollHistoryList marca is-wishlist via entry.isWishlist ou character.isWishlisted', () => {
    const { W, getEl } = loadWaifinder();
    const now = Date.now();
    const entry = (id: string, extra: Record<string, unknown> = {}) => ({
      character: { id, name: id, baseRarity: 'COMMON', imageUrl: '' },
      available: true,
      _expiresAtMs: now + 300_000,
      ...extra,
    });
    W.rollHistory = [
      entry('c-by-entry', { isWishlist: true }),
      entry('c-by-char', { character: { id: 'c-by-char', name: 'c-by-char', baseRarity: 'COMMON', imageUrl: '', isWishlisted: true } }),
      entry('c-plain'),
    ];
    W.getHistoryHideOnCd = () => false;
    W.claimCooldownText = () => '';
    W.formatCardImg = (u: string) => u;
    W.activeRoll = null;
    const deck: any = getEl('waifinder-deck');
    deck.querySelectorAll = () => [];
    deck.querySelector = () => null;

    W.renderRollHistoryList({ animate: false });
    const html: string = deck.innerHTML;
    const rowFor = (id: string) => {
      const i = html.indexOf(`data-char-id="${id}"`);
      expect(i).toBeGreaterThan(-1);
      const end = html.indexOf('</div>', i);
      return html.slice(Math.max(0, i - 180), end !== -1 ? end : html.length);
    };
    expect(rowFor('c-by-entry')).toContain('is-wishlist');
    expect(rowFor('c-by-entry')).toContain('waifinder-history-wishlist');
    expect(rowFor('c-by-entry')).toContain('🌟 wishlist');
    expect(rowFor('c-by-char')).toContain('is-wishlist');
    expect(rowFor('c-by-char')).toContain('🌟 wishlist');
    expect(rowFor('c-plain')).not.toContain('is-wishlist');
    expect(rowFor('c-plain')).not.toContain('waifinder-history-wishlist');

    const css = fs.readFileSync(path.join(publicDir, 'css/waifinder.css'), 'utf8');
    expect(css).toContain('.waifinder-history-wishlist');
    const page = fs.readFileSync(path.join(publicDir, 'waifinder.html'), 'utf8');
    expect(page).toContain('/css/waifinder.css?v=20270101-historico-rank-chip');
    expect(page).toContain('/js/waifinder.js?v=20270101-historico-rank-chip');
  });

  it('handleWishlist marca todas as entradas de rollHistory do mesmo personagem', async () => {
    const { W, context } = loadWaifinder();
    const now = Date.now();
    const mk = (id: string) => ({
      character: { id, name: id, baseRarity: 'COMMON', imageUrl: '' },
      _expiresAtMs: now + 300_000,
    });
    W.rollHistory = [mk('c-1'), mk('c-1'), mk('c-2')];
    W.activeRoll = null;
    W.mode = 'ROLLING';
    W.publicId = 'pub-123';
    let saved = false;
    W.saveRollHistory = () => { saved = true; };
    context.fetch = async () => ({ json: async () => ({ success: true }) });

    await W.handleWishlist({ id: 'c-1', name: 'c-1' });

    expect(W.rollHistory[0].isWishlist).toBe(true);
    expect(W.rollHistory[0].character.isWishlisted).toBe(true);
    expect(W.rollHistory[1].isWishlist).toBe(true);
    expect(W.rollHistory[1].character.isWishlisted).toBe(true);
    expect(W.rollHistory[2].isWishlist).toBeUndefined();
    expect(saved).toBe(true);
  });

  it('capture/apply de scroll: sem rolagem não ancora; sem rects, clampa ao scrollHeight', () => {
    const { W } = loadWaifinder();
    expect(W.captureHistoryScrollAnchor({ scrollTop: 0 })).toBeNull();
    expect(W.captureHistoryScrollAnchor(null)).toBeNull();
    const list: any = { scrollTop: 0, scrollHeight: 600, clientHeight: 300 };
    W.applyHistoryScrollAnchor(list, { scrollTop: 500, index: 0, offset: 0, hasRects: false, charId: null, occurrence: 0 });
    expect(list.scrollTop).toBe(300);
  });
});
