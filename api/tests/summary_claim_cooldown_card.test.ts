import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

describe('CD de Casamento por Raridade — card do Resumo (user.js)', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf-8');
  const html = fs.readFileSync(path.resolve(process.cwd(), 'public/user.html'), 'utf-8');
  const fnText = src.slice(
    src.indexOf('function renderClaimCooldownCard'),
    src.indexOf('// Renderiza o pity semanal')
  );

  function render(claimCooldowns: any) {
    const els: Record<string, any> = {};
    const getEl = (id: string) =>
      (els[id] ??= { textContent: '', innerHTML: '', style: {} as Record<string, string> });
    const ctx = vm.createContext({
      document: { getElementById: getEl },
      console,
    });
    vm.runInContext(`${fnText}\nrenderClaimCooldownCard(${JSON.stringify(claimCooldowns)});`, ctx);
    return els;
  }

  const allInactive = {
    active: false,
    remainingSeconds: 0,
    byRarity: {
      COMMON: { active: false, remainingSeconds: 0, retryAfter: null, cooldownSeconds: 1800 },
      UNCOMMON: { active: false, remainingSeconds: 0, retryAfter: null, cooldownSeconds: 2700 },
      RARE: { active: false, remainingSeconds: 0, retryAfter: null, cooldownSeconds: 3600 },
      EPIC: { active: false, remainingSeconds: 0, retryAfter: null, cooldownSeconds: 5400 },
      LEGENDARY: { active: false, remainingSeconds: 0, retryAfter: null, cooldownSeconds: 21600 },
    },
  };

  it('user.html tem o card com os ids esperados e cachebuster novo', () => {
    expect(html).toContain('CD de Casamento por Raridade');
    expect(html).toContain('id="summary-claim-cooldown-list"');
    expect(html).toContain('id="summary-claim-cooldown-badge"');
    expect(html).toMatch(/\/js\/user\.js\?v=\d{8}-[\w-]+"/);
    expect(html).not.toContain('/js/user.js?v=20261220-feedbacks-210"');
  });

  it('todas livres: badge Livre, 5 linhas Disponíveis sem CD total', () => {
    const els = render(allInactive);
    expect(els['summary-claim-cooldown-badge'].textContent).toBe('Livre');
    expect(els['summary-claim-cooldown-badge'].style.background).toBe('#22c55e');
    const htmlOut = els['summary-claim-cooldown-list'].innerHTML;
    expect((htmlOut.match(/Disponível/g) || []).length).toBe(5);
    expect(htmlOut).not.toContain('CD total');
    expect(htmlOut).not.toContain('libera às');
    expect(htmlOut).not.toContain('flex-wrap: wrap');
    expect(htmlOut).toContain('flex-shrink: 0');
    expect(htmlOut).not.toContain('data-claim-cd=');
  });

  it('Incomum em CD: só tempo restante HH:MM, sem segundos, libera nem CD total, badge na mesma linha', () => {
    const payload = JSON.parse(JSON.stringify(allInactive));
    payload.byRarity.UNCOMMON = {
      active: true,
      remainingSeconds: 1870,
      retryAfter: new Date(Date.now() + 1870 * 1000).toISOString(),
      cooldownSeconds: 2700,
    };
    const els = render(payload);
    expect(els['summary-claim-cooldown-badge'].textContent).toBe('1 em CD');
    const htmlOut = els['summary-claim-cooldown-list'].innerHTML;
    expect(htmlOut).toContain('data-claim-cd="UNCOMMON"');
    expect(htmlOut).toContain('>00:31<');
    expect(htmlOut).not.toContain('00:31:10');
    expect(htmlOut).not.toContain('libera às');
    expect(htmlOut).not.toContain('(BRT)');
    expect(htmlOut).not.toContain('CD total');
    expect(htmlOut).not.toContain('flex-wrap: wrap');
    expect(htmlOut).toContain('flex-wrap: nowrap');
    expect(htmlOut).toContain('flex-shrink: 0');
    expect((htmlOut.match(/Disponível/g) || []).length).toBe(4);
  });

  it('Épico em CD: countdown inicial só HH:MM e badge "1 em CD"', () => {
    const payload = JSON.parse(JSON.stringify(allInactive));
    payload.byRarity.EPIC = {
      active: true,
      remainingSeconds: 5400,
      retryAfter: new Date(Date.now() + 5400 * 1000).toISOString(),
      cooldownSeconds: 5400,
    };
    const els = render(payload);
    expect(els['summary-claim-cooldown-badge'].textContent).toBe('1 em CD');
    expect(els['summary-claim-cooldown-badge'].style.background).toBe('#f59e0b');
    const htmlOut = els['summary-claim-cooldown-list'].innerHTML;
    expect(htmlOut).toContain('data-claim-cd="EPIC"');
    expect(htmlOut).toContain('>01:30<');
    expect(htmlOut).not.toContain('01:30:00');
    expect(htmlOut).not.toContain('libera às');
    expect(htmlOut).not.toContain('CD total');
    expect((htmlOut.match(/Disponível/g) || []).length).toBe(4);
  });

  it('null (falha de Redis no backend): estado indisponível, sem crash', () => {
    const els = render(null);
    expect(els['summary-claim-cooldown-badge'].textContent).toBe('Indisponível');
    expect(els['summary-claim-cooldown-list'].innerHTML).toContain('indisponíveis');
  });
});

describe('startSummaryCountdowns — decrementa o CD de casamento', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf-8');
  const startIdx = src.indexOf('function startSummaryCountdowns');
  const fnText = src.slice(startIdx, src.indexOf('// ========================================================', startIdx));

  it('tick decrementa o restante (só HH:MM) e zera para Disponível', () => {
    const els: Record<string, any> = {};
    const getEl = (id: string) =>
      (els[id] ??= { textContent: '', innerHTML: '', style: {} as Record<string, string> });
    const cdEl = { textContent: '', innerHTML: '', style: {} as Record<string, string> };
    let tick: (() => void) | null = null;
    const ctx = vm.createContext({
      document: {
        getElementById: getEl,
        querySelector: (sel: string) => (sel === '[data-claim-cd="EPIC"]' ? cdEl : null),
      },
      setInterval: (cb: () => void) => {
        tick = cb;
        return 1;
      },
      clearInterval: () => {},
      console,
    });
    vm.runInContext(
      `let summaryCountdownInterval = null;\n${fnText}\nstartSummaryCountdowns(3600, 86400, ${JSON.stringify({
        byRarity: { EPIC: { active: true, remainingSeconds: 2, retryAfter: null, cooldownSeconds: 5400 } },
      })});`,
      ctx
    );
    expect(cdEl.textContent).toBe('00:00');
    tick!();
    expect(cdEl.textContent).toBe('00:00');
    tick!();
    expect(cdEl.textContent).toBe('Disponível');
    expect(cdEl.style.background).toBe('#22c55e');
  });
});
