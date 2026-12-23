// js/home.js - Lógica do Catálogo Geral do Waifuletes (Home) com Abas, Rankings e Denúncias

const RARITY_CONFIG = {
  COMMON:    { emoji: '⚪', label: 'Comum',    color: '#94a3b8' },
  UNCOMMON:  { emoji: '🟢', label: 'Incomum',  color: '#22c55e' },
  RARE:      { emoji: '🔵', label: 'Raro',     color: '#3b82f6' },
  EPIC:      { emoji: '🟣', label: 'Épico',    color: '#a855f7' },
  LEGENDARY: { emoji: '⭐', label: 'Lendário', color: '#eab308' }
};

const state = {
  search: '',
  gender: '',
  maritalStatus: '',
  rarity: '',
  wishlistFilter: '',
  sessionToken: '',
  sortBy: 'wishlist',
  page: 1,
  limit: 24,
  total: 0,
  totalPages: 1,
  loading: false,
  pendingReportCharId: null,
  rankingsLoaded: false
};

document.addEventListener('DOMContentLoaded', () => {
  const sp = new URLSearchParams(window.location.search);
  const initialSearch = (sp.get('q') || sp.get('search') || sp.get('serie') || sp.get('series') || '').trim();
  if (initialSearch) {
    state.search = initialSearch;
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.value = initialSearch;
  }
  syncSearchToUrl();

  bindHomeEvents();
  if (checkLoggedInUser()) return;
  loadCharacters();
  fetchRavenaContact();
});

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

function syncSearchToUrl() {
  try {
    const url = new URL(window.location.href);
    ['search', 'serie', 'series'].forEach((key) => url.searchParams.delete(key));
    if (state.search) url.searchParams.set('q', state.search);
    else url.searchParams.delete('q');
    if (url.href !== window.location.href) window.history.replaceState({}, '', url.toString());
  } catch (_) {}
}

function homeRequestKey() {
  return JSON.stringify([state.search, state.gender, state.maritalStatus, state.rarity, state.wishlistFilter, state.sortBy, state.page, state.limit]);
}

function getCookie(name) {
  const nameEQ = name + '=';
  const ca = document.cookie.split(';');
  for (let i = 0; i < ca.length; i++) {
    let c = ca[i];
    while (c.charAt(0) === ' ') c = c.substring(1, c.length);
    if (c.indexOf(nameEQ) === 0) return decodeURIComponent(c.substring(nameEQ.length, c.length));
  }
  return null;
}

function checkLoggedInUser() {
  const sp = new URLSearchParams(window.location.search);
  const allowStay = sp.has('stay') || sp.has('home') || sp.has('noredirect');

  let publicId = getCookie('waifu_user_public_id') || getCookie('waifu_public_id') || readStorage('waifu_user_public_id') || readStorage('waifu_public_id');
  const token = getCookie('waifu_session') || readStorage('waifu_session');

  if (publicId) {
    publicId = publicId.replace(/^=+/, '').trim();
    try { localStorage.setItem('waifu_user_public_id', publicId); } catch (_) {}
  }

  if (publicId && token) {
    state.sessionToken = token;
    const wishlistFilterGroup = document.getElementById('wishlist-filter-group');
    if (wishlistFilterGroup) wishlistFilterGroup.classList.remove('hidden');

    const btnWaifinder = document.getElementById('btn-open-waifinder');
    if (btnWaifinder) {
      btnWaifinder.href = `/waifinder?publicId=${encodeURIComponent(publicId)}&token=${encodeURIComponent(token)}`;
    }

    if (!allowStay) {
      const targetUrl = new URL(`/user/${encodeURIComponent(publicId)}`, window.location.origin);
      const qParam = (sp.get('q') || sp.get('search') || sp.get('serie') || sp.get('series') || '').trim();
      if (qParam) {
        targetUrl.searchParams.set('q', qParam);
        targetUrl.hash = '#catalogo/personagens';
      }
      window.location.replace(targetUrl.toString());
      return true;
    }

    const actions = document.querySelector('.header-actions');
    if (actions && !document.getElementById('btn-my-harem-nav')) {
      const btnHarem = document.createElement('a');
      btnHarem.id = 'btn-my-harem-nav';
      btnHarem.href = `/user/${encodeURIComponent(publicId)}`;
      btnHarem.className = 'btn-retro btn-sm';
      btnHarem.style.cssText = 'background: #22c55e; color: #ffffff; border-color: #16a34a; font-weight: 800;';
      btnHarem.innerHTML = '<i class="fas fa-heart"></i> Meu Harém';
      actions.appendChild(btnHarem);
    }
  }
}

