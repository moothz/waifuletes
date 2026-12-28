import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Issue #305: confirmDeleteAccount em api/public/js/user.js
// Frase digitada no modal; sem frase exata não há DELETE; sucesso limpa sessão e vai pra home.
describe('confirmDeleteAccount (user.js)', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/user.js'), 'utf8');
  const html = fs.readFileSync(path.resolve(process.cwd(), 'public/user.html'), 'utf8');

  function loadContext(promptValue: string | null, deleteResult: any) {
    const start = src.indexOf('const DELETE_ACCOUNT_CONFIRM_PHRASE');
    const end = src.indexOf('// ========================================================\n// TRANSCENDÊNCIA', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const fnText = src.slice(start, end);
    const calls: any = { delete: [], toasts: [], prompt: [] };
    const ctx: any = {
      console,
      encodeURIComponent,
      Api: {
        showPrompt: async (opts: any) => {
          calls.prompt.push(opts);
          return promptValue;
        },
        showToast: (msg: string, icon?: string) => calls.toasts.push({ msg, icon }),
        showLoading: () => {},
        hideLoading: () => {},
        delete: async (url: string) => {
          calls.delete.push(url);
          return deleteResult;
        },
      },
      performFullLogout: () => {
        calls.loggedOut = true;
      },
      window: { location: { href: '' } },
    };
    ctx.userPublicId = 'pub-test';
    ctx.userSessionToken = 'tok-test';
    vm.createContext(ctx);
    vm.runInContext(fnText, ctx);
    return { ctx, calls };
  }

  it('HTML tem o botão na zona de perigo das Configurações do Harém', () => {
    expect(html).toContain('id="btn-delete-account"');
    expect(html).toContain('onclick="confirmDeleteAccount()"');
    expect(html).toContain('Deletar conta');
  });

  it('cancel no modal (null) não chama a API', async () => {
    const { ctx, calls } = loadContext(null, { success: true });
    await vm.runInContext('confirmDeleteAccount()', ctx);
    expect(calls.delete).toEqual([]);
  });

  it('frase errada não chama a API e avisa', async () => {
    const { ctx, calls } = loadContext('quero deletar', { success: true });
    await vm.runInContext('confirmDeleteAccount()', ctx);
    expect(calls.delete).toEqual([]);
    expect(calls.toasts.some((t: any) => t.msg.includes('incorreta'))).toBe(true);
  });

  it('frase exata chama DELETE com a frase na query e, no sucesso, sai para a home', async () => {
    const { ctx, calls } = loadContext('Quero deletar minha conta', { success: true, data: { freedMarriages: 2 } });
    await vm.runInContext('confirmDeleteAccount()', ctx);
    expect(calls.prompt[0].placeholder).toBe('Quero deletar minha conta');
    expect(calls.delete).toHaveLength(1);
    expect(calls.delete[0]).toContain('/api/web/user/pub-test/account?token=tok-test');
    expect(calls.delete[0]).toContain('confirmPhrase=' + encodeURIComponent('Quero deletar minha conta'));
    expect(calls.loggedOut).toBe(true);
    expect(ctx.window.location.href).toBe('/');
  });

  it('erro da API não sai da página', async () => {
    const { ctx, calls } = loadContext('Quero deletar minha conta', {
      success: false,
      error: { message: 'Frase de confirmação incorreta.' },
    });
    await vm.runInContext('confirmDeleteAccount()', ctx);
    expect(calls.loggedOut).toBeFalsy();
    expect(ctx.window.location.href).toBe('');
  });
});
