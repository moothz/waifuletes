import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(process.cwd());
const src = fs.readFileSync(path.join(root, 'public/js/user.js'), 'utf-8');
const html = fs.readFileSync(path.join(root, 'public/user.html'), 'utf-8');
const css = fs.readFileSync(path.join(root, 'public/css/retro-theme.css'), 'utf-8');
const modal = fs.readFileSync(path.join(root, 'public/js/suggestion-modal.js'), 'utf-8');

describe('Mensagens do harém — frontend (issue #307)', () => {
  it('aba Msgs fica entre Inventário e Configurações, com cachebusters novos', () => {
    const inv = html.indexOf('data-subtab="subtab-harem-inventory"');
    const msgs = html.indexOf('data-subtab="subtab-harem-messages"');
    const settings = html.indexOf('data-subtab="subtab-harem-settings"');
    expect(inv).toBeGreaterThan(-1);
    expect(msgs).toBeGreaterThan(inv);
    expect(settings).toBeGreaterThan(msgs);
    expect(html).toContain('id="harem-messages-list"');
    expect(html).toContain('user.js?v=20261230-zinthos-oferta-refresh');
    expect(html).toContain('retro-theme.css?v=20261229-bubble-absolute');
  });

  it('admin +Msg: botão, modal, select ordenado e insert manual', () => {
    const adminHtml = fs.readFileSync(path.join(root, 'public/admin.html'), 'utf-8');
    const adminJs = fs.readFileSync(path.join(root, 'public/js/admin.js'), 'utf-8');
    expect(adminJs).toContain('data-action="send-message"');
    expect(adminJs).toContain("'send-message': () => openAdminSendMessageModal");
    expect(adminHtml).toContain('id="modal-admin-send-message"');
    expect(adminHtml).toContain('id="admin-send-msg-character"');
    expect(adminHtml).toContain('id="admin-send-msg-text"');
    expect(adminJs).toContain('/harem-message-options');
    expect(adminJs).toContain('SOULMATE');
    expect(adminJs).toContain('HAREM_MSG_RARITY_STYLE');
  });

  it('bubble tem animação flutuante e some com prefers-reduced-motion', () => {
    expect(css).toContain('.harem-message-bubble');
    expect(css).toContain('@keyframes harem-bubble-float');
    expect(css).toContain('prefers-reduced-motion');
  });

  it('bubble fica por cima, ancorada no superior direito com 40% dentro do card', () => {
    const bubbleRule = css.slice(css.indexOf('.waifu-card > .harem-message-bubble'), css.indexOf('.harem-message-bubble-tail'));
    expect(bubbleRule).toContain('.waifu-card > .harem-message-bubble');
    expect(bubbleRule).toContain('position: absolute');
    expect(bubbleRule).toContain('top: 10px');
    expect(bubbleRule).toContain('right: 0');
    expect(bubbleRule).toContain('transform: translateX(60%)');
    expect(bubbleRule).not.toContain('left: 50%');
    expect(bubbleRule).not.toContain('top: -14px');
    expect(css).toContain('.waifu-card:has(> .harem-message-bubble) { overflow: visible; z-index: 5; }');
    expect(css).toContain('.harem-message-bubble-text { overflow-wrap: anywhere; word-break: break-word; }');
    expect(css).toContain('0%, 100% { transform: translateX(60%)');
  });

  it('botão de mensagem fica no superior direito, abaixo do badge de chaves', () => {
    const iconRule = css.slice(css.indexOf('.waifu-card > .harem-public-msg-icon'), css.indexOf('.harem-public-msg-icon:hover'));
    expect(iconRule).toContain('.waifu-card > .harem-public-msg-icon');
    expect(iconRule).toContain('position: absolute');
    expect(iconRule).toContain('top: 40px');
    expect(iconRule).toContain('right: 6px');
  });

  it('harém público carrega bubble automático ciclando de personagem em personagem', () => {
    expect(src).toContain('function _rotatePublicHaremMessageBubbles');
    expect(src).toContain("_showHaremMessageBubble({ ...next, _public: true, _onDismiss: () => _rotatePublicHaremMessageBubbles() }, 'public-harem-card')");
    expect(src).toContain('window.stopPublicHaremMessageBubbles = stopPublicHaremMessageBubbles');
    const loader = src.slice(src.indexOf('async function loadPublicMessageIcons'), src.indexOf('window.loadPublicMessageIcons = loadPublicMessageIcons'));
    expect(loader).toContain('_rotatePublicHaremMessageBubbles()');
    expect(loader).toContain('_onDismiss: () => _rotatePublicHaremMessageBubbles()');
  });

  it('modal de sugestão tem campo de personalidade ligado ao payload', () => {
    expect(modal).toContain('id="suggest-edit-personality"');
    expect(modal).toContain("...(persChanged ? { suggestedPersonality } : {})");
  });

  it('renderHaremMessagesList mostra texto e botões de like/dislike ativos', () => {
    const fnText = src.slice(
      src.indexOf('function renderHaremMessagesList'),
      src.indexOf('async function loadHaremMessagesTab')
    );
    const els: Record<string, any> = {};
    const getEl = (id: string) => (els[id] ??= { innerHTML: '', style: {} });
    const ctx = vm.createContext({
      document: { getElementById: getEl },
      escapeHtml: (s: any) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
      console,
    });
    vm.runInContext(
      `${fnText}\nrenderHaremMessagesList(document.getElementById('harem-messages-list'), [
        { id: 'm1', characterName: 'Ellen Joe', series: 'ZZZ', isMythic: false, status: 'DONE', reaction: 'LIKE', seenAt: null, text: 'Te mantenho vivo.' },
        { id: 'm2', characterName: 'Pendente', series: 'X', isMythic: false, status: 'PENDING', reaction: null, seenAt: null, text: null },
      ]);`,
      ctx
    );
    const out = els['harem-messages-list'].innerHTML;
    expect(out).toContain('Te mantenho vivo.');
    expect(out).toContain('data-reaction="LIKE"');
    expect(out).toContain('is-active');
    expect(out).not.toContain('Pendente');
    expect(out).toContain('nova');
  });
});