function bindHomeEvents() {
  // Alternância de Abas na Home
  const tabs = document.querySelectorAll('.retro-tabs .retro-tab[data-tab]');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');

      const targetId = tab.dataset.tab;
      document.querySelectorAll('.tab-content').forEach((c) => c.classList.add('hidden'));
      const activeContent = document.getElementById(targetId);
      if (activeContent) activeContent.classList.remove('hidden');

      if (targetId === 'tab-rankings') {
        loadRankings(document.getElementById('ranking-search-input')?.value || '');
      }
    });
  });

  const rankingSearchInput = document.getElementById('ranking-search-input');
  if (rankingSearchInput) {
    let rankingSearchTimer = null;
    rankingSearchInput.addEventListener('input', (e) => {
      clearTimeout(rankingSearchTimer);
      const val = e.target.value;
      rankingSearchTimer = setTimeout(() => {
        loadRankings(val);
      }, 300);
    });
  }

  const searchInput = document.getElementById('search-input');
  const genderPills = document.querySelectorAll('#gender-pills .retro-pill');
  const maritalPills = document.querySelectorAll('#marital-pills .retro-pill');
  const raritySelect = document.getElementById('rarity-select');
  const sortSelect = document.getElementById('sort-select');

  const btnFirst = document.getElementById('btn-first');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnLast = document.getElementById('btn-last');

  // Busca com debounce de 300ms
  let searchTimeout = null;
  searchInput.addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      state.search = e.target.value.trim();
      state.page = 1;
      syncSearchToUrl();
      loadCharacters();
    }, 300);
  });

  // Filtro de gênero
  genderPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      genderPills.forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.gender = pill.dataset.gender;
      state.page = 1;
      loadCharacters();
    });
  });

  // Filtro de estado civil (Todos, Solteiros, Casados)
  maritalPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      maritalPills.forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.maritalStatus = pill.dataset.status;
      state.page = 1;
      loadCharacters();
    });
  });

  // Filtro de raridade
  raritySelect.addEventListener('change', (e) => {
    state.rarity = e.target.value;
    state.page = 1;
    loadCharacters();
  });

  // Ordenação
  sortSelect.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    state.page = 1;
    loadCharacters();
  });

  // Filtro de Wishlist (usuário logado)
  const wishlistFilterSelect = document.getElementById('wishlist-filter-select');
  if (wishlistFilterSelect) {
    wishlistFilterSelect.addEventListener('change', (e) => {
      state.wishlistFilter = e.target.value;
      state.page = 1;
      loadCharacters();
    });
  }

  // Paginação
  btnFirst.addEventListener('click', () => {
    if (state.page > 1) {
      state.page = 1;
      loadCharacters();
    }
  });

  btnPrev.addEventListener('click', () => {
    if (state.page > 1) {
      state.page--;
      loadCharacters();
    }
  });

  btnNext.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page++;
      loadCharacters();
    }
  });

  btnLast.addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page = state.totalPages;
      loadCharacters();
    }
  });

  // Confirmação de Denúncia (🔞)
  document.getElementById('btn-confirm-report').addEventListener('click', submitReport);

  // Fechar modais ao clicar fora (fundo overlay escuro)
  document.querySelectorAll('.modal-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.classList.add('hidden');
        state.pendingReportCharId = null;
      }
    });
  });

  // Fechar modal ao pressionar tecla Escape (Esc)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Esc') {
      const openOverlays = Array.from(document.querySelectorAll('.modal-overlay:not(.hidden)'));
      if (openOverlays.length > 0) {
        const topModal = openOverlays[openOverlays.length - 1];
        topModal.classList.add('hidden');
        state.pendingReportCharId = null;
      }
    }
  });
}

