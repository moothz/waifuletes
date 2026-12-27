import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Issue #291 (feedback #163): o badge de "Comunidade" só aparecia ao abrir
// a aba. updateChatBadges() foi extraída de renderPeople() e prefetchChatBadges()
// busca só o total na entrada (fail-soft, sem som/polling/render), reaproveitando
// a requisição em voo via fetchChatList().
const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/chat.js'), 'utf8');

function extract(from: string, to: string): string {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`trecho não encontrado: ${from} .. ${to}`);
  return src.slice(start, end);
}

function makeBadge() {
  const classes = new Set<string>();
  return {
    textContent: '0',
    classList: {
      toggle: (name: string, force: boolean) => { if (force) classes.add(name); else classes.delete(name); },
      contains: (name: string) => classes.has(name),
    },
  };
}

function buildContext(opts: { id?: string; token?: string; getJsonImpl?: (p: string) => Promise<any> }) {
  const tabBadge = makeBadge();
  const subBadge = makeBadge();
  const byId: Record<string, any> = {
    'chat-tab-badge': tabBadge,
    'chat-private-badge': subBadge,
  };
  const calls: string[] = [];
  const sandbox: any = {
    console,
    Set,
    encodeURIComponent,
    document: {
      getElementById: (id: string) => byId[id],
      querySelectorAll: () => [],
    },
    ownerId: () => opts.id ?? 'owner1',
    ownerToken: () => opts.token ?? 'tok',
    getJson: async (p: string) => {
      calls.push(p);
      return opts.getJsonImpl ? opts.getJsonImpl(p) : { success: true, data: { threads: [], blocked: [], unreadTotal: 2, requests: 1 } };
    },
    toast: () => {},
    playSound: () => {},
    renderPeople: () => {},
    pendingListRequest: null,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    extract('  function updateChatBadges', '  function renderPeople') +
      extract('  function fetchChatList()', '  async function loadList()') +
      extract('  async function loadList()', '  function renderConvActions'),
    sandbox,
  );
  return { sandbox, tabBadge, subBadge, calls };
}

describe('chat badge na entrada (feedback #163)', () => {
  it('updateChatBadges mostra os dois badges com a soma e esconde com zero', () => {
    const { tabBadge, subBadge, sandbox } = buildContext({});
    sandbox.updateChatBadges(3);
    expect(tabBadge.textContent).toBe('3');
    expect(subBadge.textContent).toBe('3');
    expect(tabBadge.classList.contains('hidden')).toBe(false);
    sandbox.updateChatBadges(0);
    expect(tabBadge.textContent).toBe('0');
    expect(tabBadge.classList.contains('hidden')).toBe(true);
    expect(subBadge.classList.contains('hidden')).toBe(true);
  });

  it('updateChatBadges teto em 99+', () => {
    const { tabBadge, sandbox } = buildContext({});
    sandbox.updateChatBadges(150);
    expect(tabBadge.textContent).toBe('99+');
  });

  it('prefetchChatBadges soma unreadTotal + requests sem renderizar nem tocar', async () => {
    const { tabBadge, sandbox, calls } = buildContext({});
    await sandbox.prefetchChatBadges();
    expect(calls).toEqual(['']);
    expect(tabBadge.textContent).toBe('3');
  });

  it('prefetchChatBadges sem token não faz requisição', async () => {
    const { calls, sandbox } = buildContext({ token: '' });
    await sandbox.prefetchChatBadges();
    expect(calls).toEqual([]);
  });

  it('prefetchChatBadges falha de API é fail-soft e mantém badge escondido', async () => {
    const { tabBadge, sandbox } = buildContext({ getJsonImpl: async () => ({ success: false }) });
    await expect(sandbox.prefetchChatBadges()).resolves.toBeUndefined();
    expect(tabBadge.textContent).toBe('0');
  });

  it('prefetchChatBadges exceção é fail-soft', async () => {
    const { sandbox } = buildContext({ getJsonImpl: async () => { throw new Error('rede'); } });
    await expect(sandbox.prefetchChatBadges()).resolves.toBeUndefined();
  });

  it('loadList logo após o pré-fetch em voo não duplica a requisição', async () => {
    let release!: (v: any) => void;
    const gate = new Promise<any>((resolve) => { release = resolve; });
    const { calls, sandbox } = buildContext({ getJsonImpl: () => gate });
    const prefetch = sandbox.prefetchChatBadges();
    const list = sandbox.loadList();
    release({ success: true, data: { threads: [], blocked: [], unreadTotal: 0, requests: 0 } });
    await Promise.all([prefetch, list]);
    expect(calls).toHaveLength(1);
  });

  it('renderPeople usa updateChatBadges (sem duplicar a escrita dos badges)', () => {
    expect(src).toContain('updateChatBadges(total);');
    expect(src).not.toContain("document.getElementById('chat-tab-badge')\n    const subBadge");
  });

  it('DOMContentLoaded chama o pré-fetch e o cachebuster foi bumpado', () => {
    const dcl = extract("document.addEventListener('DOMContentLoaded'", '})();');
    expect(dcl).toContain('prefetchChatBadges();');
    const html = fs.readFileSync(path.resolve(process.cwd(), 'public/user.html'), 'utf8');
    expect(html).toContain('/js/chat.js?v=20261227-badge-comunidade');
  });
});
