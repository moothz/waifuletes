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

const entry = (counts: Record<string, number>, rarity = 'LEGENDARY') => ({
  character: { id: 'char-a', name: 'Rem', series: 'Re:Zero', baseRarity: rarity },
  unseenCovetsCount: counts.unseen ?? 0,
  seenCovetsCount: counts.seen ?? 0,
  activeCovetsCount: counts.active ?? 0,
  totalCovetsCount: counts.total ?? 0,
});

function matches(ctx: any, e: any, filter: string, search = '') {
  return vm.runInContext(
    `matchesHaremCard(JSON.parse(${JSON.stringify(JSON.stringify(e))}), ${JSON.stringify(search)}, ${JSON.stringify(filter)})`,
    ctx
  );
}

describe('👀 Filtros Cobiçados - Novos / Vistos (matchesHaremCard)', () => {
  it('COVETED_NEW casa só com unseen > 0 e COVETED_SEEN só com seen > 0', () => {
    const ctx = setupContext();
    expect(matches(ctx, entry({ unseen: 2, active: 2, total: 2 }), 'COVETED_NEW')).toBe(true);
    expect(matches(ctx, entry({ unseen: 2, active: 2, total: 2 }), 'COVETED_SEEN')).toBe(false);
    expect(matches(ctx, entry({ seen: 1, active: 1, total: 1 }), 'COVETED_NEW')).toBe(false);
    expect(matches(ctx, entry({ seen: 1, active: 1, total: 1 }), 'COVETED_SEEN')).toBe(true);
    expect(matches(ctx, entry({ unseen: 1, seen: 1, active: 2, total: 2 }), 'COVETED_NEW')).toBe(true);
    expect(matches(ctx, entry({ unseen: 1, seen: 1, active: 2, total: 2 }), 'COVETED_SEEN')).toBe(true);
  });

  it('IGNORED (só total) não casa em nenhum dos dois e ausente também não', () => {
    const ctx = setupContext();
    expect(matches(ctx, entry({ total: 3 }), 'COVETED_NEW')).toBe(false);
    expect(matches(ctx, entry({ total: 3 }), 'COVETED_SEEN')).toBe(false);
    const semContas: any = { character: { id: 'char-a', name: 'Rem', series: 'Re:Zero', baseRarity: 'LEGENDARY' } };
    expect(matches(ctx, semContas, 'COVETED_NEW')).toBe(false);
    expect(matches(ctx, semContas, 'COVETED_SEEN')).toBe(false);
  });

  it('filtro de raridade e busca continuam valendo com os novos filtros', () => {
    const ctx = setupContext();
    expect(matches(ctx, entry({ unseen: 1 }), 'LEGENDARY')).toBe(true);
    expect(matches(ctx, entry({ unseen: 1 }), 'EPIC')).toBe(false);
    expect(matches(ctx, entry({ unseen: 1 }), 'COVETED_NEW', 'rem')).toBe(true);
    expect(matches(ctx, entry({ unseen: 1 }), 'COVETED_NEW', 'nezuko')).toBe(false);
  });

  it('options de pasta local e HTML trazem os dois filtros e sem o COVETED único', () => {
    const ctx = setupContext();
    const options: any[] = vm.runInContext('COLLECTION_LOCAL_RARITY_OPTIONS', ctx);
    expect(options).toContainEqual({ value: 'COVETED_NEW', label: '👀 Cobiçados - Novos' });
    expect(options).toContainEqual({ value: 'COVETED_SEEN', label: '👀 Cobiçados - Vistos' });
    expect(options.some((o) => o.value === 'COVETED')).toBe(false);

    const userHtml = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
    expect(userHtml).toContain('<option value="COVETED_NEW">👀 Cobiçados - Novos</option>');
    expect(userHtml).toContain('<option value="COVETED_SEEN">👀 Cobiçados - Vistos</option>');
    expect(userHtml).not.toContain('value="COVETED"');
    expect(userHtml).toMatch(/\/js\/user\.js\?v=\d{8}-[\w-]+"/);
    expect(userHtml).not.toContain('/js/user.js?v=20261220-feedbacks-210"');
  });
});
