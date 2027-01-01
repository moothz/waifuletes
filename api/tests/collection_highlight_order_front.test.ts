import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const root = path.resolve(process.cwd());
const userJs = fs.readFileSync(path.join(root, 'public/js/user.js'), 'utf-8');
const userHtml = fs.readFileSync(path.join(root, 'public/user.html'), 'utf-8');
const retroCss = fs.readFileSync(path.join(root, 'public/css/retro-theme.css'), 'utf-8');

function extractBlock(startMarker: string, endMarker: string): string {
  const start = userJs.indexOf(startMarker);
  const end = userJs.indexOf(endMarker, start);
  if (start < 0 || end < 0) {
    throw new Error(`Bloco não encontrado: ${startMarker} .. ${endMarker}`);
  }
  return userJs.slice(start, end);
}

function loadCollectionHelpers(haremEntries: any[] = []) {
  const sortBlock = extractBlock('function sortCollectionEntries(entries) {', 'function scrollHaremTargetIntoView');
  const dragBlock = extractBlock('let activeCollectionDrag = null;', 'const divorcePreviewCache = new Map();');

  const putCalls: Array<{ url: string; body: any }> = [];
  const toasts: Array<{ msg: string; icon: string }> = [];
  let loadUserDataCalls = 0;
  let renderPrivateHaremCalls = 0;

  const entryMap = new Map<string, any>();
  haremEntries.forEach((e) => {
    if (e.character?.id) entryMap.set(e.character.id, e);
  });

  const ctx: any = vm.createContext({
    console,
    Map,
    Set,
    Array,
    Promise,
    CSS: { escape: (s: string) => s },
    window: {},
    document: {
      createElement: (tag: string) => {
        const attrs: Record<string, string> = {};
        return {
          tagName: tag.toUpperCase(),
          className: '',
          attrs,
          setAttribute: (k: string, v: string) => { attrs[k] = v; },
          getAttribute: (k: string) => attrs[k],
        };
      },
    },
    userPublicId: 'pub-1',
    userSessionToken: 'tok-1',
    userSessionData: { harem: haremEntries },
    haremEntryCache: entryMap,
    Api: {
      put: async (url: string, body: any) => {
        putCalls.push({ url, body });
        return { success: true, data: { count: body.characterIds.length } };
      },
      showToast: (msg: string, icon: string) => { toasts.push({ msg, icon }); },
    },
    loadUserData: () => { loadUserDataCalls++; },
    renderPrivateHarem: () => { renderPrivateHaremCalls++; },
  });

  vm.runInContext(`${sortBlock}\n${dragBlock}`, ctx);
  return {
    ctx,
    putCalls,
    toasts,
    get loadUserDataCalls() { return loadUserDataCalls; },
    get renderPrivateHaremCalls() { return renderPrivateHaremCalls; },
  };
}

