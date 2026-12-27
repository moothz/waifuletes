import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Issue #208 (feedback #94): nos chats privados e no público, qualquer lote
// novo no polling puxava a tela para o fim, impedindo ler mensagens antigas.
// Causa: `if (atBottom || data.messages.length) scrollTop = scrollHeight`
// anulava a guarda stickToBottom(). Correção: rolar só quando atBottom
// (medido antes de anexar as mensagens).
const src = fs.readFileSync(path.resolve(process.cwd(), 'public/js/chat.js'), 'utf8');

function extract(from: string, to: string): string {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`trecho não encontrado: ${from} .. ${to}`);
  return src.slice(start, end);
}

function makeEl() {
  return {
    innerHTML: '',
    textContent: '',
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 200,
  };
}

function buildContext(responses: Record<string, any>) {
  const convEl = makeEl();
  const publicEl = makeEl();
  const byId: Record<string, any> = {
    'chat-conv-messages': convEl,
    'chat-conv-peer': makeEl(),
    'chat-public-messages': publicEl,
  };
  const sandbox: any = {
    console,
    Set,
    encodeURIComponent,
    document: {
      getElementById: (id: string) => byId[id],
      querySelector: () => null,
    },
    // Stub de anexação: simula crescimento do conteúdo sem tocar no scroll.
    appendMessages: (container: any) => {
      container.scrollHeight += 500;
      return 0;
    },
    wireMessageActions: () => {},
    renderConvActions: () => {},
    resetGrouping: () => {},
    playSound: () => {},
    toast: () => {},
    getJson: async (p: string) => responses[p],
    peer: 'peer1',
    convState: null,
    convSince: '',
    roomSince: '',
    convSeen: new Set(),
    roomSeen: new Set(),
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    extract('function stickToBottom', '  /* ── agrupamento') +
      extract('async function loadConversation', '  function openConversation') +
      extract('async function loadPublicRoom', '  async function sendPublicMessage'),
    sandbox,
  );
  return { sandbox, convEl, publicEl };
}

const convMsg = { id: 'm1', createdAt: '2026-12-20T10:00:00.000Z' };
const publicMsg = { id: 'p1', createdAt: '2026-12-20T10:00:00.000Z' };

describe('chat scroll (feedback #94)', () => {
  it('não contém o disjunto que anulava stickToBottom', () => {
    expect(src).not.toContain('atBottom || data.messages.length');
    expect(src).not.toContain('atBottom || res.data.messages.length');
    expect(src).toContain('if (atBottom) messagesEl.scrollTop = messagesEl.scrollHeight;');
  });

  it('conversa rolada para cima não é puxada para o fim no poll', async () => {
    const { sandbox, convEl } = buildContext({
      '/with/peer1': {
        success: true,
        data: { state: 'open', canSend: true, peer: { name: 'Peer' }, messages: [convMsg] },
      },
    });
    convEl.scrollHeight = 1000;
    convEl.scrollTop = 0; // distância de 800 do fim: usuário lendo o histórico
    await sandbox.loadConversation();
    expect(convEl.scrollTop).toBe(0);
  });

  it('conversa no fim rola para o fim ao receber mensagens', async () => {
    const { sandbox, convEl } = buildContext({
      '/with/peer1': {
        success: true,
        data: { state: 'open', canSend: true, peer: { name: 'Peer' }, messages: [convMsg] },
      },
    });
    convEl.scrollHeight = 1000;
    convEl.scrollTop = 800; // no fim (distância 0)
    await sandbox.loadConversation();
    expect(convEl.scrollTop).toBe(convEl.scrollHeight);
    expect(convEl.scrollTop).toBe(1500); // após o append simular +500
  });

  it('sala pública rolada para cima não é puxada para o fim no poll', async () => {
    const { sandbox, publicEl } = buildContext({
      '/public': { success: true, data: { messages: [publicMsg] } },
    });
    // Simula poll (roomSince já preenchido): sem reset, elemento mantém o scroll.
    sandbox.roomSince = '2026-12-20T09:00:00.000Z';
    publicEl.scrollHeight = 1000;
    publicEl.scrollTop = 0;
    await sandbox.loadPublicRoom(false);
    expect(publicEl.scrollTop).toBe(0);
  });

  it('sala pública no fim rola para o fim ao receber mensagens', async () => {
    const { sandbox, publicEl } = buildContext({
      '/public': { success: true, data: { messages: [publicMsg] } },
    });
    sandbox.roomSince = '2026-12-20T09:00:00.000Z';
    publicEl.scrollHeight = 1000;
    publicEl.scrollTop = 800;
    await sandbox.loadPublicRoom(false);
    expect(publicEl.scrollTop).toBe(publicEl.scrollHeight);
  });

  it('abertura da sala pública (reset) vai para o fim', async () => {
    const { sandbox, publicEl } = buildContext({
      '/public': { success: true, data: { messages: [publicMsg] } },
    });
    await sandbox.loadPublicRoom(true);
    expect(publicEl.scrollTop).toBe(publicEl.scrollHeight);
    expect(publicEl.scrollTop).toBeGreaterThan(0);
  });
});