async function loadCharacters() {
  if (state.loading) return;
  state.loading = true;
  const requestKey = homeRequestKey();

  const grid = document.getElementById('waifu-grid');
  const totalCountEl = document.getElementById('total-count');
  const pageIndicatorEl = document.getElementById('page-indicator');
  const btnFirst = document.getElementById('btn-first');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnLast = document.getElementById('btn-last');

  try {
    const params = new URLSearchParams({
      page: state.page,
      limit: state.limit,
    });
    if (state.search) params.append('search', state.search);
    if (state.gender) params.append('gender', state.gender);
    if (state.rarity) params.append('rarity', state.rarity);
    if (state.maritalStatus) params.append('maritalStatus', state.maritalStatus);
    if (state.wishlistFilter && state.sessionToken) {
      params.append('wishlistFilter', state.wishlistFilter);
      params.append('token', state.sessionToken);
    }
    if (state.sortBy) params.append('sort', state.sortBy);

    const res = await Api.get(`/characters?${params.toString()}`);
    if (homeRequestKey() !== requestKey) return;
    const resultData = res?.data;
    let characters = resultData?.data || [];

    // Fallback de ordenação em memória se solicitado por nome
    if (state.sortBy === 'name') {
      characters.sort((a, b) => a.name.localeCompare(b.name));
    }

    state.total = resultData?.total || 0;
    state.totalPages = Math.max(1, resultData?.totalPages || 1);
    state.page = resultData?.page || state.page;

    totalCountEl.textContent = `${state.total.toLocaleString('pt-BR')} personagens encontrados`;
    pageIndicatorEl.textContent = `${state.page} / ${state.totalPages}`;

    btnFirst.disabled = state.page <= 1;
    btnPrev.disabled = state.page <= 1;
    btnNext.disabled = state.page >= state.totalPages;
    btnLast.disabled = state.page >= state.totalPages;

    if (characters.length === 0) {
      grid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 48px; background: var(--bg-card); border: var(--border-retro); border-radius: 6px; box-shadow: var(--shadow-retro);">
          <div style="font-size: 40px; margin-bottom: 8px;">💔</div>
          <h3 style="font-size: 18px; font-weight: 800;">Nenhum personagem encontrado</h3>
          <p style="color: var(--text-muted); font-size: 14px; margin-top: 4px;">Tente alterar os termos da busca ou os filtros de raridade e estado.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = '';
    characters.forEach((char) => {
      grid.appendChild(createWaifuCard(char));
    });
  } catch (err) {
    console.error('Erro ao carregar catálogo:', err);
    grid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 32px; background: #fee2e2; border: 2px solid #2d241e; border-radius: 6px;">
        <p style="font-weight: 700; color: #991b1b;">Não foi possível carregar os personagens no momento.</p>
        <button class="btn-retro btn-sm" style="margin-top: 10px;" onclick="loadCharacters()">Tentar Novamente</button>
      </div>
    `;
  } finally {
    state.loading = false;
    if (homeRequestKey() !== requestKey) loadCharacters();
  }
}

function createWaifuCard(char) {
  const rarityKey = char.baseRarity || 'COMMON';
  const rarityCfg = RARITY_CONFIG[rarityKey] || RARITY_CONFIG.COMMON;
  const isMarried = Boolean(char.isClaimed || char.owner);
  const spouse = char.owner?.name || (typeof char.owner === 'string' ? char.owner : null);
  const spousePublicId = char.owner?.publicId || null;
  const wishlistCount = char.wishlistCount || 0;
  const imgSrc = char.imageUrl || '/media/characters/default.jpg';

  const card = document.createElement('div');
  card.className = `waifu-card rarity-${rarityKey.toLowerCase()}`;
  card.dataset.id = char.id;
  card.style.borderColor = rarityKey === 'COMMON' ? '#000000' : rarityCfg.color;

  let marriedTooltip = '💍 Solteira(o)';
  if (isMarried) {
    marriedTooltip = spouse
      ? `💍 Casada(o) com ${spouse}${spousePublicId ? ' (Clique para abrir perfil público)' : ''}`
      : '💍 Casada(o)';
  }

  card.innerHTML = `
    <div class="card-img-wrapper" style="cursor: pointer;" title="Clique para ver detalhes de ${escapeHtml(char.name)}">
      <img decoding="async" src="${escapeHtml(imgSrc)}" loading="lazy" alt="${escapeHtml(char.name)}" onerror="this.onerror=null;this.src='/media/characters/default.jpg';">
      
      <div class="badge-rarity" style="border-color: ${rarityCfg.color}; color: ${rarityCfg.color};" title="Raridade: ${rarityCfg.label}">
        ${rarityCfg.emoji} ${rarityCfg.label}
      </div>

      ${
        isMarried
          ? `<div class="badge-married ${spousePublicId ? 'badge-married-link' : ''}" title="${escapeHtml(marriedTooltip)}">💍</div>`
          : ''
      }

      <div class="badge-wishes" title="${wishlistCount} pessoa(s) adicionaram à wishlist">
        <span>✨</span> <span>${Number(wishlistCount) || 0}</span>
      </div>

      <button class="btn-card-report" title="Denunciar este personagem (🔞)">
        🔞
      </button>
    </div>

    <div class="card-info">
      <div class="card-name" style="cursor: pointer;" title="${escapeHtml(char.name)}">${escapeHtml(char.name)}</div>
      <div class="card-series" title="${escapeHtml(char.series || 'Sem série')}">${
        char.series && String(char.series).trim()
          ? `<a href="/?q=${encodeURIComponent(String(char.series).trim())}" class="series-filter-link" title="Filtrar catálogo por ${escapeHtml(String(char.series).trim())}">${escapeHtml(String(char.series).trim())}</a>`
          : 'Sem série'
      }</div>
    </div>
  `;

  // Navegação para perfil do personagem ao clicar na imagem ou nome
  const charUrl = `/c/${encodeURIComponent(char.id)}`;
  const imgWrapper = card.querySelector('.card-img-wrapper');
  const cardNameEl = card.querySelector('.card-name');
  [imgWrapper, cardNameEl].forEach((el) => {
    if (el) {
      el.addEventListener('click', () => {
        window.location.href = charUrl;
      });
    }
  });

  // Filtro rápido ao clicar na série dentro do catálogo público
  const seriesLink = card.querySelector('.card-series a.series-filter-link');
  if (seriesLink) {
    seriesLink.addEventListener('click', (e) => {
      e.stopPropagation();
      const isPlainLeftClick = !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0;
      if (isPlainLeftClick) {
        e.preventDefault();
        const cleanSeries = String(char.series).trim();
        const searchInput = document.getElementById('search-input');
        if (searchInput) searchInput.value = cleanSeries;
        state.search = cleanSeries;
        state.page = 1;
        syncSearchToUrl();
        loadCharacters();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  }

  // Ação de denúncia (🔞)
  const reportBtn = card.querySelector('.btn-card-report');
  reportBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openReportModal(char.id, char.name);
  });

  // Ação do badge de casamento (Abre perfil público se existir)
  if (isMarried) {
    const marriedBadge = card.querySelector('.badge-married');
    if (marriedBadge) {
      marriedBadge.addEventListener('click', (e) => {
        e.stopPropagation();
        if (spousePublicId) {
          const shareUrl = Api.getShareUrl(`/user/${spousePublicId}`);
          window.open(shareUrl, '_blank');
        } else {
          Api.showToast(marriedTooltip, '💍');
        }
      });
    }
  }

  return card;
}

// ========================================================
// RANKINGS EM GRID 2x2 (SEMANA, WAIFUS, ATUAL E FORTUNAS)
// ========================================================
let homeRankingsSearchTerm = '';

async function loadRankings(searchTerm = '') {
  const tbodyWeekly = document.getElementById('tbody-ranking-zinthos-weekly');
  const tbodyZinthos = document.getElementById('tbody-ranking-zinthos');
  const tbodyFortunes = document.getElementById('tbody-ranking-fortunes');
  const tbodyWaifus = document.getElementById('tbody-ranking-waifus');
  if (!tbodyZinthos || !tbodyWaifus) return;

  const cleanTerm = (searchTerm || '').trim();
  homeRankingsSearchTerm = cleanTerm;

  try {
    const searchParam = cleanTerm ? `&search=${encodeURIComponent(cleanTerm)}` : '';
    const [resWeekly, resHarem, resUsers, resFortunes] = await Promise.all([
      Api.get(`/leaderboard/zinthos-earned?period=7d&limit=25${searchParam}`),
      Api.get(`/leaderboard/harem?limit=25${searchParam}`),
      Api.get(`/leaderboard/users?limit=25${searchParam}`),
      Api.get(`/leaderboard/zinthos-earned?period=all&limit=25${searchParam}`),
    ]);

    if (cleanTerm !== homeRankingsSearchTerm) return;

    const token = getCookie('waifu_session') || readStorage('waifu_session');
    const userPubId = getCookie('waifu_user_public_id') || getCookie('waifu_public_id') || readStorage('waifu_user_public_id');
    const isAuthenticated = Boolean(token && userPubId);

    const renderZinthosTable = (tbody, rows, valueKey, color, emptyText) => {
      if (!tbody) return;
      if (!rows || rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; padding: 20px;">${emptyText}</td></tr>`;
        return;
      }
      tbody.innerHTML = rows
        .map((u, i) => {
          const pos = Number(u.rank) || i + 1;
          const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : `${pos}º`;
          const displayName = u.name;
          const isLinkable = isAuthenticated && !u.haremPrivate && Boolean(u.publicId);
          const titleAttr = ` title="${escapeHtml(displayName)}"`;
          const nameHtml = isLinkable
            ? `<a href="/user/${u.publicId}" target="_blank"${titleAttr} style="text-decoration:none; color:inherit; font-weight:800;">${escapeHtml(displayName)}</a>`
            : `<strong${titleAttr}>${escapeHtml(displayName)}</strong>${u.haremPrivate ? ' <i class="fas fa-lock" style="font-size:10px; opacity:0.6; margin-left:3px;" title="Harém Privado"></i>' : ''}`;
          const valueFormatted = Number(u[valueKey] || 0).toLocaleString('pt-BR');

          return `
            <tr>
              <td style="text-align: center; font-weight: 800;">${medal}</td>
              <td class="ranking-name-cell">${nameHtml}</td>
              <td style="text-align: right; font-weight: 700; color: ${color};">${valueFormatted}</td>
            </tr>
          `;
        })
        .join('');
    };

    // 1. Zinthos na Semana (últimos 7 dias)
    renderZinthosTable(
      tbodyWeekly,
      resWeekly?.data?.topEarned || [],
      'totalEarned',
      '#9333ea',
      cleanTerm ? 'Nenhum jogador encontrado.' : 'Nenhum registro nos últimos 7 dias.',
    );

    // 2. Ranking por Waifus (Harém)
    const topHarem = resHarem?.data?.topHarem || [];
    if (topHarem.length === 0) {
      tbodyWaifus.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 20px;">${cleanTerm ? 'Nenhum harém encontrado.' : 'Nenhum registro ainda.'}</td></tr>`;
    } else {
      tbodyWaifus.innerHTML = topHarem
        .map((u, i) => {
          const pos = Number(u.rank) || i + 1;
          const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : `${pos}º`;
          const haremCustomName = u.haremName && String(u.haremName).trim();
          const displayName = haremCustomName ? haremCustomName : u.name;
          const titleAttr = haremCustomName
            ? ` title="${escapeHtml(displayName)} (Jogador: ${escapeHtml(u.name)})"`
            : ` title="${escapeHtml(displayName)}"`;
          const isLinkable = isAuthenticated && !u.haremPrivate && Boolean(u.publicId);
          const nameHtml = isLinkable
            ? `<a href="/user/${u.publicId}" target="_blank"${titleAttr} style="text-decoration:none; color:inherit; font-weight:800;">${escapeHtml(displayName)}</a>`
            : `<strong${titleAttr}>${escapeHtml(displayName)}</strong>${u.haremPrivate ? ' <i class="fas fa-lock" style="font-size:10px; opacity:0.6; margin-left:3px;" title="Harém Privado"></i>' : ''}`;
          const totalMarriages = Number(u.totalMarriages || 0).toLocaleString('pt-BR');
          const totalSoulmates = Number(u.totalSoulmates || 0).toLocaleString('pt-BR');
          const points = Number(u.collectionPoints || 0).toLocaleString('pt-BR');

          return `
            <tr>
              <td style="text-align: center; font-weight: 800;">${medal}</td>
              <td class="ranking-name-cell">${nameHtml}</td>
              <td style="text-align: center; font-weight: 700;"><span style="color: #e11d48;">${totalMarriages} 💍</span> / <span style="color: #ec4899;">${totalSoulmates} 💖</span></td>
              <td style="text-align: right; font-weight: 700;">${points} pts</td>
            </tr>
          `;
        })
        .join('');
    }

    // 3. Zinthos Atual (Saldo)
    renderZinthosTable(
      tbodyZinthos,
      resUsers?.data?.topRich || [],
      'kakera',
      '#7c3aed',
      cleanTerm ? 'Nenhum jogador encontrado.' : 'Nenhum registro ainda.',
    );

    // 4. Maiores Fortunas (Histórico total ganho)
    renderZinthosTable(
      tbodyFortunes,
      resFortunes?.data?.topEarned || [],
      'totalEarned',
      '#ca8a04',
      cleanTerm ? 'Nenhum jogador encontrado.' : 'Nenhum registro ainda.',
    );

    state.rankingsLoaded = true;
  } catch (err) {
    console.error('Erro ao carregar rankings:', err);
    if (tbodyWeekly) tbodyWeekly.innerHTML = `<tr><td colspan="3" style="text-align: center; color: #ef4444; padding: 20px;">Erro ao carregar dados.</td></tr>`;
    tbodyZinthos.innerHTML = `<tr><td colspan="3" style="text-align: center; color: #ef4444; padding: 20px;">Erro ao carregar dados.</td></tr>`;
    if (tbodyFortunes) tbodyFortunes.innerHTML = `<tr><td colspan="3" style="text-align: center; color: #ef4444; padding: 20px;">Erro ao carregar dados.</td></tr>`;
    tbodyWaifus.innerHTML = `<tr><td colspan="4" style="text-align: center; color: #ef4444; padding: 20px;">Erro ao carregar dados.</td></tr>`;
  }
}

