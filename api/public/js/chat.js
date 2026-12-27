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
  let convOldest = null;
  let convHasMore = false;
  let convLoadingOlder = false;
  let lastUnreadTotal = null;
  let roomSince = '';
  let roomOldest = null;
  let roomHasMore = false;
  let roomLoadingOlder = false;
  const convSeen = new Set();
  const roomSeen = new Set();
  const timers = { list: null, conv: null, room: null };
  const backoff = { list: 0, conv: 0, room: 0 };
  let pendingListRequest = null;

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

  const RARITY_EMOJI = { COMMON: '⚪', UNCOMMON: '🟢', RARE: '🔵', EPIC: '🟣', LEGENDARY: '⭐' };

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
          <strong>${RARITY_EMOJI[l.character.baseRarity] ? `<span class="chat-listing-rarity" title="${esc(l.character.baseRarity)}">${RARITY_EMOJI[l.character.baseRarity]}</span> ` : ''}<span class="chat-listing-name">${esc(l.character.name)}</span></strong>
          <span>${esc(l.character.series || '')}</span>
          <em>Procura: ${esc(l.interest || '—')}</em>
        </div>
        ${offer}
      </div>`;
  }

  /* Uma mensagem (conteúdo + hora/ações). Mensagens seguidas do mesmo autor
     entram como vários .chat-item dentro do mesmo .chat-bubble. */
  function itemHtml(m, refs, opts) {
    const canOffer = !m.mine && m.kind === 'LISTING';
    const del = m.mine && opts.canDelete
      ? `<button type="button" class="chat-del-btn" data-msg="${esc(m.id)}" title="Apagar mensagem"><i class="fas fa-trash"></i></button>`
      : '';
    const flag = !m.mine
      ? `<button type="button" class="chat-report-btn" data-msg="${esc(m.id)}" title="Denunciar mensagem"><i class="fas fa-flag"></i></button>`
      : '';
    const text = m.body ? bodyHtml(m.body, refs, opts.peerId) : '';
    const content = m.kind === 'LISTING'
      ? `${text ? `<div class="chat-listing-text">${text}</div>` : ''}${listingHtml(m.listingId, refs, canOffer)}`
      : text;
    const cls = ['chat-item', opts.animate && opts.joined ? 'chat-item-new' : ''].filter(Boolean).join(' ');
    return `<div class="${cls}" data-id="${esc(m.id)}">${content}<div class="chat-msg-time">${fmtTime(m.createdAt)}${del}${flag}</div></div>`;
  }

  function messageHtml(m, refs, opts) {
    const isAdminAuthor = m.author && m.author.name && m.author.name.toLowerCase() === 'moothz';
    const authorLabel = isAdminAuthor
      ? `<span style="color: #dc2626; font-weight: 800;">🛡️ ${esc(m.author.name)}</span>`
      : esc(m.author ? m.author.name : '');
    const author = opts.showAuthor && m.author
      ? `<button type="button" class="chat-author-btn" data-peer="${esc(m.author.publicId)}" title="Puxar conversa com ${esc(m.author.name)}">${authorLabel}</button>`
      : '';
    const cls = ['chat-msg', m.mine ? 'mine' : '', opts.animate ? 'chat-msg-new' : ''].filter(Boolean).join(' ');
    return `
      <div class="${cls}" data-id="${esc(m.id)}">
        ${author}
        <div class="chat-bubble">${itemHtml(m, refs, opts)}</div>
      </div>`;
  }

  function wireMessageActions(container) {
    /* Só liga os botões das mensagens novas: o poll chama isto a cada rodada. */
    const fresh = sel => [...container.querySelectorAll(sel)].filter(btn => {
      if (btn.dataset.wired) return false;
      btn.dataset.wired = '1';
      return true;
    });
    fresh('.chat-author-btn').forEach(btn => {
      btn.addEventListener('click', () => openChatWith(btn.dataset.peer));
    });
    fresh('.chat-offer-btn').forEach(btn => {
      btn.addEventListener('click', () => openListingFromChat(btn.dataset.listing, container));
    });
    fresh('.chat-del-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ok = await Api.showConfirm({
          icon: '🗑️',
          title: 'Apagar Mensagem',
          message: 'Apagar esta mensagem da sala pública?',
          confirmText: 'Apagar',
          cancelText: 'Cancelar',
          confirmClass: 'btn-danger',
        });
        if (!ok) return;
        const res = await Api.delete(withQuery(`/public/messages/${encodeURIComponent(btn.dataset.msg)}`));
        if (!res.success) toast(res);
        else loadPublicRoom(true);
      });
    });
    fresh('.chat-report-btn').forEach(btn => {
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
    const msg = btn.closest('.chat-item');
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
    const name = info ? (info.querySelector('.chat-listing-name')?.textContent || 'Personagem') : 'Personagem';
    const interest = info ? (info.querySelector('em')?.textContent || '').replace(/^Procura:\s*/, '') : '';
    const img = info ? info.querySelector('img')?.src : '';
    if (typeof openOfferModal === 'function') openOfferModal(listingId, name, img, interest);
    else Api.showToast('Abra a aba Classificados para fazer a proposta.', 'ℹ️');
  }

  function stickToBottom(el) {
    const threshold = 60;
    return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
  }

  /* ── agrupamento de mensagens seguidas do mesmo autor ──────────────────── */

  const GROUP_WINDOW_MS = 5 * 60 * 1000;
  const lastByContainer = new WeakMap();

  function authorKey(m) {
    if (m.author && m.author.publicId) return m.author.publicId;
    return m.mine ? 'me' : 'peer';
  }

  /* Devolve o balão da mensagem anterior se esta continua o bloco dela
     (mesmo autor, até 5 min depois); senão null. */
  function groupTarget(container, m) {
    const prev = lastByContainer.get(container);
    const ts = new Date(m.createdAt).getTime();
    if (!prev || !prev.bubble || !prev.bubble.isConnected) return null;
    if (prev.key !== authorKey(m) || !Number.isFinite(ts)) return null;
    const gap = ts - prev.ts;
    return gap >= 0 && gap <= GROUP_WINDOW_MS ? prev.bubble : null;
  }

  function resetGrouping(container) {
    lastByContainer.delete(container);
  }

  /* ── som das mensagens e botão de mudo ─────────────────────────────────── */

  const MUTE_KEY = 'waifu_chat_muted';
  let audioCtx = null;

  function isMuted() {
    return localStorage.getItem(MUTE_KEY) === '1';
  }

  /* Bipe curto gerado na hora (sem arquivo de áudio). 'in' = recebida, 'out' = enviada. */
  function playSound(kind) {
    if (isMuted() || document.hidden) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const notes = kind === 'out' ? [[660, 0]] : [[880, 0], [1320, 0.09]];
      for (const [freq, delay] of notes) {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(kind === 'out' ? 0.05 : 0.09, now + delay + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.16);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(now + delay);
        osc.stop(now + delay + 0.18);
      }
    } catch (e) {}
  }

  function renderMuteButton(btn) {
    const muted = isMuted();
    btn.innerHTML = muted ? '<i class="fas fa-volume-mute"></i>' : '<i class="fas fa-volume-up"></i>';
    btn.title = muted ? 'Ativar sons do chat' : 'Silenciar sons do chat';
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    btn.classList.toggle('muted', muted);
  }

  function buildMuteButton() {
    const tab = document.getElementById('tab-chat');
    if (!tab || document.getElementById('chat-mute-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'chat-mute-btn';
    btn.className = 'chat-mute-btn';
    renderMuteButton(btn);
    btn.addEventListener('click', () => {
      localStorage.setItem(MUTE_KEY, isMuted() ? '0' : '1');
      renderMuteButton(btn);
      if (!isMuted()) playSound('in');
    });
    tab.prepend(btn);
  }

  /* Acrescenta as mensagens novas no container; devolve quantas chegaram de outras pessoas. */
  function appendMessages(container, messages, refs, seen, baseOpts, animate) {
    let incoming = 0;
    for (const m of messages) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const bubble = groupTarget(container, m);
      let target = bubble;
      if (bubble) {
        bubble.insertAdjacentHTML('beforeend', itemHtml(m, refs, { ...baseOpts, animate, joined: true }));
      } else {
        container.insertAdjacentHTML('beforeend', messageHtml(m, refs, { ...baseOpts, animate }));
        target = container.lastElementChild.querySelector('.chat-bubble');
      }
      const ts = new Date(m.createdAt).getTime();
      lastByContainer.set(container, { key: authorKey(m), ts, bubble: target });
      if (!m.mine) incoming += 1;
    }
    return incoming;
  }

  /* Prepend de um lote anterior (ascendente) no topo, preservando ordem cronológica
     entre balões e agrupando mensagens consecutivas do mesmo autor; o balao inferior
     (lastByContainer) nao muda, pois a base da conversa fica. */
  function prependMessages(container, messages, refs, seen, baseOpts) {
    let lastRow = null;
    let currentBubble = null;
    let currentKey = null;
    let currentTs = NaN;
    for (const m of messages) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const ts = new Date(m.createdAt).getTime();
      if (currentBubble && currentKey === authorKey(m) && Number.isFinite(ts) && ts - currentTs >= 0 && ts - currentTs <= GROUP_WINDOW_MS) {
        currentBubble.insertAdjacentHTML('beforeend', itemHtml(m, refs, { ...baseOpts, joined: true }));
      } else {
        const html = messageHtml(m, refs, baseOpts);
        if (lastRow) {
          lastRow.insertAdjacentHTML('afterend', html);
          lastRow = lastRow.nextElementSibling;
        } else {
          container.insertAdjacentHTML('afterbegin', html);
          lastRow = container.firstElementChild;
        }
        currentBubble = lastRow ? lastRow.querySelector('.chat-bubble') : null;
        currentKey = authorKey(m);
        currentTs = ts;
      }
    }
  }

  /* Busca o lote anterior a `oldest` e o prepend preservando a posicao de rolagem. */
  async function loadOlder(container, oldest, hasMore, loading, setLoading, setOldest, setHasMore, fetchOlder, seen, baseOpts) {
    if (loading || !hasMore || !oldest) return;
    setLoading(true);
    const prevHeight = container.scrollHeight;
    const prevTop = container.scrollTop;
    try {
      const res = await fetchOlder(oldest);
      if (!res || !res.success) { toast(res); return; }
      const data = res.data;
      setOldest(data.oldest || null);
      setHasMore(Boolean(data.hasMore));
      if (data.messages && data.messages.length) {
        prependMessages(container, data.messages, data, seen, baseOpts);
        wireMessageActions(container);
        container.scrollTop = prevTop + (container.scrollHeight - prevHeight);
      }
    } finally {
      setLoading(false);
    }
  }

  function attachOlderScroll(el, load) {
    if (!el || el.dataset.olderScroll) return;
    el.dataset.olderScroll = '1';
    el.addEventListener('scroll', () => {
      if (el.scrollTop < 40) load();
    });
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

    let sending = false;
    async function send() {
      if (sending) return;
      const text = applyMentions(textarea.value.trim());
      if (!text && !state.listingId) return;
      if ((text.match(TOKEN_RE) || []).length > 5) {
        Api.showToast('Marque no máximo 5 personagens por mensagem.', '⚠️');
        return;
      }
      const payload = { token: ownerToken() };
      if (text) payload.text = text;
      if (state.listingId) payload.listingId = state.listingId;
      sending = true;
      let ok = false;
      try {
        ok = await onSend(payload);
      } finally {
        sending = false;
      }
      if (ok) {
        playSound('out');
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
      if (active.length === 1) {
        setListing(active[0]);
        send();
        return;
      }
      chip.classList.remove('hidden');
      chip.innerHTML = '<span class="chat-listing-pick-hint">Escolha o anúncio para enviar:</span>' + active.map(l => `<button type="button" class="chat-listing-option" data-listing="${esc(l.id)}"><i class="fas fa-tag"></i> ${esc(l.character?.name || 'Classificado')}</button>`).join('') + '<button type="button" class="chat-listing-cancel" title="Cancelar">&times;</button>';
      chip.querySelector('.chat-listing-cancel').addEventListener('click', () => setListing(null));
      chip.querySelectorAll('.chat-listing-option').forEach(btn => {
        btn.addEventListener('click', () => {
          /* Escolher o anúncio já envia (junto com o texto digitado, se houver):
             antes ele só ficava anexado e muita gente clicava em Enviar sem escolher. */
          const listing = active.find(l => l.id === btn.dataset.listing);
          setListing(listing);
          send();
        });
      });
    });

    return { setListing };
  }

  /* ── privados ──────────────────────────────────────────────────────────── */

  function updateChatBadges(total) {
    const badge = document.getElementById('chat-tab-badge');
    const subBadge = document.getElementById('chat-private-badge');
    for (const el of [badge, subBadge]) {
      if (!el) continue;
      el.textContent = total > 99 ? '99+' : String(total);
      el.classList.toggle('hidden', total === 0);
    }
  }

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
        const name = btn.closest('.chat-person-row').querySelector('.chat-person-name').textContent;
        const ok = await Api.showConfirm({
          icon: '🔓',
          title: 'Desbloquear Jogador',
          message: `Desbloquear ${name}? Vocês poderão trocar novas solicitações.`,
          confirmText: 'Desbloquear',
          cancelText: 'Cancelar',
          confirmClass: 'btn-primary',
        });
        if (!ok) return;
        const res = await Api.delete(withQuery(`/with/${encodeURIComponent(btn.dataset.peer)}/block`));
        if (!res.success) toast(res);
        else loadList();
      });
    });

    const total = (data.unreadTotal || 0) + (data.requests || 0);
    updateChatBadges(total);
    // Som só para novidades fora da conversa aberta (essa já toca ao carregar as mensagens)
    const unreadElsewhere = data.threads
      .filter(t => !peer || t.peer.publicId !== peer)
      .reduce((sum, t) => sum + (t.unread || 0), 0) + requests.length;
    if (lastUnreadTotal !== null && unreadElsewhere > lastUnreadTotal) playSound('in');
    lastUnreadTotal = unreadElsewhere;
  }

  function fetchChatList() {
    if (!pendingListRequest) {
      pendingListRequest = getJson('').finally(() => { pendingListRequest = null; });
    }
    return pendingListRequest;
  }

  async function loadList() {
    const res = await fetchChatList();
    if (!res.success) {
      toast(res);
      return;
    }
    renderPeople(res.data);
  }

  // Pré-fetch só de badge na entrada: mostra pendências ao lado de
  // "Comunidade" sem abrir a aba, sem som e sem polling. Fail-soft.
  async function prefetchChatBadges() {
    if (!ownerId() || !ownerToken()) return;
    try {
      const res = await fetchChatList();
      if (res.success && res.data) {
        updateChatBadges((res.data.unreadTotal || 0) + (res.data.requests || 0));
      }
    } catch (e) {}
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
        if (act === 'block') {
          const ok = await Api.showConfirm({
            icon: '🚫',
            title: 'Bloquear Jogador',
            message: `Bloquear ${document.getElementById('chat-conv-peer').textContent}?`,
            notice: 'A conversa será apagada e nenhum dos dois poderá mandar mensagem até você desbloquear.',
            noticeTone: 'danger',
            confirmText: 'Bloquear',
            cancelText: 'Cancelar',
            confirmClass: 'btn-danger',
          });
          if (!ok) return;
        }
        if (act === 'cancel' || act === 'refuse') {
          const ok = await Api.showConfirm({
            icon: act === 'refuse' ? '❌' : '🧹',
            title: act === 'refuse' ? 'Recusar Solicitação' : 'Cancelar Chat',
            message: act === 'refuse'
              ? 'Recusar esta solicitação de mensagem?'
              : 'Cancelar o chat? A conversa some para os dois lados e será preciso nova solicitação para voltar.',
            confirmText: act === 'refuse' ? 'Recusar' : 'Cancelar chat',
            cancelText: 'Voltar',
            confirmClass: 'btn-danger',
          });
          if (!ok) return;
        }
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
    const firstLoad = !convSince;
    if (firstLoad) {
      messagesEl.innerHTML = '';
      convSeen.clear();
      convOldest = data.oldest || null;
      convHasMore = Boolean(data.hasMore);
      resetGrouping(messagesEl);
    }
    const atBottom = stickToBottom(messagesEl);
    const incoming = appendMessages(messagesEl, data.messages, data, convSeen, { peerId: peer }, !firstLoad);
    if (!firstLoad && incoming) playSound('in');
    if (data.messages.length) convSince = data.messages[data.messages.length - 1].createdAt;
    wireMessageActions(messagesEl);
    if (atBottom) messagesEl.scrollTop = messagesEl.scrollHeight;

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
    convOldest = null;
    convHasMore = false;
    convLoadingOlder = false;
    convSeen.clear();
    resetGrouping(document.getElementById('chat-conv-messages'));
    document.getElementById('chat-conv-empty').classList.add('hidden');
    document.getElementById('chat-conv-body').classList.remove('hidden');
    loadConversation();
    syncPolling();
  }

  function closeConversation() {
    peer = null;
    convSince = '';
    convOldest = null;
    convHasMore = false;
    convLoadingOlder = false;
    convSeen.clear();
    resetGrouping(document.getElementById('chat-conv-messages'));
    document.getElementById('chat-conv-body').classList.add('hidden');
    document.getElementById('chat-conv-empty').classList.remove('hidden');
    syncPolling();
  }

  async function loadOlderConversation() {
    if (!peer || convLoadingOlder || !convHasMore || !convOldest) return;
    const targetPeer = peer;
    const el = document.getElementById('chat-conv-messages');
    await loadOlder(el, convOldest, convHasMore, convLoadingOlder,
      (v) => { convLoadingOlder = v; },
      (v) => { convOldest = v; },
      (v) => { convHasMore = v; },
      (oldest) => peer === targetPeer
        ? getJson(`/with/${encodeURIComponent(targetPeer)}`, `&before=${encodeURIComponent(oldest.createdAt)}&beforeId=${encodeURIComponent(oldest.id)}`)
        : Promise.resolve({ success: false }),
      convSeen, { peerId: targetPeer });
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
      const el = document.getElementById('chat-public-messages');
      el.innerHTML = '';
      roomSeen.clear();
      roomSince = '';
      roomOldest = null;
      roomHasMore = false;
      roomLoadingOlder = false;
      resetGrouping(el);
    }
    const firstLoad = !roomSince;
    const since = roomSince ? `&since=${encodeURIComponent(roomSince)}` : '';
    const res = await getJson('/public', since);
    if (!res.success) {
      toast(res);
      return;
    }
    const messagesEl = document.getElementById('chat-public-messages');
    if (firstLoad) {
      roomOldest = res.data.oldest || null;
      roomHasMore = Boolean(res.data.hasMore);
    }
    const atBottom = stickToBottom(messagesEl);
    const incoming = appendMessages(messagesEl, res.data.messages, res.data, roomSeen, { showAuthor: true, canDelete: true }, !firstLoad);
    if (!firstLoad && incoming) playSound('in');
    if (res.data.messages.length) roomSince = res.data.messages[res.data.messages.length - 1].createdAt;
    wireMessageActions(messagesEl);
    if (atBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function loadOlderPublicRoom() {
    if (roomLoadingOlder || !roomHasMore || !roomOldest) return;
    const el = document.getElementById('chat-public-messages');
    await loadOlder(el, roomOldest, roomHasMore, roomLoadingOlder,
      (v) => { roomLoadingOlder = v; },
      (v) => { roomOldest = v; },
      (v) => { roomHasMore = v; },
      (oldest) => getJson('/public', `&before=${encodeURIComponent(oldest.createdAt)}&beforeId=${encodeURIComponent(oldest.id)}`),
      roomSeen, { showAuthor: true, canDelete: true });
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
    if (typeof window.activateSubTab === 'function') {
      window.activateSubTab('community-subtabs', 'subtab-community-chats', false);
      window.activateSubTab('chat-subtabs', sub || currentSub, false);
    }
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
    buildMuteButton();
    buildComposer(document.getElementById('chat-composer-private'), payload => sendPrivateMessage(payload), true);
    buildComposer(document.getElementById('chat-composer-public'), payload => sendPublicMessage(payload), false);
    attachOlderScroll(document.getElementById('chat-conv-messages'), loadOlderConversation);
    attachOlderScroll(document.getElementById('chat-public-messages'), loadOlderPublicRoom);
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
      ensurePublicLabelPicker(host, savedPublicId);
    } else {
      if (existing) existing.remove();
      ensurePublicLabelPicker(host, savedPublicId);
    }
  }

  /* ── Picker de etiqueta no harém de outro jogador ─────────────────────────
     Ao lado do botão "Puxar conversa", um select com as etiquetas do visitante
     (mesma coleção da aba Comunidade > Etiquetas). Padrão "Sem Etiqueta"
     (fundo branco); escolher uma etiqueta aplica no dono do harém visitado e
     "Sem Etiqueta" remove a etiqueta atual. Só o visitante vê o resultado. */
  let publicLabelPicker = null; // { host, savedPublicId, token, labels, busy }

  function visitorSessionToken(savedPublicId) {
    return getCookieLocal(`waifu_session_${savedPublicId}`) || getCookieLocal('waifu_session') || localStorage.getItem('waifu_session') || '';
  }

  function paintPublicLabelSelect(sel, label) {
    if (label) {
      sel.style.background = label.color;
      sel.style.color = '#fff';
      sel.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.7)';
    } else {
      sel.style.background = '#ffffff';
      sel.style.color = '#1e293b';
      sel.style.textShadow = 'none';
    }
  }

  async function applyPublicLabel(sel) {
    const state = publicLabelPicker;
    if (!state || state.busy) return;
    const labelId = sel.value;
    const label = state.labels.find(l => l.id === labelId) || null;
    state.busy = true;
    try {
      const base = `/api/web/user/${encodeURIComponent(state.savedPublicId)}/labels`;
      const res = labelId
        ? await Api.post(`${base}/assign?token=${encodeURIComponent(state.token)}`, { token: state.token, targetPublicId: state.host, labelId })
        : await Api.delete(`${base}/assign/${encodeURIComponent(state.host)}?token=${encodeURIComponent(state.token)}`);
      if (res?.success) {
        paintPublicLabelSelect(sel, label);
        Api.showToast(labelId ? 'Etiqueta aplicada!' : 'Etiqueta removida do jogador.', '🏷️');
      } else {
        Api.showToast(res?.error?.message || 'Falha ao aplicar etiqueta.', '❌');
      }
    } catch (_) {
      Api.showToast('Falha ao aplicar etiqueta.', '❌');
    } finally {
      state.busy = false;
    }
  }

  async function ensurePublicLabelPicker(host, savedPublicId) {
    const header = document.getElementById('user-header');
    const publicPanel = document.getElementById('public-panel');
    const existing = document.getElementById('btn-public-label');
    const show = Boolean(host && header && publicPanel && !publicPanel.classList.contains('hidden'));
    const token = savedPublicId ? visitorSessionToken(savedPublicId) : '';
    if (!show || !savedPublicId || savedPublicId === host || !token) {
      if (existing) existing.remove();
      publicLabelPicker = null;
      return;
    }
    if (existing && publicLabelPicker && publicLabelPicker.host === host && publicLabelPicker.savedPublicId === savedPublicId) return;
    if (existing) existing.remove();
    publicLabelPicker = null;

    const sel = document.createElement('select');
    sel.id = 'btn-public-label';
    sel.className = 'btn-retro btn-sm';
    sel.style.cssText = 'background:#ffffff;color:#1e293b;text-shadow:none;font-weight:800;';
    sel.title = 'Etiqueta para este jogador (só você vê)';
    sel.innerHTML = '<option value="">Sem Etiqueta</option>';
    header.appendChild(sel);
    publicLabelPicker = { host, savedPublicId, token, labels: [], busy: false };
    sel.addEventListener('change', () => applyPublicLabel(sel));

    try {
      const res = await Api.get(`/api/web/user/${encodeURIComponent(savedPublicId)}/labels?token=${encodeURIComponent(token)}`, {}, { cache: 'no-store' });
      if (!publicLabelPicker || publicLabelPicker.host !== host) return; // picker removido enquanto carregava
      const labels = res?.success && Array.isArray(res.data?.labels) ? res.data.labels : [];
      const assignments = res?.success && Array.isArray(res.data?.assignments) ? res.data.assignments : [];
      publicLabelPicker.labels = labels;
      if (labels.length) {
        const current = assignments.find(a => a.targetPublicId === host);
        sel.innerHTML = '<option value="">Sem Etiqueta</option>' + labels.map(l =>
          `<option value="${esc(l.id)}" ${current && current.labelId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
        paintPublicLabelSelect(sel, labels.find(l => l.id === sel.value) || null);
      } else {
        sel.title = 'Você ainda não tem etiquetas. Crie na sua página (Comunidade > Etiquetas).';
      }
    } catch (_) {}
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
    prefetchChatBadges();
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
          const communitySub = document.querySelector('#community-subtabs .retro-subtab.active')?.dataset.subtab;
          if (communitySub === 'subtab-community-labels') window.updateUrlHash('comunidade', 'etiquetas');
          else window.updateUrlHash('comunidade', 'chats');
        }
      });
    }
    handleChatWithParam();
  });
})();
