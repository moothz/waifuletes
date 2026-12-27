import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const publicDir = path.resolve(process.cwd(), 'public');
const userJs = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
const userHtml = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');
const characterJs = fs.readFileSync(path.join(publicDir, 'js/character.js'), 'utf-8');
const characterHtml = fs.readFileSync(path.join(publicDir, 'character.html'), 'utf-8');

function extractCardFn(src: string) {
  const start = src.indexOf('function createMarketListingCard(listing) {');
  const end = src.indexOf('\nlet marketWishlistListings', start);
  if (start < 0 || end < 0) throw new Error('createMarketListingCard não encontrado');
  return src.slice(start, end);
}

function renderCard(listing: any) {
  const el: any = { className: '', style: {}, innerHTML: '', querySelector: () => null, dataset: {} };
  const ctx = vm.createContext({
    console,
    marketListingsMap: new Map(),
    userSessionData: null,
    RARITY_CONFIG: { EPIC: { label: 'Épico', color: '#a855f7', emoji: '🟣' }, COMMON: { label: 'Comum', color: '#94a3b8', emoji: '⚪' } },
    formatListingAge: () => null,
    labelBadgeHtml: () => '',
    getCharImg: (c: any) => '/media/characters/default.jpg',
    renderSeriesFilterLinkHtml: (s: string) => s,
    escapeHtml: (s: any) => String(s ?? ''),
    document: { createElement: () => el },
  });
  vm.runInContext(extractCardFn(userJs), ctx);
  return vm.runInContext(`createMarketListingCard(${JSON.stringify(listing)})`, ctx) as any;
}

const baseListing = {
  id: 'listing_1',
  characterId: 'c1',
  keys: 3,
  isSoulmate: false,
  createdAt: new Date('2026-12-01T12:00:00Z').toISOString(),
  interest: 'Troco por lendário',
  user: { name: 'Vendedor', publicId: 'pub1' },
  character: {
    id: 'c1',
    name: 'Asuna',
    series: 'SAO',
    baseRarity: 'EPIC',
    imageUrls: ['/media/characters/a.jpg'],
    imageUrl: '/media/characters/a.jpg',
  },
};

describe('💔 Divórcio de referência nos cards e popup (feedback #164)', () => {
  it('card de classificado mostra o badge com valor formatado pt-BR e chaves', () => {
    const card = renderCard({ ...baseListing, divorcePrice: 86298 });
    expect(card.innerHTML).toContain('Divórcio (referência 100%)');
    expect(card.innerHTML).toContain('86.298 Zinthos');
    expect(card.innerHTML).toContain('🔑 3');
  });

  it('card sem divorcePrice (mítico/legado) não mostra a linha e não quebra', () => {
    const card = renderCard({ ...baseListing, divorcePrice: null });
    expect(card.innerHTML).not.toContain('referência 100%');
    expect(card.innerHTML).toContain('Asuna');
  });

  it('popup lê fullChar.divorcePrice e o HTML tem o elemento + cachebuster novo', () => {
    expect(userJs).toContain("document.getElementById('waifu-preview-divorce')");
    expect(userJs).toContain('fullChar?.divorcePrice');
    expect(userHtml).toContain('id="waifu-preview-divorce"');
    expect(userHtml).toContain('js/user.js?v=20261227-divorcio-referencia');
  });

  it('página do personagem renderiza a linha a partir de c.divorcePrice', () => {
    expect(characterJs).toContain("document.getElementById('char-divorce-line')");
    expect(characterJs).toContain('c.divorcePrice');
    expect(characterHtml).toContain('id="char-divorce-line"');
    expect(characterHtml).toContain('js/character.js?v=20261227-divorcio-referencia');
  });
});
