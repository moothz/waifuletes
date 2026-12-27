import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

describe('Histórico de Zinthos — card do Resumo (user.js)', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf-8');
  const html = fs.readFileSync(path.resolve(process.cwd(), 'public/user.html'), 'utf-8');
  const fnText = src.slice(
    src.indexOf('function renderZinthosHistory'),
    src.indexOf('function renderHaremSummary'),
  );

  function render(data: any) {
    const els: Record<string, any> = {};
    const getEl = (id: string) =>
      (els[id] ??= { textContent: '', innerHTML: '', style: {} as Record<string, string> });
    const ctx = vm.createContext({
      document: { getElementById: getEl },
      escapeHtml: (s: any) => String(s),
      console,
    });
    vm.runInContext(`${fnText}\nrenderZinthosHistory(${JSON.stringify(data)});`, ctx);
    return els;
  }

  it('user.html tem o card, pills, fonte e cachebuster novo', () => {
    expect(html).toContain('id="zinthos-history-chart"');
    expect(html).toContain('id="zinthos-history-stats"');
    expect(html).toContain('id="zinthos-history-total-badge"');
    expect(html).toContain('data-zh-range="7d"');
    expect(html).toContain('data-zh-range="30d"');
    expect(html).toContain('data-zh-range="90d"');
    expect(html).toContain('id="zinthos-history-source"');
    expect(html).toContain('value="sale"');
    expect(html).toContain('/js/user.js?v=20261227-zinthos-history');
    expect(html).not.toContain('/js/user.js?v=20261225-cancelar-sugestao');
  });

  it('renderiza SVG com uma barra por dia, total e média/pico', () => {
    const els = render({
      range: '7d',
      source: 'all',
      days: [
        { date: '2026-12-21', total: 0 },
        { date: '2026-12-22', total: 900 },
        { date: '2026-12-23', total: 0 },
        { date: '2026-12-24', total: 0 },
        { date: '2026-12-25', total: 300 },
        { date: '2026-12-26', total: 0 },
        { date: '2026-12-27', total: 1250 },
      ],
      total: 2450,
      averagePerDay: 350,
      peak: { date: '2026-12-27', total: 1250 },
    });
    const out = els['zinthos-history-chart'].innerHTML;
    expect(out).toContain('<svg');
    expect((out.match(/<rect /g) || []).length).toBe(7);
    expect(out).toContain('2026-12-27: 1.250 Zinthos');
    expect(els['zinthos-history-total-badge'].textContent).toBe('2.450 Zinthos');
    expect(els['zinthos-history-stats'].innerHTML).toContain('350');
    expect(els['zinthos-history-stats'].innerHTML).toContain('27/12');
  });

  it('total zero mostra estado vazio, sem SVG', () => {
    const els = render({
      range: '7d',
      source: 'all',
      days: Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${21 + i}`, total: 0 })),
      total: 0,
      averagePerDay: 0,
      peak: { date: '', total: 0 },
    });
    expect(els['zinthos-history-chart'].innerHTML).not.toContain('<svg');
    expect(els['zinthos-history-chart'].innerHTML).toContain('Nenhum Zinthos');
  });
});
