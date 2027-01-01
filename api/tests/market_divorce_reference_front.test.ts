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


function loadZinthosHelpers(kakera: number) {
  const start = userJs.indexOf('function clampOfferZinthosValue(value) {');
  const endMarker = 'window.setOfferZinthosFromDivorce = setOfferZinthosFromDivorce;';
  const end = userJs.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error('helpers de Zinthos não encontrados');
  const input: any = { value: '0' };
  const ref: any = { dataset: {}, textContent: '', style: {} };
  let noteCalls = 0;
  const ctx: any = vm.createContext({
    console,
    window: {},
    document: {
      getElementById: (id: string) => (id === 'offer-zinthos-input' ? input : id === 'offer-zinthos-divorce-ref' ? ref : null),
    },
    getActiveBuyerKakera: () => kakera,
    updateOfferZinthosSpreadNote: () => { noteCalls++; },
  });
  vm.runInContext(userJs.slice(start, end + endMarker.length), ctx);
  return { ctx, input, ref, get noteCalls() { return noteCalls; } };
}

describe('💔 Divórcio de referência: fora do card, no modal de oferta (issue #318)', () => {
  it('card de classificado NÃO mostra mais a linha de divórcio (fica no modal)', () => {
    const card = renderCard({ ...baseListing, divorcePrice: 86298 });
    expect(card.innerHTML).not.toContain('Divórcio (referência 100%)');
    expect(card.innerHTML).not.toContain('86.298 Zinthos');
    expect(card.innerHTML).toContain('Asuna');
  });

  it('card sem divorcePrice (mítico/legado) não quebra', () => {
    const card = renderCard({ ...baseListing, divorcePrice: null });
    expect(card.innerHTML).not.toContain('referência 100%');
    expect(card.innerHTML).toContain('Asuna');
  });

  it('HTML: label clicável do divórcio acima da quantidade, botões % e cachebuster novo', () => {
    const refIdx = userHtml.indexOf('id="offer-zinthos-divorce-ref"');
    const labelIdx = userHtml.indexOf('Quantidade de Zinthos que o destinatário irá receber:');
    expect(refIdx).toBeGreaterThan(-1);
    expect(refIdx).toBeLessThan(labelIdx);
    expect(userHtml).toContain('onclick="setOfferZinthosFromDivorce()"');
    for (const pct of [10, 20, 50, 100]) {
      expect(userHtml).toContain(`onclick="addOfferZinthosPercent(${pct})">${pct}%`.replace(`>${pct}%`, `>+${pct}%`));
    }
    expect(userHtml).toContain('/js/user.js?v=20261231-wishlist-casadas-outros');
    expect(userJs).toContain('offer-zinthos-divorce-ref');
    expect(userJs).toContain('Valor do Divórcio:');
    expect(userJs).toContain('function addOfferZinthosPercent(percent)');
    expect(userJs).toContain('function setOfferZinthosFromDivorce()');
    expect(userJs).toContain('divorcePrice * 1.1');
  });

  it('addOfferZinthosPercent multiplica o valor digitado e respeita o teto do saldo', () => {
    const harness = loadZinthosHelpers(1000); // teto = floor(1000 * 0.95) = 950
    harness.input.value = '100';
    harness.ctx.addOfferZinthosPercent(10);
    expect(harness.input.value).toBe(110);
    harness.input.value = '100';
    harness.ctx.addOfferZinthosPercent(50);
    expect(harness.input.value).toBe(150);
    harness.input.value = '100';
    harness.ctx.addOfferZinthosPercent(100);
    expect(harness.input.value).toBe(200);
    harness.input.value = '900';
    harness.ctx.addOfferZinthosPercent(50); // 1350 -> teto 950
    expect(harness.input.value).toBe(950);
    harness.input.value = '0';
    harness.ctx.addOfferZinthosPercent(100);
    expect(harness.input.value).toBe(0);
    expect(harness.noteCalls).toBeGreaterThan(0);
  });

  it('setOfferZinthosFromDivorce preenche divórcio + 10% (arredondado e limitado ao teto)', () => {
    const harness = loadZinthosHelpers(100000); // teto 95000, sem corte
    harness.ref.dataset.divorcePrice = '85627';
    harness.ctx.setOfferZinthosFromDivorce();
    expect(harness.input.value).toBe(94190); // round(85627 * 1.1)
    const capped = loadZinthosHelpers(1000); // teto 950
    capped.ref.dataset.divorcePrice = '85627';
    capped.ctx.setOfferZinthosFromDivorce();
    expect(capped.input.value).toBe(950);
    const empty = loadZinthosHelpers(100000);
    empty.input.value = '42';
    empty.ctx.setOfferZinthosFromDivorce(); // sem dataset -> não mexe
    expect(empty.input.value).toBe('42');
  });

  it('popup lê fullChar.divorcePrice e o HTML tem o elemento + cachebuster novo', () => {
    expect(userJs).toContain("document.getElementById('waifu-preview-divorce')");
    expect(userJs).toContain('fullChar?.divorcePrice');
    expect(userHtml).toContain('id="waifu-preview-divorce"');
    expect(userHtml).toMatch(/\/js\/user\.js\?v=\d{8}-[a-z0-9-]+/);
  });

  it('página do personagem renderiza a linha a partir de c.divorcePrice', () => {
    expect(characterJs).toContain("document.getElementById('char-divorce-line')");
    expect(characterJs).toContain('c.divorcePrice');
    expect(characterHtml).toContain('id="char-divorce-line"');
    expect(characterHtml).toContain('js/character.js?v=20261230-harem-messages');
  });
});
