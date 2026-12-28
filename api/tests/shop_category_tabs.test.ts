import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Feedback #181 / Issue #301 — Lojinha em 3 submenus por categoria.
 * Reusa o sistema de abas já existente (`retro-tabs retro-subtabs` +
 * `activateSubTab()` em user.js, o mesmo do Mercado/Harém): os 3 botões
 * da Lojinha têm `data-subtab` apontando para os painéis de categoria e
 * só a ativa fica visível. Sem JS novo de navegação: `loadShopTab()`
 * continua renderizando as 3 grades (compra/equipar/filtros intactos).
 */

const publicDir = path.resolve(process.cwd(), 'public');
const src = fs.readFileSync(path.join(publicDir, 'js/user.js'), 'utf-8');
const html = fs.readFileSync(path.join(publicDir, 'user.html'), 'utf-8');

function slice(from: string, to: string) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`slice not found: ${from} -> ${to}`);
  return src.slice(a, b);
}

const activateSlice = slice('function activateSubTab', 'function switchTab');

const PANELS = ['shop-cat-consumables', 'shop-cat-backgrounds', 'shop-cat-borders'];

function makeEl(id = '') {
  const classes = new Set<string>();
  const el: any = {
    id,
    dataset: {} as Record<string, string>,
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
  };
  return el;
}

function buildShopTabs() {
  const panels = new Map<string, any>(PANELS.map((id) => [id, makeEl(id)]));
  panels.get('shop-cat-consumables')!.classList.remove('hidden');
  panels.get('shop-cat-backgrounds')!.classList.add('hidden');
  panels.get('shop-cat-borders')!.classList.add('hidden');

  const buttons = PANELS.map((id) => {
    const btn = makeEl();
    btn.dataset.subtab = id;
    if (id === 'shop-cat-consumables') btn.classList.add('active');
    return btn;
  });

  const container = makeEl('shop-category-subtabs');
  container.querySelector = (selector: string) => {
    const match = selector.match(/\[data-subtab="([^"]+)"\]/);
    return buttons.find((b) => b.dataset.subtab === match?.[1]) ?? null;
  };
  container.querySelectorAll = () => buttons;
  container.closest = () => makeEl('tab-market');

  const hashCalls: string[] = [];
  const ctx: any = vm.createContext({
    document: {
      getElementById: (id: string) => {
        if (id === 'shop-category-subtabs') return container;
        return panels.get(id) ?? null;
      },
    },
    updateUrlHash: (...args: any[]) => hashCalls.push(args.join('/')),
    pauseCardSlideshow: () => {},
    activeSlideshowCards: { size: 0, forEach: () => {} },
  });
  vm.runInContext(activateSlice, ctx);
  return { ctx, panels, buttons, hashCalls };
}

describe('Lojinha em 3 submenus (feedback #181)', () => {
  it('user.html tem a barra de subtabs com as 3 categorias e painéis pareados', () => {
    const start = html.lastIndexOf('<div', html.indexOf('id="shop-category-subtabs"'));
    expect(start).toBeGreaterThan(-1);
    const bar = html.slice(start, html.indexOf('id="shop-loading-state"'));
    expect(bar).toContain('retro-tabs retro-subtabs');
    const order = PANELS.map((id) => bar.indexOf(`data-subtab="${id}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(bar).toContain('Consumíveis & Relíquias');
    expect(bar).toContain('Planos de Fundo');
    expect(bar).toContain('Bordas de Personagem');
    // Painéis existem, na ordem, cada um abrigando o grid da sua categoria.
    const pos = PANELS.map((id) => html.indexOf(`id="${id}"`));
    expect(pos.every((i) => i >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(html.slice(pos[0], pos[1])).toContain('id="shop-consumables-grid"');
    expect(html.slice(pos[1], pos[2])).toContain('id="shop-backgrounds-grid"');
    expect(html.slice(pos[2], pos[2] + 4000)).toContain('id="shop-borders-grid"');
    // Estado inicial: só Consumíveis visível, botão ativo.
    const tagStart = (i: number) => html.lastIndexOf('<div', i);
    expect(html.slice(tagStart(pos[0]), pos[0] + 200)).toMatch(/class="shop-section-block subtab-content" id="shop-cat-consumables"/);
    expect(html.slice(tagStart(pos[1]), pos[1] + 200)).toContain('hidden" id="shop-cat-backgrounds"');
    expect(html.slice(tagStart(pos[2]), pos[2] + 200)).toContain('hidden" id="shop-cat-borders"');
  });

  it('activateSubTab mostra só Bordas e marca o botão ativo', () => {
    const { ctx, panels, buttons } = buildShopTabs();
    vm.runInContext("activateSubTab('shop-category-subtabs', 'shop-cat-borders', false)", ctx);
    expect(panels.get('shop-cat-borders')!.classList.contains('hidden')).toBe(false);
    expect(panels.get('shop-cat-consumables')!.classList.contains('hidden')).toBe(true);
    expect(panels.get('shop-cat-backgrounds')!.classList.contains('hidden')).toBe(true);
    expect(buttons.find((b) => b.dataset.subtab === 'shop-cat-borders')!.classList.contains('active')).toBe(true);
    expect(buttons.find((b) => b.dataset.subtab === 'shop-cat-consumables')!.classList.contains('active')).toBe(false);
  });

  it('trocar para Planos de Fundo e voltar para Consumíveis reverte visibilidade', () => {
    const { ctx, panels } = buildShopTabs();
    vm.runInContext("activateSubTab('shop-category-subtabs', 'shop-cat-backgrounds', false)", ctx);
    expect(panels.get('shop-cat-backgrounds')!.classList.contains('hidden')).toBe(false);
    expect(panels.get('shop-cat-borders')!.classList.contains('hidden')).toBe(true);

    vm.runInContext("activateSubTab('shop-category-subtabs', 'shop-cat-consumables', false)", ctx);
    expect(panels.get('shop-cat-consumables')!.classList.contains('hidden')).toBe(false);
    expect(panels.get('shop-cat-backgrounds')!.classList.contains('hidden')).toBe(true);
    expect(panels.get('shop-cat-borders')!.classList.contains('hidden')).toBe(true);
  });

  it('troca de categoria da Lojinha não altera o hash da URL', () => {
    const { ctx, hashCalls } = buildShopTabs();
    vm.runInContext("activateSubTab('shop-category-subtabs', 'shop-cat-borders', true)", ctx);
    expect(hashCalls).toHaveLength(0);
  });
});
