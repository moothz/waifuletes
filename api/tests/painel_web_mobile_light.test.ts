import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Feedback #161: em viewport estreita o slideshow (observer + timer por card)
 * congela o mobile em haréns grandes. E o refresh do dono deve pedir o
 * payload leve (`light=1`), sem `imageUrls[]`.
 */
describe('Painel web mobile — slideshow off e payload leve (feedback #161)', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf-8');
  const html = fs.readFileSync(path.resolve(process.cwd(), 'public/user.html'), 'utf-8');

  const fnText = src.slice(
    src.indexOf('function initCardSlideshow'),
    src.indexOf('/** Linha discreta com a data do casamento')
  );

  function runSlideshow(narrow: boolean) {
    const started: any[] = [];
    const ctx = vm.createContext({
      window: {
        matchMedia: (q: string) => ({ matches: narrow && q === '(max-width: 768px)', media: q }),
      },
      activeSlideshowCards: new Set(),
      getSlideshowObserver: () => null,
      startCardSlideshow: (card: any) => started.push(card),
      console,
    });
    const card = { _slideshowData: null };
    const imgEl = { getAttribute: () => 'a.jpg', src: 'a.jpg' };
    vm.runInContext(
      `${fnText}\nconst __card = ${JSON.stringify(card)};\nconst __img = { getAttribute: () => 'a.jpg', src: 'a.jpg' };\ninitCardSlideshow(__card, __img, ['a.jpg', 'b.jpg'], false);`,
      ctx
    );
    return { startedCount: started.length, activeCount: (ctx as any).activeSlideshowCards.size };
  }

  it('viewport estreita (≤768px): não registra slideshow nem timer', () => {
    expect(runSlideshow(true)).toEqual({ startedCount: 0, activeCount: 0 });
  });

  it('viewport larga: slideshow continua registrando (desktop inalterado)', () => {
    expect(runSlideshow(false)).toEqual({ startedCount: 1, activeCount: 1 });
  });

  it('refreshOwnerHeavyData pede harém e wishlist com light=1', () => {
    const block = src.slice(
      src.indexOf('async function refreshOwnerHeavyData'),
      src.indexOf('function setOwnerHeavyLoadingPlaceholders')
    );
    expect(block).toContain('/harem?${heavyToken}&limit=0&light=1');
    expect(block).toContain('/wishlist?${heavyToken}&limit=0&light=1');
    expect(block).not.toContain('limit=0`');
  });

  it('user.html usa o cachebuster do user.js leve', () => {
    expect(html).toContain('/js/user.js?v=20261227-foto-referencia-casamento');
  });
});
