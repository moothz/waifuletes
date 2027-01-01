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

function setupContext() {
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
  const windowObj: any = {
    location: { origin: 'https://waifuletes.test', pathname: '/user/pub_test', search: '', hash: '' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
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
    console,
    requestAnimationFrame: (cb: () => void) => cb(),
    Api: {
      get: vi.fn(async () => ({ success: false })),
      post: vi.fn(async () => ({ success: true })),
      showToast: () => {},
      escapeHtml: (s: string) => String(s),
    },
  });
  vm.runInContext(fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8'), ctx);
  return ctx;
}

const entry = (isSoulmate: boolean) => ({
  isSoulmate,
  character: { id: 'char-a', name: 'Rem', series: 'Re:Zero', baseRarity: 'LEGENDARY' },
});

function matches(ctx: any, e: any, onlySoulmates: boolean) {
  return vm.runInContext(
    `matchesHaremCard(JSON.parse(${JSON.stringify(JSON.stringify(e))}), '', '', ${onlySoulmates})`,
    ctx
  );
}

describe('💞 Filtro "Apenas soulmates" do harém web (feedback #208)', () => {
  it('onlySoulmates=true casa só entradas com isSoulmate', () => {
    const ctx = setupContext();
    expect(matches(ctx, entry(true), true)).toBe(true);
    expect(matches(ctx, entry(false), true)).toBe(false);
    expect(matches(ctx, entry(false), false)).toBe(true);
  });

  it('estados dos dois painéis nascem com onlySoulmates=false e HTML tem os checkboxes', () => {
    const ctx = setupContext();
    expect(vm.runInContext('haremFilterState.onlySoulmates', ctx)).toBe(false);
    expect(vm.runInContext('publicHaremFilterState.onlySoulmates', ctx)).toBe(false);
    const html = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(html).toContain('id="harem-soulmates-checkbox"');
    expect(html).toContain('id="public-harem-soulmates-checkbox"');
    expect(html).toContain('/js/user.js?v=20270101-harem-soulmate');
  });
});
