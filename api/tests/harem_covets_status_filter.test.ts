import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');

function createMockElement(tagName = 'div', id = '') {
  const classes = new Set<string>();
  return {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    checked: false,
    disabled: false,
    src: '',
    textContent: '',
    innerHTML: '',
    dataset: {} as Record<string, string>,
    style: { display: '', setProperty: () => {} },
    className: '',
    onclick: null as null | (() => void),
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
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    select: () => {},
  };
}

function createHarness() {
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
    querySelectorAll: (sel: string) => (sel === '#covets-status-pills .retro-pill' ? pills : []),
    addEventListener: () => {},
  };
  const windowObj: any = {
    location: { origin: 'https://waifuletes.test', pathname: '/user/pub_test', search: '', hash: '' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    history: { replaceState: () => {} },
    addEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => cb(),
  };

  // Pílulas do filtro de status do modal de Interessados (espelha user.html)
  const pills = [
    (() => { const p = createMockElement('button'); p.dataset.covetStatus = ''; p.textContent = 'Todos'; return p; })(),
    (() => { const p = createMockElement('button'); p.dataset.covetStatus = 'PENDING'; p.textContent = '🆕 Novos'; return p; })(),
    (() => { const p = createMockElement('button'); p.dataset.covetStatus = 'SEEN'; p.textContent = '👁 Vistos'; return p; })(),
    (() => { const p = createMockElement('button'); p.dataset.covetStatus = 'IGNORED'; p.textContent = '🚫 Ignorados'; return p; })(),
  ];

  return { getEl, document, windowObj, pills };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function makeCovetsData() {
  const now = Date.now();
  return [
    { id: 'cv1', userName: 'Ana', userPublicId: 'pub_ana', status: 'PENDING', createdAt: now },
    { id: 'cv2', userName: 'Bruno', userPublicId: 'pub_bruno', status: 'PENDING', createdAt: now },
    { id: 'cv3', userName: 'Carla', userPublicId: 'pub_carla', status: 'SEEN', createdAt: now },
    { id: 'cv4', userName: 'Diego', userPublicId: null, status: 'IGNORED', createdAt: now },
  ];
}

function setupContext(getEl: (id: string) => any, document: any, windowObj: any, data: any[]) {
  const ctx = vm.createContext({
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    history: windowObj.history,
    navigator: { userAgent: 'vitest' },
    Notification: { permission: 'default' },
    URL,
    URLSearchParams,
    console,
    requestAnimationFrame: (cb: () => void) => cb(),
    Api: {
      get: vi.fn(async (url: string) => {
        if (url.includes('/covets')) return { success: true, data };
        return { success: false };
      }),
      post: vi.fn(async () => ({ success: true })),
      showToast: () => {},
      escapeHtml: (s: string) => String(s),
    },
  });

  const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
  vm.runInContext(userJs, ctx);
  vm.runInContext(
    `
    userSessionToken = 'tok_covets';
    userPublicId = 'pub_covets';
    loadUserData = async () => {};
    `,
    ctx
  );
  return ctx;
}

describe('👀 Modal de Interessados — filtro por status (Novos/Vistos/Ignorados)', () => {
  it('carrega linhas misturadas e atualiza contagens nas pílulas', async () => {
    const { getEl, document, windowObj, pills } = createHarness();
    const data = makeCovetsData();
    const ctx = setupContext(getEl, document, windowObj, data);

    getEl('modal-harem-covets').classList.add('hidden');
    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    const tbody = getEl('tbody-harem-covets');
    expect(tbody.innerHTML).toContain('Ana');
    expect(tbody.innerHTML).toContain('Bruno');
    expect(tbody.innerHTML).toContain('Carla');
    expect(tbody.innerHTML).toContain('Diego');

    expect(pills[0].textContent).toBe('Todos');
    expect(pills[1].textContent).toBe('🆕 Novos (2)');
    expect(pills[2].textContent).toBe('👁 Vistos (1)');
    expect(pills[3].textContent).toBe('🚫 Ignorados (1)');
    expect(pills[0].classList.contains('active')).toBe(true);
    expect(pills[1].classList.contains('active')).toBe(false);
  });

  it('filtra linhas por status e move o destaque da pílula', async () => {
    const { getEl, document, windowObj, pills } = createHarness();
    const data = makeCovetsData();
    const ctx = setupContext(getEl, document, windowObj, data);

    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    const tbody = getEl('tbody-harem-covets');

    vm.runInContext(`setHaremCovetsFilter('PENDING')`, ctx);
    expect(tbody.innerHTML).toContain('Ana');
    expect(tbody.innerHTML).toContain('Bruno');
    expect(tbody.innerHTML).not.toContain('Carla');
    expect(tbody.innerHTML).not.toContain('Diego');
    expect(pills[1].classList.contains('active')).toBe(true);
    expect(pills[0].classList.contains('active')).toBe(false);

    vm.runInContext(`setHaremCovetsFilter('SEEN')`, ctx);
    expect(tbody.innerHTML).toContain('Carla');
    expect(tbody.innerHTML).not.toContain('Ana');
    expect(pills[2].classList.contains('active')).toBe(true);

    vm.runInContext(`setHaremCovetsFilter('IGNORED')`, ctx);
    expect(tbody.innerHTML).toContain('Diego');
    expect(tbody.innerHTML).not.toContain('Carla');
    expect(pills[3].classList.contains('active')).toBe(true);

    vm.runInContext(`setHaremCovetsFilter('')`, ctx);
    expect(tbody.innerHTML).toContain('Ana');
    expect(tbody.innerHTML).toContain('Carla');
    expect(tbody.innerHTML).toContain('Diego');
    expect(pills[0].classList.contains('active')).toBe(true);
  });

  it('mantém o filtro após ignorar um interesse e atualiza contagens', async () => {
    const { getEl, document, windowObj, pills } = createHarness();
    const data = makeCovetsData();
    const ctx = setupContext(getEl, document, windowObj, data);

    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    vm.runInContext(`setHaremCovetsFilter('PENDING')`, ctx);
    // Ana passa a IGNORADA no backend; reload mantém o filtro PENDING ativo
    data[0].status = 'IGNORED';
    vm.runInContext(`ignoreHaremCovet('char-rem', 'cv1')`, ctx);
    await flush();
    await flush();

    const tbody = getEl('tbody-harem-covets');
    expect(tbody.innerHTML).toContain('Bruno');
    expect(tbody.innerHTML).not.toContain('Ana');
    expect(pills[1].classList.contains('active')).toBe(true);
    expect(pills[1].textContent).toBe('🆕 Novos (1)');
    expect(pills[3].textContent).toBe('🚫 Ignorados (2)');
  });

  it('marcar todos como vistos esvazia o filtro Novos com mensagem específica e pílula apagada', async () => {
    const { getEl, document, windowObj, pills } = createHarness();
    const data = makeCovetsData();
    const ctx = setupContext(getEl, document, windowObj, data);

    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    vm.runInContext(`setHaremCovetsFilter('PENDING')`, ctx);
    // seen-all: todos os covets viram SEEN no backend
    data.forEach((c: any) => { c.status = 'SEEN'; });
    getEl('btn-covets-mark-all-seen').onclick!();
    await flush();
    await flush();

    const tbody = getEl('tbody-harem-covets');
    expect(tbody.innerHTML).toContain('Nenhum interessado novo para este personagem.');
    expect(tbody.innerHTML).not.toContain('Ana');
    expect(pills[1].classList.contains('active')).toBe(true);
    expect(pills[1].classList.contains('pill-dim')).toBe(true);
    expect(pills[1].textContent).toBe('🆕 Novos');
    expect(pills[2].textContent).toBe('👁 Vistos (4)');
  });

  it('reabrir o modal reseta o filtro para Todos', async () => {
    const { getEl, document, windowObj, pills } = createHarness();
    const data = makeCovetsData();
    const ctx = setupContext(getEl, document, windowObj, data);

    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    vm.runInContext(`setHaremCovetsFilter('IGNORED')`, ctx);
    expect(pills[3].classList.contains('active')).toBe(true);

    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    expect(pills[0].classList.contains('active')).toBe(true);
    expect(pills[3].classList.contains('active')).toBe(false);
    expect(pills[3].classList.contains('pill-dim')).toBe(false);
    const tbody = getEl('tbody-harem-covets');
    expect(tbody.innerHTML).toContain('Ana');
    expect(tbody.innerHTML).toContain('Carla');
    expect(tbody.innerHTML).toContain('Diego');
  });

  it('user.html possui pílulas de status, handlers e cachebuster atualizado', () => {
    const userHtml = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(userHtml).toContain('id="covets-status-pills"');
    expect(userHtml).toContain('data-covet-status=""');
    expect(userHtml).toContain('data-covet-status="PENDING"');
    expect(userHtml).toContain('data-covet-status="SEEN"');
    expect(userHtml).toContain('data-covet-status="IGNORED"');
    expect(userHtml).toContain('onclick="setHaremCovetsFilter(\'\')"');
    expect(userHtml).toContain('onclick="setHaremCovetsFilter(\'PENDING\')"');
    expect(userHtml).toContain('onclick="setHaremCovetsFilter(\'SEEN\')"');
    expect(userHtml).toContain('onclick="setHaremCovetsFilter(\'IGNORED\')"');
    expect(userHtml).toMatch(/\/js\/user\.js\?v=20261218-covets-filtro-status"/);
  });

  it('falha da API (success: false) exibe erro em vez de estado vazio', async () => {
    const { getEl, document, windowObj, pills } = createHarness();
    const ctx = setupContext(getEl, document, windowObj, []);
    ctx.Api.get = vi.fn(async () => ({ success: false, error: { message: 'Falha temporária no servidor' } }));

    vm.runInContext(`openHaremCovetsModal('char-rem', 'Rem', '/media/rem.jpg', 'Re:Zero')`, ctx);
    await flush();
    await flush();

    const tbody = getEl('tbody-harem-covets');
    expect(tbody.innerHTML).toContain('Falha temporária no servidor');
    expect(tbody.innerHTML).not.toContain('Nenhum jogador cobiçou');
    expect(pills[1].classList.contains('pill-dim')).toBe(true);
  });
});