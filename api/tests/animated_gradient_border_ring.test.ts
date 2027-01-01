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

  it('cachebuster do retro-theme.css bumpado nos HTMLs', () => {
    expect(userHtml).toContain('/css/retro-theme.css?v=20270101-animated-gradient-ring');
    expect(userHtml).not.toContain('retro-theme.css?v=20261230-destaque-pasta');
  });
});