describe('💫 Destaque por pasta + drag-and-drop — frontend, UX, A11y e layout (#321)', () => {
  it('agrupa destaques primeiro respeitando collectionOrder e preserva ordem relativa sem collectionOrder', () => {
    const entries = [
      { collectionId: 'col1', isHighlighted: false, collectionOrder: 2, character: { id: 'n2' } },
      { collectionId: 'col1', isHighlighted: true, collectionOrder: 3, character: { id: 'h2' } },
      { collectionId: 'col1', isHighlighted: false, collectionOrder: 1, character: { id: 'n1' } },
      { collectionId: 'col1', isHighlighted: true, collectionOrder: 1, character: { id: 'h1' } },
      { collectionId: 'col1', isHighlighted: false, collectionOrder: 0, character: { id: 'n3' } },
    ];
    const { ctx } = loadCollectionHelpers(entries);
    const grouped: Map<string, any[]> = ctx.groupHaremByCollection(entries);
    expect(grouped.get('col1')!.map((e) => e.character.id)).toEqual(['h1', 'h2', 'n1', 'n2', 'n3']);
  });

  it('computeReorderedCollectionIds reordena corretamente em lista completa (inclusive paginada)', () => {
    const { ctx } = loadCollectionHelpers();
    // 25 personagens na pasta (ex.: página 1 mostra 1..20, página 2 mostra 21..25)
    const fullIds = Array.from({ length: 25 }, (_, i) => `c${i + 1}`);
    const next = ctx.computeReorderedCollectionIds(fullIds, 'c3', 'c1', true);
    expect(next).toHaveLength(25);
    expect(next.slice(0, 4)).toEqual(['c3', 'c1', 'c2', 'c4']);
    expect(next[24]).toBe('c25');

    // Movimento no-op retorna null
    expect(ctx.computeReorderedCollectionIds(['a', 'b', 'c'], 'a', 'b', true)).toBeNull();
  });

  it('moveCollectionCharacterStep move dentro do mesmo grupo (acessível/mobile) e persiste lista completa', async () => {
    const entries = [
      { collectionId: 'col1', isHighlighted: true, collectionOrder: 1, character: { id: 'h1' } },
      { collectionId: 'col1', isHighlighted: true, collectionOrder: 2, character: { id: 'h2' } },
      { collectionId: 'col1', isHighlighted: false, collectionOrder: 3, character: { id: 'n1' } },
      { collectionId: 'col1', isHighlighted: false, collectionOrder: 4, character: { id: 'n2' } },
    ];
    const harness = loadCollectionHelpers(entries);

    // Move h2 para antes de h1 (delta -1)
    await harness.ctx.moveCollectionCharacterStep('h2', -1);
    expect(harness.putCalls).toHaveLength(1);
    expect(harness.putCalls[0].url).toBe('/api/web/user/pub-1/collections/col1/order');
    expect(harness.putCalls[0].body.characterIds).toEqual(['h2', 'h1', 'n1', 'n2']);
    expect(harness.renderPrivateHaremCalls).toBe(1);

    // Tentar mover n1 para antes (cruzando fronteira para destaque) é ignorado
    await harness.ctx.moveCollectionCharacterStep('n1', -1);
    expect(harness.putCalls).toHaveLength(1);
  });

  it('insertCollectionHighlightDivider insere divisor após último destaque (inclusive Soulmate via dataset.highlighted)', () => {
    const { ctx } = loadCollectionHelpers();
    const children: any[] = [];
    const makeCard = (id: string, highlighted: boolean, hasBadge: boolean) => {
      const card: any = {
        dataset: { characterId: id, highlighted: highlighted ? 'true' : 'false' },
        querySelector: (sel: string) => (sel === '.badge-highlighted' && hasBadge ? {} : null),
        before: (node: any) => {
          const idx = children.indexOf(card);
          if (idx >= 0) children.splice(idx, 0, node);
        },
      };
      return card;
    };

    // Card 0: Soulmate em destaque (dataset.highlighted = 'true')
    // Card 1: Normal não-destaque
    children.push(makeCard('soul1', true, false));
    children.push(makeCard('norm1', false, false));

    const grid: any = {
      querySelectorAll: (sel: string) => {
        if (sel === '.collection-highlight-divider') {
          return children.filter((n) => n.className === 'collection-highlight-divider');
        }
        if (sel === ':scope > .waifu-card') {
          return children.filter((n) => n.dataset?.characterId);
        }
        return [];
      },
    };

    ctx.insertCollectionHighlightDivider(grid);
    expect(children).toHaveLength(3);
    expect(children[1].tagName).toBe('HR');
    expect(children[1].className).toBe('collection-highlight-divider');
    expect(children[1].getAttribute('aria-hidden')).toBe('true');
  });

  it('HTML, CSS e JS garantem Soulmate suportado, acessibilidade, drag seguro e cachebusters sincronizados', () => {
    // Badge só aparece no contexto da pasta (não vaza em Favoritas) e cobre Soulmate + A11y
    expect(userJs).toContain('const showHighlightBadge = Boolean(options.collectionContext && entry.isHighlighted && entry.collectionId);');
    expect(userJs).toContain('role="img" aria-label="Em destaque nesta pasta"');
    // Modal: botão com type="button" + aria-pressed + controles acessíveis de reordenação
    expect(userJs).toContain('aria-pressed="${entry.isHighlighted ? \'true\' : \'false\'}"');
    expect(userJs).toContain('collection-reorder-row');
    expect(userJs).toContain('moveCollectionCharacterStep');
    // Divisor preservado ao paginar (via onAfterRender em renderHaremPagedGrid)
    expect(userJs).toContain('onAfterRender');
    // Drag-and-drop: img.draggable = false, proteção de fronteira destaque/normal, dragleave sem flicker, cursor grab !important
    expect(userJs).toContain('img.draggable = false');
    expect(userJs).toContain('activeCollectionDrag.isHighlighted === isHighlighted');
    expect(userJs).toContain('event.relatedTarget && card.contains(event.relatedTarget)');
    expect(retroCss).toContain('cursor: grab !important;');
    expect(retroCss).toContain('cursor: grabbing !important;');
    expect(retroCss).toContain('.badge-highlighted.badge-highlighted-top');
    expect(retroCss).toContain('.collection-highlight-divider');
    expect(retroCss).toContain('body.dark-mode .collection-highlight-divider');
    // Cachebusters atualizados no user.html
    expect(userHtml).toContain('/js/user.js?v=20261231-wishlist-casadas-outros');
    expect(userHtml).toContain('/css/retro-theme.css?v=20261230-destaque-pasta');
  });
});
