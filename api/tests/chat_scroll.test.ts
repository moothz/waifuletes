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