// ========================================================
// MODAL DE DENÚNCIA (🔞)
// ========================================================
function openReportModal(charId, charName) {
  state.pendingReportCharId = charId;
  document.getElementById('report-char-name').textContent = `"${charName}"`;
  document.getElementById('report-reason').value = '';
  document.getElementById('modal-report').classList.remove('hidden');
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.add('hidden');
  state.pendingReportCharId = null;
}

async function submitReport() {
  if (!state.pendingReportCharId) return;

  const reason = document.getElementById('report-reason').value.trim();
  const btn = document.getElementById('btn-confirm-report');
  btn.disabled = true;

  try {
    const res = await Api.post(`/characters/${encodeURIComponent(state.pendingReportCharId)}/report`, {
      characterId: state.pendingReportCharId,
      reason: reason || 'Denúncia de personagem pelo catálogo da web (🔞).',
    });

    closeModal('modal-report');

    if (res.success) {
      Api.showToast('Denúncia enviada! A moderação e o Telegram foram notificados.', '🔞');
    } else {
      Api.showToast(res.error?.message || 'Falha ao enviar denúncia.', '❌');
    }
  } catch (err) {
    Api.showToast('Erro de comunicação ao enviar denúncia.', '❌');
  } finally {
    btn.disabled = false;
  }
}

async function fetchRavenaContact() {
  const btn = document.getElementById('btn-whatsapp-ravena');
  try {
    const res = await fetch('/api/web/ravena-contact');
    if (res.ok) {
      const json = await res.json();
      if (json && json.success && json.data && json.data.waLink) {
        if (btn) {
          btn.href = json.data.waLink;
        }
        return;
      }
    }
  } catch {
    // Falha silenciosa
  }
  if (btn) {
    btn.removeAttribute('href');
    btn.removeAttribute('target');
    btn.style.cursor = 'default';
  }
}

function escapeHtml(text) {
  return Api.escapeHtml(text);
}
