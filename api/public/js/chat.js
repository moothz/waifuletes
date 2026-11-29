/* Chat do site (waifuletes#86): aba Chats do user.html.
   Toda a lógica do chat mora aqui; o user.js não é tocado. */
(function () {
  'use strict';

  const TOKEN_RE = /\[\[c:(\d{1,9})\]\]/g;
  const POLL = { list: 10000, conv: 3000, room: 5000 };
  const MAX_BACKOFF = 30000;

  let initialized = false;
  let currentSub = 'subtab-chat-private';
  let peer = null;
  let convState = null;
  let convSince = '';
  let roomSince = '';
  const convSeen = new Set();
  const roomSeen = new Set();
  const timers = { list: null, conv: null, room: null };
  const backoff = { list: 0, conv: 0, room: 0 };

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ownerId() {
    try {
      if (typeof userPublicId !== 'undefined' && userPublicId) return userPublicId;
    } catch (e) {}
    return getCookieLocal('waifu_user_public_id') || getCookieLocal('waifu_public_id') || localStorage.getItem('waifu_user_public_id') || '';
  }

  function ownerToken() {
    try {
      if (typeof userSessionToken !== 'undefined' && userSessionToken) return userSessionToken;
    } catch (e) {}
    const fromUrl = new URLSearchParams(window.location.search).get('token');
    if (fromUrl) return fromUrl;
    const id = ownerId();
    return getCookieLocal(`waifu_session_${id}`) || getCookieLocal('waifu_session') || localStorage.getItem('waifu_session') || '';
  }

  function getCookieLocal(name) {
    const row = document.cookie.split(';').find(c => c.trim().startsWith(`${name}=`));
    return row ? decodeURIComponent(row.split('=').slice(1).join('=')) : '';
  }

  function base() {
    return `/api/web/user/${encodeURIComponent(ownerId())}/chats`;
  }

  function withQuery(path, extra) {
    const q = `token=${encodeURIComponent(ownerToken())}${extra || ''}`;
    return `${base()}${path}${path.includes('?') ? '&' : '?'}${q}`;
  }

  function getJson(path, extra) {
    return Api.get(withQuery(path, extra), {}, { cache: 'no-store' });
  }

  function fmtTime(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return '';
    const now = new Date();
    const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? hm : `${d.toLocaleDateString('pt-BR')} ${hm}`;
  }

  function toast(res) {
    if (res && res.error && res.error.message) Api.showToast(res.error.message, '⚠️');
  }

  /* ── renderização de mensagens ─────────────────────────────────────────── */

  function mentionHtml(numericId, refs, peerId) {
    const c = refs && refs.characters ? refs.characters[numericId] : null;
    if (!c) return '<span class="chat-mention chat-mention-none">@personagem</span>';
    let cls = 'chat-mention-none';
    if (c.ownerPublicId && c.ownerPublicId === ownerId()) cls = 'chat-mention-author';
    else if (c.ownerPublicId && c.ownerPublicId === peerId) cls = 'chat-mention-peer';
    return `<a class="chat-mention ${cls}" href="/character/${encodeURIComponent(c.id)}" target="_blank" rel="noopener">@${esc(c.name)}</a>`;
  }

  function bodyHtml(body, refs, peerId) {
    return String(body || '').split(TOKEN_RE)
      .map((part, i) => {
        if (i % 2 === 1) return mentionHtml(part, refs, peerId);
        return esc(part).replace(/\n/g, '<br>');
      })
      .join('');
  }

  function listingHtml(listing, refs, canOffer) {
    const l = refs && refs.listings ? refs.listings[listing] : null;
    if (!l) return '<div class="chat-listing-card"><em>Classificado indisponível.</em></div>';
    const offer = canOffer && l.status === 'ACTIVE'
      ? `<button type="button" class="btn-retro btn-sm btn-gold chat-offer-btn" data-listing="${esc(l.id)}"><i class="fas fa-hand-holding-heart"></i> Fazer proposta</button>`
      : (l.status !== 'ACTIVE' ? '<span class="chat-listing-off">anúncio encerrado</span>' : '');
    return `
      <div class="chat-listing-card">
        <img src="${esc(l.character.imageUrl || '/media/characters/default.jpg')}" alt="" onerror="handleImgError(this)">
        <div class="chat-listing-info">
          <strong>${esc(l.character.name)}</strong>
          <span>${esc(l.character.series || '')}</span>
          <em>Procura: ${esc(l.interest || '—')}</em>
        </div>
        ${offer}
      </div>`;
  }

  function messageHtml(m, refs, opts) {
    const canOffer = !m.mine && m.kind === 'LISTING';
    const author = opts.showAuthor && m.author
      ? `<button type="button" class="chat-author-btn" data-peer="${esc(m.author.publicId)}" title="Puxar conversa com ${esc(m.author.name)}">${esc(m.author.name)}</button>`
      : '';
    const del = m.mine && opts.canDelete
      ? `<button type="button" class="chat-del-btn" data-msg="${esc(m.id)}" title="Apagar mensagem"><i class="fas fa-trash"></i></button>`
      : '';
    const flag = !m.mine
      ? `<button type="button" class="chat-report-btn" data-msg="${esc(m.id)}" title="Denunciar mensagem"><i class="fas fa-flag"></i></button>`
      : '';
    const content = m.kind === 'LISTING' ? listingHtml(m.listingId, refs, canOffer) : bodyHtml(m.body, refs, opts.peerId);
    return `
      <div class="chat-msg ${m.mine ? 'mine' : ''}" data-id="${esc(m.id)}">
        ${author}
        <div class="chat-bubble">${content}<div class="chat-msg-time">${fmtTime(m.createdAt)}${del}${flag}</div></div>
      </div>`;
  }

  function wireMessageActions(container) {
    container.querySelectorAll('.chat-author-btn').forEach(btn => {
      btn.addEventListener('click', () => openChatWith(btn.dataset.peer));
    });
    container.querySelectorAll('.chat-offer-btn').forEach(btn => {
      btn.addEventListener('click', () => openListingFromChat(btn.dataset.listing, container));
    });
    container.querySelectorAll('.chat-del-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!window.confirm('Apagar esta mensagem da sala pública?')) return;
        const res = await Api.delete(withQuery(`/public/messages/${encodeURIComponent(btn.dataset.msg)}`));
        if (!res.success) toast(res);
        else loadPublicRoom(true);
      });
    });
    container.querySelectorAll('.chat-report-btn').forEach(btn => {
      btn.addEventListener('click', () => openReportMenu(btn));
    });
  }

  const REPORT_REASONS = [
    { value: 'SPAM', label: 'Spam' },
    { value: 'HARASSMENT', label: 'Assédio' },
    { value: 'SCAM', label: 'Golpe' },
    { value: 'INAPPROPRIATE', label: 'Conteúdo inadequado' },
    { value: 'OTHER', label: 'Outro' },
  ];

  function openReportMenu(btn) {
    const msg = btn.closest('.chat-msg');
    if (!msg) return;

    const existing = msg.querySelector('.chat-report-menu');
    if (existing) {
      existing.remove();
      return;
    }

    const menu = document.createElement('div');
    menu.className = 'chat-report-menu';
    menu.innerHTML = REPORT_REASONS
      .map(r => `<button type="button" class="chat-report-option" data-reason="${r.value}">${r.label}</button>`)
      .join('') + '<button type="button" class="chat-report-option chat-report-cancel">Cancelar</button>';
    msg.appendChild(menu);

    menu.addEventListener('click', async (event) => {
      const option = event.target.closest('.chat-report-option');
      if (!option || option.classList.contains('chat-report-cancel')) {
        menu.remove();
        return;
      }
      menu.querySelectorAll('button').forEach(b => { b.disabled = true; });
      const res = await Api.post(withQuery(`/messages/${encodeURIComponent(btn.dataset.msg)}/report`), {
        token: ownerToken(),
        reason: option.dataset.reason,
      });
      menu.remove();
      if (!res.success) toast(res);
      else Api.showToast('Denúncia enviada para a moderação.', '🚩');
    });
  }

  function openListingFromChat(listingId, container) {
    const card = container.querySelector(`.chat-offer-btn[data-listing="${listingId}"]`);
    const info = card ? card.closest('.chat-listing-card') : null;
    const name = info ? (info.querySelector('strong')?.textContent || 'Personagem') : 'Personagem';
    const interest = info ? (info.querySelector('em')?.textContent || '').replace(/^Procura:\s*/, '') : '';
    const img = info ? info.querySelector('img')?.src : '';
    if (typeof openOfferModal === 'function') openOfferModal(listingId, name, img, interest);
    else Api.showToast('Abra a aba Classificados para fazer a proposta.', 'ℹ️');
  }

  function stickToBottom(el) {
    const threshold = 60;
    return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
  }

  /* ── composer (menções + classificado) ─────────────────────────────────── */

  function buildComposer(container, onSend, usePeer) {
    container.innerHTML = `
      <div class="chat-mention-popup hidden"></div>
      <div class="chat-listing-chip hidden"></div>
      <div class="chat-composer-row">
        <textarea class="retro-input chat-input" rows="2" maxlength="500" placeholder="Escreva sua mensagem... use @personagem para marcar uma waifu"></textarea>
        <div class="chat-composer-btns">
          <button type="button" class="btn-retro btn-sm chat-btn-listing" title="Anexar um classificado seu"><i class="fas fa-tag"></i> Enviar classificado</button>
          <button type="button" class="btn-retro btn-sm btn-gold chat-btn-send"><i class="fas fa-paper-plane"></i> Enviar</button>
        </div>
      </div>`;

    const textarea = container.querySelector('.chat-input');
    const popup = container.querySelector('.chat-mention-popup');
    const chip = container.querySelector('.chat-listing-chip');
    const picks = new Map();
    const state = { listingId: null };

    function setListing(listing) {
      state.listingId = listing ? listing.id : null;
      if (listing) {
        chip.innerHTML = `<span><i class="fas fa-tag"></i> ${esc(listing.character?.name || 'Classificado')}</span><button type="button" title="Remover">&times;</button>`;
        chip.querySelector('button').addEventListener('click', () => setListing(null));
        chip.classList.remove('hidden');
      } else {
        chip.classList.add('hidden');
        chip.innerHTML = '';
      }
    }

    function closePopup() {
      popup.classList.add('hidden');
      popup.innerHTML = '';
    }

    function insertMention(item) {
      const value = textarea.value;
      const caret = textarea.selectionStart;
      const match = value.slice(0, caret).match(/(^|\s)@([^\s@]{0,30})$/);
      if (!match) return;
      const start = caret - match[2].length - 1;
      textarea.value = value.slice(0, start) + '@' + item.name + ' ' + value.slice(caret);
      textarea.selectionStart = textarea.selectionEnd = start + item.name.length + 2;
      picks.set(item.name, item.numericId);
      closePopup();
      textarea.focus();
    }

    let mentionTimer = null;
    textarea.addEventListener('input', () => {
      clearTimeout(mentionTimer);
      const value = textarea.value.slice(0, textarea.selectionStart);
      const match = value.match(/(^|\s)@([^\s@]{2,30})$/);
      if (!match) {
        closePopup();
        return;
      }
      const term = match[2];
      mentionTimer = setTimeout(async () => {
        const peerParam = usePeer && peer ? `&peer=${encodeURIComponent(peer)}` : '';
        const res = await getJson(`/mentions?q=${encodeURIComponent(term)}${peerParam}`);
        if (!res.success) return;
        const items = (res.data || []).slice(0, 5);
        if (!items.length) {
          closePopup();
          return;
        }
        popup.innerHTML = items.map(item => {
          let cls = 'chat-mention-none';
          if (item.ownerPublicId && item.ownerPublicId === ownerId()) cls = 'chat-mention-author';
          else if (peer && item.ownerPublicId === peer) cls = 'chat-mention-peer';
          const origem = cls === 'chat-mention-author' ? 'seu harém' : cls === 'chat-mention-peer' ? 'harém do outro' : esc(item.series || 'catálogo');
          return `<button type="button" class="chat-mention-item ${cls}" data-numeric="${item.numericId}" data-name="${esc(item.name)}"><span class="chat-mention-name">@${esc(item.name)}</span><span class="chat-mention-origin">${origem}</span></button>`;
        }).join('');
        popup.querySelectorAll('.chat-mention-item').forEach(btn => {
          btn.addEventListener('mousedown', e => e.preventDefault());
          btn.addEventListener('click', () => insertMention({ numericId: Number(btn.dataset.numeric), name: btn.dataset.name }));
        });
        popup.classList.remove('hidden');
      }, 250);
    });
    textarea.addEventListener('blur', () => setTimeout(closePopup, 150));
    textarea.addEventListener('keydown', e => {
      if (e.key === 'Escape') closePopup();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });

    function applyMentions(text) {
      const names = [...picks.keys()].sort((a, b) => b.length - a.length);
      let out = text;
      for (const name of names) {
        out = out.split('@' + name).join(`[[c:${picks.get(name)}]]`);
      }
      return out;
    }

    async function send() {
      const text = applyMentions(textarea.value.trim());
      if (!text && !state.listingId) return;
      if ((text.match(TOKEN_RE) || []).length > 5) {
        Api.showToast('Marque no máximo 5 personagens por mensagem.', '⚠️');
        return;
      }
      const payload = { token: ownerToken() };
      if (text) payload.text = text;
      if (state.listingId) payload.listingId = state.listingId;
      const ok = await onSend(payload);
      if (ok) {
        textarea.value = '';
        setListing(null);
        closePopup();
      }
    }

    container.querySelector('.chat-btn-send').addEventListener('click', send);
    container.querySelector('.chat-btn-listing').addEventListener('click', async () => {
      const res = await Api.get(`/api/web/user/${encodeURIComponent(ownerId())}/market/my-listings?token=${encodeURIComponent(ownerToken())}`, {}, { cache: 'no-store' });
      if (!res.success) {
        toast(res);
        return;
      }
      const active = (res.data || []).filter(l => l.status === 'ACTIVE');
      if (!active.length) {
        Api.showToast('Você não tem classificados ativos. Crie um na aba Classificados.', 'ℹ️');
        return;
      }
      chip.classList.remove('hidden');
      chip.innerHTML = active.map(l => `<button type="button" class="chat-listing-option" data-listing="${esc(l.id)}"><i class="fas fa-tag"></i> ${esc(l.character?.name || 'Classificado')}</button>`).join('') + '<button type="button" class="chat-listing-cancel" title="Cancelar">&times;</button>';
      chip.querySelector('.chat-listing-cancel').addEventListener('click', () => setListing(null));
      chip.querySelectorAll('.chat-listing-option').forEach(btn => {
        btn.addEventListener('click', () => {
          const listing = active.find(l => l.id === btn.dataset.listing);
          setListing(listing);
        });
      });
    });

    return { setListing };
  }

  /* ── privados ──────────────────────────────────────────────────────────── */

  function renderPeople(data) {
    const requests = data.threads.filter(t => t.state === 'pending_in');
    const threads = data.threads.filter(t => t.state !== 'pending_in');
    document.getElementById('chat-requests-group').classList.toggle('hidden', requests.length === 0);
    document.getElementById('chat-blocked-group').classList.toggle('hidden', (data.blocked || []).length === 0);

    const personBtn = (t, extra) => {
      const unread = t.unread > 0 ? ` <span class="chat-unread">(${t.unread})</span>` : '';
      return `<button type="button" class="chat-person-btn ${t.unread > 0 ? 'unread' : ''} ${extra || ''}" data-peer="${esc(t.peer.publicId)}"><span class="chat-person-name">${esc(t.peer.name)}</span>${unread}</button>`;
    };

    document.getElementById('chat-requests-list').innerHTML = requests.map(t => personBtn(t, 'request')).join('') || '';
    document.getElementById('chat-threads-list').innerHTML = threads.map(t => {
      const chip = t.state === 'pending_out' ? '<span class="chat-person-chip">aguardando aceite</span>' : '';
      return personBtn(t, '') + chip;
    }).join('') || '<div class="chat-people-empty">Nenhuma conversa ainda. Visitem o harém público de alguém para puxar assunto.</div>';
    document.getElementById('chat-blocked-list').innerHTML = (data.blocked || []).map(b => `
      <div class="chat-person-row">
        <span class="chat-person-name">${esc(b.name)}</span>
        <button type="button" class="btn-retro btn-sm chat-unblock-btn" data-peer="${esc(b.publicId)}">Desbloquear</button>
      </div>`).join('');

    document.querySelectorAll('#chat-requests-list .chat-person-btn, #chat-threads-list .chat-person-btn').forEach(btn => {
      btn.addEventListener('click', () => openConversation(btn.dataset.peer));
    });
    document.querySelectorAll('.chat-unblock-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!window.confirm(`Desbloquear ${btn.closest('.chat-person-row').querySelector('.chat-person-name').textContent}? Vocês poderão trocar novas solicitações.`)) return;
        const res = await Api.delete(withQuery(`/with/${encodeURIComponent(btn.dataset.peer)}/block`));
        if (!res.success) toast(res);
        else loadList();
      });
    });

    const total = (data.unreadTotal || 0) + (data.requests || 0);
    const badge = document.getElementById('chat-tab-badge');
    const subBadge = document.getElementById('chat-private-badge');
    for (const el of [badge, subBadge]) {
      if (!el) continue;
      el.textContent = total > 99 ? '99+' : String(total);
      el.classList.toggle('hidden', total === 0);
    }
  }

  async function loadList() {
    const res = await getJson('');
    if (!res.success) {
      toast(res);
      return;
    }
    renderPeople(res.data);
  }

  function renderConvActions(data) {
    const actions = document.getElementById('chat-conv-actions');
    const buttons = [];
    if (data.state === 'pending_in') {
      buttons.push('<button type="button" class="btn-retro btn-sm btn-gold" data-act="accept"><i class="fas fa-check"></i> Aceitar</button>');
      buttons.push('<button type="button" class="btn-retro btn-sm btn-danger" data-act="refuse"><i class="fas fa-times"></i> Recusar</button>');
    } else if (data.state === 'pending_out') {
      buttons.push('<span class="chat-state-note">Solicitação enviada, aguardando resposta.</span>');
      buttons.push('<button type="button" class="btn-retro btn-sm" data-act="cancel"><i class="fas fa-times"></i> Cancelar</button>');
    } else if (data.state === 'active') {
      buttons.push('<button type="button" class="btn-retro btn-sm btn-danger" data-act="cancel" title="Apaga a conversa; para voltar a conversar é preciso nova solicitação"><i class="fas fa-broom"></i> Cancelar chat</button>');
      buttons.push('<button type="button" class="btn-retro btn-sm" data-act="block"><i class="fas fa-ban"></i> Bloquear</button>');
    } else if (data.blockedByMe) {
      buttons.push('<span class="chat-state-note">Você bloqueou este jogador.</span>');
      buttons.push('<button type="button" class="btn-retro btn-sm" data-act="unblock"><i class="fas fa-lock-open"></i> Desbloquear</button>');
    } else if (!data.canSend) {
      buttons.push('<span class="chat-state-note">Este jogador não aceita mensagens.</span>');
    }
    actions.innerHTML = buttons.join('');

    actions.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.act;
        const path = `/with/${encodeURIComponent(peer)}`;
        if (act === 'block' && !window.confirm(`Bloquear ${document.getElementById('chat-conv-peer').textContent}? A conversa será apagada e nenhum dos dois poderá mandar mensagem até você desbloquear.`)) return;
        if ((act === 'cancel' || act === 'refuse') && !window.confirm(act === 'refuse' ? 'Recusar esta solicitação de mensagem?' : 'Cancelar o chat? A conversa some para os dois lados e será preciso nova solicitação para voltar.')) return;
        let res;
        if (act === 'accept') res = await Api.post(withQuery(`${path}/accept`), { token: ownerToken() });
        else if (act === 'block') res = await Api.post(withQuery(`${path}/block`), { token: ownerToken() });
        else if (act === 'unblock') res = await Api.delete(withQuery(`${path}/block`));
        else res = await Api.delete(withQuery(path));
        if (!res.success) {
          toast(res);
          return;
        }
        if (act === 'cancel' || act === 'refuse' || act === 'block') {
          closeConversation();
        } else {
          await loadConversation();
        }
        loadList();
      });
    });
  }

  async function loadConversation() {
    if (!peer) return;
    const since = convSince ? `&since=${encodeURIComponent(convSince)}` : '';
    const res = await getJson(`/with/${encodeURIComponent(peer)}`, since);
    if (!res.success) {
      toast(res);
      return;
    }
    const data = res.data;
    convState = data.state;
    const messagesEl = document.getElementById('chat-conv-messages');
    if (!convSince) {
      messagesEl.innerHTML = '';
      convSeen.clear();
    }
    const atBottom = stickToBottom(messagesEl);
    for (const m of data.messages) {
      if (convSeen.has(m.id)) continue;
      convSeen.add(m.id);
      messagesEl.insertAdjacentHTML('beforeend', messageHtml(m, data, { peerId: peer }));
    }
    if (data.messages.length) convSince = data.messages[data.messages.length - 1].createdAt;
    wireMessageActions(messagesEl);
    if (atBottom || data.messages.length) messagesEl.scrollTop = messagesEl.scrollHeight;

    document.getElementById('chat-conv-peer').textContent = data.peer.name;
    renderConvActions(data);
    const composer = document.querySelector('#chat-composer-private .chat-input');
    if (composer) {
      composer.disabled = !data.canSend;
      composer.placeholder = data.state === 'none'
        ? 'Primeira mensagem vira solicitação de mensagem'
        : 'Escreva sua mensagem... use @personagem para marcar uma waifu';
    }
  }

  function openConversation(peerPublicId) {
    initChat();
    peer = peerPublicId;
    convSince = '';
    convSeen.clear();
    document.getElementById('chat-conv-empty').classList.add('hidden');
    document.getElementById('chat-conv-body').classList.remove('hidden');
    loadConversation();
    syncPolling();
  }

  function closeConversation() {
    peer = null;
    convSince = '';
    convSeen.clear();
    document.getElementById('chat-conv-body').classList.add('hidden');
    document.getElementById('chat-conv-empty').classList.remove('hidden');
    syncPolling();
  }

  async function sendPrivateMessage(payload) {
    const res = await Api.post(withQuery(`/with/${encodeURIComponent(peer)}/messages`), payload);
    if (!res.success) {
      toast(res);
      return false;
    }
    await loadConversation();
    loadList();
    return true;
  }

  /* ── sala pública ──────────────────────────────────────────────────────── */

  async function loadPublicRoom(reset) {
    if (reset) {
      document.getElementById('chat-public-messages').innerHTML = '';
      roomSeen.clear();
      roomSince = '';
    }
    const since = roomSince ? `&since=${encodeURIComponent(roomSince)}` : '';
    const res = await getJson('/public', since);
    if (!res.success) {
      toast(res);
      return;
    }
    const messagesEl = document.getElementById('chat-public-messages');
    const atBottom = stickToBottom(messagesEl);
    for (const m of res.data.messages) {
      if (roomSeen.has(m.id)) continue;
      roomSeen.add(m.id);
      messagesEl.insertAdjacentHTML('beforeend', messageHtml(m, res.data, { showAuthor: true, canDelete: true }));
    }
    if (res.data.messages.length) roomSince = res.data.messages[res.data.messages.length - 1].createdAt;
    wireMessageActions(messagesEl);
    if (atBottom || res.data.messages.length) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function sendPublicMessage(payload) {
    const res = await Api.post(withQuery('/public/messages'), payload);
    if (!res.success) {
      toast(res);
      return false;
    }
    loadPublicRoom(false);
    return true;
  }

  /* ── polling com backoff ───────────────────────────────────────────────── */

  function schedule(which, fn, baseMs) {
    clearTimeout(timers[which]);
    const delay = Math.min(MAX_BACKOFF, baseMs * (2 ** backoff[which]));
    timers[which] = setTimeout(async () => {
      if (!chatTabActive()) return;
      const before = backoff[which];
      try {
        await fn();
        backoff[which] = 0;
      } catch (e) {
        backoff[which] = before ? Math.min(before + 1, 5) : 1;
      }
      if (chatTabActive()) schedule(which, fn, baseMs);
    }, delay);
  }

  function stopAllPolling() {
    for (const k of Object.keys(timers)) {
      clearTimeout(timers[k]);
      timers[k] = null;
    }
  }

  function chatTabActive() {
    const panel = document.getElementById('private-panel');
    const tab = document.getElementById('tab-chat');
    return Boolean(panel && tab && !panel.classList.contains('hidden') && !tab.classList.contains('hidden'));
  }

  async function refreshListForPoll() {
    if (currentSub !== 'subtab-chat-private') return;
    await loadList();
  }

  function syncPolling() {
    stopAllPolling();
    if (!chatTabActive() || !ownerToken()) return;
    if (currentSub === 'subtab-chat-private') {
      loadList();
      schedule('list', refreshListForPoll, POLL.list);
      if (peer) schedule('conv', loadConversation, POLL.conv);
    } else {
      loadPublicRoom(false);
      schedule('room', () => loadPublicRoom(false), POLL.room);
    }
  }

  /* ── entrada, abas e integrações com o user.js (sem editar o user.js) ─── */

  function activateChatTab(sub) {
    if (typeof window.activateMainTab === 'function') window.activateMainTab('tab-chat', false);
    if (typeof window.activateSubTab === 'function') window.activateSubTab('chat-subtabs', sub || currentSub, false);
    currentSub = sub || currentSub;
    initChat();
    syncPolling();
    if (typeof window.updateUrlHash === 'function') {
      window.updateUrlHash('chats', currentSub === 'subtab-chat-public' ? 'publico' : 'privados');
    }
  }

  function openChatWith(peerPublicId) {
    activateChatTab('subtab-chat-private');
    openConversation(peerPublicId);
  }

  function initChat() {
    if (initialized) return;
    initialized = true;
    buildComposer(document.getElementById('chat-composer-private'), payload => sendPrivateMessage(payload), true);
    buildComposer(document.getElementById('chat-composer-public'), payload => sendPublicMessage(payload), false);
    document.querySelectorAll('#chat-subtabs .retro-subtab').forEach(btn => {
      btn.addEventListener('click', () => {
        currentSub = btn.dataset.subtab;
        syncPolling();
      });
    });
    document.addEventListener('visibilitychange', () => syncPolling());
  }

  const originalNavigateToHash = window.navigateToHash;
  window.navigateToHash = function (hash) {
    const clean = String(hash || '').replace(/^#/, '').toLowerCase().trim();
    if (clean === 'chats' || clean === 'chat' || clean.startsWith('chats/')) {
      const parts = clean.split('/');
      const sub = parts[1];
      if (sub === 'p' && parts[2]) {
        openChatWith(decodeURIComponent(parts[2]));
        return;
      }
      activateChatTab(sub === 'publico' || sub === 'public' ? 'subtab-chat-public' : 'subtab-chat-private');
      return;
    }
    if (typeof originalNavigateToHash === 'function') return originalNavigateToHash(hash);
  };

  const originalRenderNotifications = window.renderNotificationsList;
  window.renderNotificationsList = function () {
    if (typeof originalRenderNotifications === 'function') originalRenderNotifications();
    document.querySelectorAll('#notifications-list .notification-card').forEach(card => {
      const title = card.querySelector('.notification-title span')?.textContent || '';
      if (!title.includes('solicitação de mensagem')) return;
      const userLink = card.querySelector('a[href^="/user/"]');
      if (!userLink) return;
      const actor = decodeURIComponent(userLink.getAttribute('href').split('/').pop() || '');
      if (!actor || card.querySelector('.chat-reply-btn')) return;
      const btn = document.createElement('a');
      btn.className = 'btn-retro btn-sm chat-reply-btn';
      btn.href = `#chats/p/${encodeURIComponent(actor)}`;
      btn.style.textDecoration = 'none';
      btn.innerHTML = '<i class="fas fa-comments"></i> Responder no chat';
      btn.addEventListener('click', () => openChatWith(actor));
      card.querySelector('.notification-links')?.appendChild(btn);
    });
  };

  function maybePublicChatButton() {
    const host = ownerId();
    const header = document.getElementById('user-header');
    const publicPanel = document.getElementById('public-panel');
    const existing = document.getElementById('btn-public-chat');
    const show = Boolean(host && header && publicPanel && !publicPanel.classList.contains('hidden'));
    const savedPublicId = getCookieLocal('waifu_user_public_id') || getCookieLocal('waifu_public_id') || localStorage.getItem('waifu_user_public_id') || '';
    if (show && savedPublicId && savedPublicId !== host) {
      if (!existing) {
        const btn = document.createElement('button');
        btn.id = 'btn-public-chat';
        btn.type = 'button';
        btn.className = 'btn-retro btn-sm';
        btn.style.cssText = 'background:#22c55e;color:#fff;border-color:#16a34a;font-weight:800;';
        btn.innerHTML = '<i class="fas fa-comments"></i> Puxar conversa';
        btn.addEventListener('click', () => {
          window.location.href = `/user/${encodeURIComponent(savedPublicId)}?chatWith=${encodeURIComponent(host)}`;
        });
        header.appendChild(btn);
      }
    } else if (existing) {
      existing.remove();
    }
  }

  function handleChatWithParam() {
    const params = new URLSearchParams(window.location.search);
    const target = params.get('chatWith');
    if (!target) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('chatWith');
    window.history.replaceState(null, '', url.toString());
    openChatWith(target);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const publicPanel = document.getElementById('public-panel');
    if (publicPanel) {
      new MutationObserver(maybePublicChatButton).observe(publicPanel, { attributes: true, attributeFilter: ['class'] });
    }
    const chatTabBtn = document.querySelector('#private-panel .retro-tab[data-tab="tab-chat"]');
    if (chatTabBtn) {
      chatTabBtn.addEventListener('click', () => {
        initChat();
        syncPolling();
        if (typeof window.updateUrlHash === 'function') {
          window.updateUrlHash('chats', currentSub === 'subtab-chat-public' ? 'publico' : 'privados');
        }
      });
    }
    handleChatWithParam();
  });
})();