describe('chat histórico para trás (feedback #157)', () => {
  function buildOlderContext() {
    const el: any = {
      innerHTML: '', textContent: '', scrollTop: 0, scrollHeight: 1000, clientHeight: 200,
      dataset: {}, listeners: {} as Record<string, Function[]>,
      addEventListener(name: string, fn: Function) { (this.listeners[name] ??= []).push(fn); },
    };
    const sandbox: any = {
      console, Set, encodeURIComponent, WeakMap, Date,
      document: { getElementById: () => el, querySelector: () => null },
      toast: () => {},
      wireMessageActions: () => {},
      // Simula o prepend: conteúdo cresce 400px e as mensagens entram no `seen`.
      prependMessages: (container: any, messages: any[], _refs: any, seen: Set<string>) => {
        container.scrollHeight += 400;
        messages.forEach((m: any) => seen.add(m.id));
      },
      GROUP_WINDOW_MS: 5 * 60 * 1000,
      authorKey: (m: any) => (m.author && m.author.publicId) || (m.mine ? 'me' : 'peer'),
      lastByContainer: new WeakMap(),
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(extract('  async function loadOlder(', '  function attachOlderScroll'), sandbox);
    vm.runInContext(extract('  function attachOlderScroll', '  /* ── composer'), sandbox);
    return { sandbox, el };
  }

  it('prepend preserva a posição de rolagem (scrollTop cresce com o conteúdo novo)', async () => {
    const { sandbox, el } = buildOlderContext();
    el.scrollTop = 0; el.scrollHeight = 1000;
    let fetched: any = null;
    const state = { loading: false, oldest: { createdAt: '2026-12-20T09:00:00.000Z', id: 'old1' }, hasMore: true };
    const seen = new Set(['new1']);
    await sandbox.loadOlder(el, state.oldest, state.hasMore, state.loading,
      (v: boolean) => { state.loading = v; },
      (v: any) => { state.oldest = v; },
      (v: boolean) => { state.hasMore = v; },
      async (oldest: any) => {
        fetched = oldest;
        return { success: true, data: { messages: [{ id: 'old0' }], hasMore: false, oldest: { createdAt: '2026-12-20T08:00:00.000Z', id: 'old0' } } };
      },
      seen, {});
    expect(fetched).toEqual({ createdAt: '2026-12-20T09:00:00.000Z', id: 'old1' });
    expect(el.scrollHeight).toBe(1400);
    expect(el.scrollTop).toBe(400); // mesma mensagem continua visível
    expect(state.hasMore).toBe(false);
    expect(state.oldest.id).toBe('old0');
    expect(seen.has('old0')).toBe(true);
    expect(state.loading).toBe(false);
  });

  it('sem hasMore ou em carregamento, loadOlder não busca', async () => {
    const { sandbox } = buildOlderContext();
    let calls = 0;
    const fetchOlder = async () => { calls++; return { success: true, data: { messages: [] } }; };
    await sandbox.loadOlder({}, { createdAt: 'x', id: '1' }, false, false, () => {}, () => {}, () => {}, fetchOlder, new Set(), {});
    await sandbox.loadOlder({}, { createdAt: 'x', id: '1' }, true, true, () => {}, () => {}, () => {}, fetchOlder, new Set(), {});
    expect(calls).toBe(0);
  });

  it('attachOlderScroll dispara só perto do topo e registra o listener uma vez', () => {
    const { sandbox, el } = buildOlderContext();
    let loads = 0;
    sandbox.attachOlderScroll(el, () => { loads++; });
    sandbox.attachOlderScroll(el, () => { loads += 100; });
    expect(el.listeners.scroll).toHaveLength(1);
    el.scrollTop = 100;
    el.listeners.scroll[0]();
    expect(loads).toBe(0);
    el.scrollTop = 10;
    el.listeners.scroll[0]();
    expect(loads).toBe(1);
  });

  it('prependMessages mantém ordem cronológica ascendente entre balões de autores alternados', () => {
    const rows: any[] = [];
    const makeRow = (id: string) => {
      const bubble = {
        items: [id],
        insertAdjacentHTML(_pos: string, html: string) { this.items.push(html); },
      };
      const row: any = {
        id,
        bubble,
        querySelector: () => bubble,
        get nextElementSibling() {
          const idx = rows.indexOf(row);
          return idx >= 0 && idx + 1 < rows.length ? rows[idx + 1] : null;
        },
        insertAdjacentHTML(pos: string, html: string) {
          if (pos === 'afterend') {
            const idx = rows.indexOf(row);
            rows.splice(idx + 1, 0, makeRow(html));
          }
        },
      };
      return row;
    };
    rows.push(makeRow('existing-new'));
    const container: any = {
      get firstElementChild() { return rows[0] || null; },
      insertAdjacentHTML(pos: string, html: string) {
        if (pos === 'afterbegin') rows.unshift(makeRow(html));
      },
    };
    const sandbox: any = {
      console, Set, Date,
      GROUP_WINDOW_MS: 5 * 60 * 1000,
      authorKey: (m: any) => m.author,
      messageHtml: (m: any) => m.id,
      itemHtml: (m: any) => m.id,
    };
    vm.createContext(sandbox);
    vm.runInContext(extract('  function prependMessages(', '  /* Busca o lote anterior'), sandbox);

    const seen = new Set<string>();
    sandbox.prependMessages(container, [
      { id: 'm1', author: 'a', createdAt: '2026-12-20T10:00:00.000Z' },
      { id: 'm2', author: 'a', createdAt: '2026-12-20T10:01:00.000Z' },
      { id: 'm3', author: 'b', createdAt: '2026-12-20T10:02:00.000Z' },
      { id: 'm4', author: 'a', createdAt: '2026-12-20T10:03:00.000Z' },
    ], {}, seen, {});

    expect(rows.map((r) => r.id)).toEqual(['m1', 'm3', 'm4', 'existing-new']);
    expect(rows[0].bubble.items).toEqual(['m1', 'm2']);
  });
});
