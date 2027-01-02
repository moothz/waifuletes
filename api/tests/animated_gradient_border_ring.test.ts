import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'public/css/retro-theme.css'), 'utf-8');
const userHtml = fs.readFileSync(path.join(root, 'public/user.html'), 'utf-8');

describe('feedback #211 — borda animated_gradient não apaga infos do card', () => {
  it('sem disco ::before 560px: conic animado é o background do card (anel = padding)', () => {
    expect(css).not.toContain('.waifu-card.equipped-border-card.border-color-animated_gradient::before {');
    expect(css).toContain('@property --shop-border-angle');
    expect(css).toContain('from var(--shop-border-angle, 0deg)');
    expect(css).toContain('@keyframes shop-border-angle-spin');
  });

  it('card animated_gradient não usa content-visibility:auto (pintura adiada até clique)', () => {
    const idx = css.indexOf('content-visibility: visible');
    expect(idx).toBeGreaterThan(-1);
    const blockStart = css.lastIndexOf('.waifu-card.equipped-border-card.border-color-animated_gradient {', idx);
    expect(blockStart).toBeGreaterThan(-1);
    const block = css.slice(blockStart, css.indexOf('\n}\n', blockStart));
    expect(block).toContain('content-visibility: visible');
  });

  it('filhos continuam acima do anel com fundo opaco', () => {
    expect(css).toContain('.waifu-card.equipped-border-card.border-color-animated_gradient > .card-info');
    expect(css).toContain('.waifu-card.equipped-border-card.border-color-animated_gradient > .card-img-wrapper');
    expect(css).toMatch(/\.waifu-card\.equipped-border-card > \* \{\s*position: relative;\s*z-index: 1;/);
  });

  it('feedback #219 — nenhuma regra doadora animated_gradient após o conic apaga o background', () => {
    const conicIdx = css.indexOf('from var(--shop-border-angle, 0deg)');
    expect(conicIdx).toBeGreaterThan(-1);
    const after = css.slice(conicIdx);
    // Regras do bloco doador (selector + { ... }) após o conic: animated não
    // pode declarar background: transparent !important (era a regressão #219);
    // gradient continua transparente, pois o anel dele vem do ::before.
    const donorBlocks = [...after.matchAll(/\.waifu-card\.equipped-border-card\.shop-border-donor\.border-color-(animated_gradient|gradient) \{\s*([^}]*)\}/g)];
    expect(donorBlocks.length).toBeGreaterThanOrEqual(2);
    for (const [, mode, body] of donorBlocks) {
      if (!body.includes('border-color: transparent')) continue; // ex.: prefers-reduced-motion
      expect(body).toContain('padding: var(--shop-border-pad, 5px) !important;');
      if (mode === 'animated_gradient') {
        expect(body).not.toContain('background: transparent !important;');
      } else {
        expect(body).toContain('background: transparent !important;');
      }
    }
  });

  it('cachebuster do retro-theme.css bumpado nos HTMLs', () => {
    expect(userHtml).toContain('/css/retro-theme.css?v=20270102-animated-gradient-donor');
    expect(userHtml).not.toContain('retro-theme.css?v=20261230-destaque-pasta');
    for (const file of fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.html'))) {
      const html = fs.readFileSync(path.join(root, 'public', file), 'utf-8');
      expect(html, file).toContain('/css/retro-theme.css?v=20270102-animated-gradient-donor');
      expect(html, file).not.toContain('/css/retro-theme.css?v=20270101-harem-ranks');
    }
  });
});
