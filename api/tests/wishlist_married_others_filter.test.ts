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

const stateSlice = slice('let wishlistFilterState = {', 'function normalizeSearchText');
const helpersSlice = slice('function normalizeSearchText', 'function matchesHaremCard');
const renderSlice = slice('function renderPrivateWishlist', 'function createPublicHaremCard');

function makeEl(id = '') {
  const classes = new Set<string>();
  const el: any = {
    id,
    children: [] as any[],
    disabled: false,
    style: {},
    dataset: {},
    textContent: '',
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
    appendChild(child: any) {
      this.children.push(child);
      return child;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  let htmlValue = '';
  Object.defineProperty(el, 'innerHTML', {
    get: () => htmlValue,
    set: (v: string) => {
      htmlValue = v;
      if (v === '') el.children = [];
    },
  });
  return el;
}

function buildCtx() {
  const els = new Map<string, any>();
  const grid = makeEl('wishlist-grid');
  const getEl = (id: string) => {
    if (id === 'wishlist-grid') return grid;
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  const ctx: any = vm.createContext({
    document: { getElementById: getEl, createElement: () => makeEl() },
    console,
    window: {},
    localStorage: { setItem: () => {} },
    userSessionData: { publicId: 'me', wishlist: [] },
    userCovetedSet: new Set<string>(),
    Api: {},
    RARITY_CONFIG: { COMMON: { color: '#000000', emoji: '', label: 'Comum' } },
    clearAllCardSlideshows: () => {},
    escapeHtml: (s: any) => String(s ?? ''),
    renderSeriesFilterLinkHtml: () => '',
    bindDataActions: () => {},
    initCardSlideshow: () => {},
  });
  vm.runInContext(stateSlice + '\n' + helpersSlice + '\n' + renderSlice, ctx);
  return { ctx, grid };
}

function entry(id: string, extra: Record<string, any> = {}) {
  return {
    character: { id, name: `Char ${id}`, series: 'Serie X', baseRarity: 'COMMON', imageUrl: '' },
    ...extra,
  };
}

const WISHLIST = [
  entry('single'),
  entry('self', { isMarried: true, isMarriedToSelf: true, marriedToPublicId: 'me' }),
  entry('self-by-id', { isMarried: true, marriedToPublicId: 'me' }),
  entry('other', { isMarried: true, marriedToPublicId: 'other-pub', marriedTo: 'Outro' }),
];

function renderIds(ctx: any, grid: any, state: Record<string, any>, wishlist = WISHLIST) {
  vm.runInContext(
    `wishlistFilterState.onlyMarried = ${!!state.onlyMarried};
     wishlistFilterState.onlyMarriedOthers = ${!!state.onlyMarriedOthers};
     wishlistFilterState.search = '';
     wishlistFilterState.page = 1;`,
    ctx,
  );
  vm.runInContext(`renderPrivateWishlist(${JSON.stringify(wishlist)})`, ctx);
  return grid.children.map((c: any) => c.id);
}

describe('wishlist: filtro casadas com outros (feedback #202)', () => {
  it('user.html tem o checkbox novo e cachebuster novo de user.js', () => {
    expect(html).toContain('id="wishlist-filter-married-others"');
    expect(html).toContain('Casadas com outros (não comigo)');
    expect(html).toContain('/js/user.js?v=20261231-wishlist-casadas-outros');
    expect(html).not.toContain('/js/user.js?v=20261231-mythic-personality');
  });

  it('sem filtro, mostra os quatro estados', () => {
    const { ctx, grid } = buildCtx();
    expect(renderIds(ctx, grid, {})).toEqual([
      'wish-card-self',
      'wish-card-self-by-id',
      'wish-card-single',
      'wish-card-other',
    ]);
  });

  it('"Apenas casadas" continua incluindo casadas comigo e com outros', () => {
    const { ctx, grid } = buildCtx();
    expect(renderIds(ctx, grid, { onlyMarried: true }).sort()).toEqual(
      ['wish-card-other', 'wish-card-self', 'wish-card-self-by-id'].sort(),
    );
  });

  it('"Casadas com outros" mostra só a casada com outro (exclui self por flag e por publicId)', () => {
    const { ctx, grid } = buildCtx();
    expect(renderIds(ctx, grid, { onlyMarriedOthers: true })).toEqual(['wish-card-other']);
  });

  it('os dois filtros juntos equivalem ao recorte de outros', () => {
    const { ctx, grid } = buildCtx();
    expect(renderIds(ctx, grid, { onlyMarried: true, onlyMarriedOthers: true })).toEqual(['wish-card-other']);
  });

  it('sem nenhuma casada com outro, mostra mensagem vazia específica', () => {
    const { ctx, grid } = buildCtx();
    const ids = renderIds(ctx, grid, { onlyMarriedOthers: true }, WISHLIST.filter((e) => e.character.id !== 'other'));
    expect(ids).toEqual([]);
    expect(grid.innerHTML).toContain('casada com outro jogador');
  });
});
