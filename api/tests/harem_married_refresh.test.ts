import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');
const src = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
const html = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');

function slice(from: string, to: string) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`slice not found: ${from} -> ${to}`);
  return src.slice(a, b);
}

const refreshSlice = slice('let ownerHeavyDataLoaded', 'function setOwnerHeavyLoadingPlaceholders');
const activateSlice = slice('function activateSubTab', 'function switchTab');

function makeEl(id = '') {
  const classes = new Set<string>();
  const el: any = {
    id,
    disabled: false,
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
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    closest: () => makeEl(),
  };
  return el;
}

function buildCtx(apiGet: (url: string) => Promise<any>) {
  const els = new Map<string, any>();
  const getEl = (id: string) => {
    if (id === 'harem-grid' || id === 'wishlist-grid') return null;
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const ctx: any = vm.createContext({
    document: { getElementById: getEl },
    console,
    setTimeout,
    clearTimeout,
    userSessionData: { isAdmin: true, harem: [], wishlist: [] },
    userSessionToken: 'tok123',
    userPublicId: 'pub123',
    renderPrivateHarem: () => {},
    renderPrivateWishlist: () => {},
    updateUrlHash: () => {},
    pauseCardSlideshow: () => {},
    activeSlideshowCards: { size: 0, forEach: () => {} },
    Api: {
      get: apiGet,
      showToast: () => {},
    },
    __loadUserDataCalls: 0,
  });
  vm.runInContext('async function loadUserData() { globalThis.__loadUserDataCalls++; }', ctx);
  vm.runInContext(refreshSlice + '\n' + activateSlice, ctx);
  return { ctx, els };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

describe('refresh da aba Casados (feedback #169)', () => {
  it('user.html tem os botões de refresh e cachebuster novo', () => {
    expect(html).toContain('id="btn-refresh-harem-married"');
    expect(html).toContain('id="btn-refresh-public-harem"');
    expect(html).toContain('/js/user.js?v=20261227-refresh-casados');
  });

  it('refreshMarriedHarem refaz harém+wishlist e desabilita o botão durante o fetch', async () => {
    let release!: (v: any) => void;
    const gate = new Promise((res) => { release = res; });
    const calls: string[] = [];
    const { ctx, els } = buildCtx(async (url: string) => {
      calls.push(url);
      await gate;
      return { success: true, data: { data: [] } };
    });

    const p = vm.runInContext('refreshMarriedHarem()', ctx) as Promise<void>;
    await flush();
    expect(els.get('btn-refresh-harem-married').disabled).toBe(true);
    expect(calls.some((u) => u.includes('/pub123/harem?token=tok123&limit=0'))).toBe(true);
    expect(calls.some((u) => u.includes('/pub123/wishlist?token=tok123&limit=0'))).toBe(true);

    release({ success: true, data: { data: [] } });
    await p;
    expect(els.get('btn-refresh-harem-married').disabled).toBe(false);
  });

  it('entrar em Casados dispara o refresh do dono (scheduleOwnerHeavyRefresh)', async () => {
    const calls: string[] = [];
    const { ctx } = buildCtx(async (url: string) => {
      calls.push(url);
      return { success: true, data: { data: [] } };
    });
    vm.runInContext("activateSubTab('harem-subtabs', 'subtab-harem-married', false)", ctx);
    await flush();
    expect(calls.some((u) => u.includes('/harem?'))).toBe(true);
  });

  it('entrar em Casados NÃO dispara refresh sem sessão do dono', async () => {
    const calls: string[] = [];
    const { ctx } = buildCtx(async (url: string) => {
      calls.push(url);
      return { success: true, data: { data: [] } };
    });
    vm.runInContext('userSessionData = { isAdmin: false, harem: [] }', ctx);
    vm.runInContext("activateSubTab('harem-subtabs', 'subtab-harem-married', false)", ctx);
    await flush();
    expect(calls).toHaveLength(0);
  });

  it('refreshPublicHarem recarrega o perfil via loadUserData e reabilita o botão', async () => {
    const { ctx, els } = buildCtx(async () => ({ success: true, data: { data: [] } }));
    await vm.runInContext('refreshPublicHarem()', ctx);
    expect(vm.runInContext('globalThis.__loadUserDataCalls', ctx)).toBe(1);
    expect(els.get('btn-refresh-public-harem').disabled).toBe(false);
  });
});
