import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Feedback #214: grade de rankings com Maiores Haréns (quantidade) e
 * Haréns mais Valiosos (pontos), sem Maiores Fortunas, com subtítulos.
 */
describe('Grade de rankings: haréns por quantidade e por pontos', () => {
  const publicDir = path.resolve(process.cwd(), 'public');

  for (const htmlFile of ['index.html', 'user.html']) {
    it(`${htmlFile}: ordem Maiores Haréns, Valiosos, Zinthos Atual, Semana`, () => {
      const html = fs.readFileSync(path.join(publicDir, htmlFile), 'utf-8');
      const order = [
        'tbody-ranking-harem',
        'tbody-ranking-waifus',
        'tbody-ranking-zinthos"',
        'tbody-ranking-zinthos-weekly',
      ];
      const positions = order.map((id) => html.indexOf(id));
      expect(positions.every((p) => p >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      expect(html).toContain('>Maiores Haréns<');
      expect(html).toContain('>Haréns mais Valiosos<');
      expect(html).not.toContain('tbody-ranking-fortunes');
      expect(html).not.toContain('>Maiores Fortunas<');
      expect(html).toContain('Os harems com mais personagens diferentes!');
      expect(html).toContain('Os haréms com a maior pontuação baseada em raridade e número de chaves');
      expect(html).toContain('No momento, testes são os maiores detentores de zinthos');
      expect(html).toContain('Nessa semana, esses são os que mais movimentaram zinthos');
    });
  }

  for (const jsFile of ['js/home.js', 'js/user.js']) {
    it(`${jsFile}: busca sort=count e sort=points, sem period=all de fortunas`, () => {
      const js = fs.readFileSync(path.join(publicDir, jsFile), 'utf-8');
      expect(js).toContain('/leaderboard/harem?sort=count&limit=25');
      expect(js).toContain('/leaderboard/harem?sort=points&limit=25');
      expect(js).not.toContain('period=all');
      expect(js).not.toContain('tbody-ranking-fortunes');
      expect(js).toContain("renderHaremTable(tbodyHarem");
      expect(js).toContain("renderHaremTable(tbodyWaifus");
    });
  }

  it('subtítulo tem regra CSS própria', () => {
    const css = fs.readFileSync(path.join(publicDir, 'css/retro-theme.css'), 'utf-8');
    expect(css).toContain('.ranking-subtitle');
  });
});
