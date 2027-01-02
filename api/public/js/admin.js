// js/admin.js - Lógica do Painel de Administração do Waifuletes (Edição de Personagens & Moderação)

const RARITY_CONFIG = {
  COMMON:    { emoji: '⚪', label: 'Comum',    color: '#94a3b8' },
  UNCOMMON:  { emoji: '🟢', label: 'Incomum',  color: '#22c55e' },
  RARE:      { emoji: '🔵', label: 'Raro',     color: '#3b82f6' },
  EPIC:      { emoji: '🟣', label: 'Épico',    color: '#a855f7' },
  LEGENDARY: { emoji: '⭐', label: 'Lendário', color: '#eab308' },
  MYTHIC:    { emoji: '🔮', label: 'Mítico',   color: '#c084fc' }
};

const RARITY_COLORS = {
  COMMON: '#94a3b8',
  UNCOMMON: '#22c55e',
  RARE: '#3b82f6',
  EPIC: '#a855f7',
  LEGENDARY: '#eab308',
  MYTHIC: '#c084fc'
};

let adminToken = localStorage.getItem('waifu_admin_token') || '';
let adminCropperInstance = null;
let currentEditingCharacterId = null;
let currentEditingImages = [];
let adminPhotoAction = 'ADD';
let adminTargetPhoto = null;

const catalogState = {
  search: '',
  rarity: '',
  gender: '',
  maritalStatus: '',
  status: 'all',
  sort: 'ranking',
  page: 1,
  limit: 18,
  total: 0,
  totalPages: 1
};

const usersState = {
  search: '',
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 1
};

let currentUsersSubtab = 'list';
const moderationsState = {
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 1
};

const haremsState = {
  search: '',
  minHarem: '',
  sort: 'haremCount',
  page: 1,
  limit: 50,
  total: 0,
  totalPages: 1
};

const tradesState = {
  search: '',
  type: 'all',
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 1
};

const inactivityState = {
  search: '',
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 1
};

const currentInactiveState = {
  page: 1,
  limit: 20,
  total: 0,
  totalPages: 1,
  search: ''
};

let selectedMarryTargetUser = null;
let suggestionFilterStatus = 'PENDING';
let suggestionFilterType = 'all';
let currentDisplayedSuggestions = [];

document.addEventListener('DOMContentLoaded', () => {
  setupAdminEvents();
  checkAdminSession();
});

function setupAdminEvents() {
  // Login form
  const loginForm = document.getElementById('admin-login-form');
  loginForm.addEventListener('submit', handleAdminLogin);

  // Logout button
  document.getElementById('btn-admin-logout').addEventListener('click', handleAdminLogout);

  // Theme toggle
  const themeToggle = document.getElementById('btn-theme-toggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      Api.toggleTheme();
    });
  }
  Api.initTheme();

  // Aprovar todos da página atual
  const btnApprovePage = document.getElementById('btn-approve-page-suggestions');
  if (btnApprovePage) {
    btnApprovePage.addEventListener('click', approvePageSuggestions);
  }

  // Aprovar todas sugestões
  const btnApproveAll = document.getElementById('btn-approve-all-suggestions');
  if (btnApproveAll) {
    btnApproveAll.addEventListener('click', approveAllSuggestions);
  }

  // Navegação por abas
  const tabs = document.querySelectorAll('.retro-tabs .retro-tab[data-tab]');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      const targetId = tab.dataset.tab;
      document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
      const activeContent = document.getElementById(targetId);
      if (activeContent) activeContent.classList.remove('hidden');

      if (targetId === 'tab-suggestions') {
        loadSuggestions();
      } else if (targetId === 'tab-catalog') {
        loadAdminCatalog();
      } else if (targetId === 'tab-users') {
        if (currentUsersSubtab === 'moderation') loadListingModerations();
        else loadAdminUsers();
      } else if (targetId === 'tab-harems') {
        loadAdminHarems();
        loadAdminHaremsSummary();
      } else if (targetId === 'tab-trades') {
        loadAdminTrades();
      } else if (targetId === 'tab-inactivity') {
        loadAdminInactivity();
        loadAdminCurrentInactivePlayers();
      } else if (targetId === 'tab-chat-reports') {
        loadAdminPublicChat();
        loadChatReports();
      } else if (targetId === 'tab-shop') {
        if (typeof window.loadAdminShopItems === 'function') window.loadAdminShopItems();
      }
    });
  });

  // Filtros de sugestões (Status)
  const suggPills = document.querySelectorAll('#suggestion-filter-pills .retro-pill');
  suggPills.forEach(pill => {
    pill.addEventListener('click', () => {
      suggPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      suggestionFilterStatus = pill.dataset.status;
      loadSuggestions();
    });
  });

  // Filtros de sugestões (Tipo)
  const suggTypePills = document.querySelectorAll('#suggestion-type-pills .retro-pill');
  suggTypePills.forEach(pill => {
    pill.addEventListener('click', () => {
      suggTypePills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      suggestionFilterType = pill.dataset.type || 'all';
      loadSuggestions();
    });
  });

  // Fila de denúncias de mensagem do chat
  const chatReportListEl = document.getElementById('chat-report-list');
  if (chatReportListEl) {
    chatReportListEl.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-report][data-action]');
      if (btn) {
        resolveChatReport(btn.dataset.report, btn.dataset.action, btn.dataset.duration, btn);
        return;
      }
      const unblock = event.target.closest('[data-unblock]');
      if (unblock) unblockChatPlayer(unblock.dataset.unblock, unblock);
    });
  }

  const chatReportBtnRefresh = document.getElementById('chat-report-btn-refresh');
  if (chatReportBtnRefresh) {
    chatReportBtnRefresh.addEventListener('click', () => loadChatReports());
  }

  let chatReportSearchTimer = null;
  const chatReportSearchInput = document.getElementById('chat-report-search-input');
  if (chatReportSearchInput) {
    chatReportSearchInput.addEventListener('input', () => {
      clearTimeout(chatReportSearchTimer);
      chatReportSearchTimer = setTimeout(() => {
        chatReportState.search = chatReportSearchInput.value.trim();
        renderChatReports();
      }, 200);
    });
  }

  // Pré-preenche busca do catálogo admin se vier ?q= na URL
  const initialSearchQuery = new URLSearchParams(window.location.search).get('q');
  if (initialSearchQuery && initialSearchQuery.trim()) {
    catalogState.search = initialSearchQuery.trim();
    const adminSearchInput = document.getElementById('admin-search-input');
    if (adminSearchInput) adminSearchInput.value = catalogState.search;
  }

  // Filtros do catálogo admin
  let searchTimer = null;
  const adminSearchInput = document.getElementById('admin-search-input');
  adminSearchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      catalogState.search = adminSearchInput.value.trim();
      catalogState.page = 1;
      loadAdminCatalog();
    }, 300);
  });

  const adminRaritySelect = document.getElementById('admin-rarity-select');
  adminRaritySelect.addEventListener('change', () => {
    catalogState.rarity = adminRaritySelect.value;
    catalogState.page = 1;
    loadAdminCatalog();
  });

  const adminGenderPills = document.querySelectorAll('#admin-gender-pills .retro-pill');
  adminGenderPills.forEach(pill => {
    pill.addEventListener('click', () => {
      adminGenderPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      catalogState.gender = pill.dataset.gender;
      catalogState.page = 1;
      loadAdminCatalog();
    });
  });

  const adminMaritalPills = document.querySelectorAll('#admin-marital-pills .retro-pill');
  adminMaritalPills.forEach(pill => {
    pill.addEventListener('click', () => {
      adminMaritalPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      catalogState.maritalStatus = pill.dataset.status;
      catalogState.page = 1;
      loadAdminCatalog();
    });
  });

  const adminStatusPills = document.querySelectorAll('#admin-status-pills .retro-pill');
  adminStatusPills.forEach(pill => {
    pill.addEventListener('click', () => {
      adminStatusPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      catalogState.status = pill.dataset.activeStatus || 'all';
      catalogState.page = 1;
      loadAdminCatalog();
    });
  });

  const adminSortSelect = document.getElementById('admin-sort-select');
  if (adminSortSelect) {
    adminSortSelect.addEventListener('change', () => {
      catalogState.sort = adminSortSelect.value;
      catalogState.page = 1;
      loadAdminCatalog();
    });
  }

  // Paginação admin
  document.getElementById('admin-btn-prev').addEventListener('click', () => {
    if (catalogState.page > 1) {
      catalogState.page--;
      loadAdminCatalog();
    }
  });

  document.getElementById('admin-btn-next').addEventListener('click', () => {
    if (catalogState.page < catalogState.totalPages) {
      catalogState.page++;
      loadAdminCatalog();
    }
  });

  // Cropper no modal de edição
  const editFileInput = document.getElementById('edit-file-input');
  editFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      Api.showToast('A imagem enviada é muito grande! Compacte ela antes', '⚠️');
      editFileInput.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const imgEl = document.getElementById('admin-cropper-img');
      imgEl.src = event.target.result;

      document.getElementById('admin-cropper-container').classList.remove('hidden');

      if (adminCropperInstance) {
        adminCropperInstance.destroy();
      }

      adminCropperInstance = new Cropper(imgEl, {
        aspectRatio: 225 / 350,
        viewMode: 1,
        autoCropArea: 0.95,
        preview: '#admin-crop-preview',
        responsive: true,
      });
    };
    reader.readAsDataURL(file);
  });

  // Salvar edição de personagem
  document.getElementById('edit-char-form').addEventListener('submit', handleSaveCharacterEdit);

  // Busca de usuários
  let userSearchTimer = null;
  const adminUserSearchInput = document.getElementById('admin-user-search-input');
  if (adminUserSearchInput) {
    adminUserSearchInput.addEventListener('input', () => {
      clearTimeout(userSearchTimer);
      userSearchTimer = setTimeout(() => {
        usersState.search = adminUserSearchInput.value.trim();
        usersState.page = 1;
        loadAdminUsers();
      }, 300);
    });
  }

  // Paginação de usuários
  const usersBtnPrev = document.getElementById('admin-users-btn-prev');
  if (usersBtnPrev) {
    usersBtnPrev.addEventListener('click', () => {
      if (usersState.page > 1) {
        usersState.page--;
        loadAdminUsers();
      }
    });
  }

  const usersBtnNext = document.getElementById('admin-users-btn-next');
  if (usersBtnNext) {
    usersBtnNext.addEventListener('click', () => {
      if (usersState.page < usersState.totalPages) {
        usersState.page++;
        loadAdminUsers();
      }
    });
  }

  // Sub-abas de Usuários: lista x moderação de classificados
  const subtabList = document.getElementById('users-subtab-list');
  const subtabModeration = document.getElementById('users-subtab-moderation');
  const paneList = document.getElementById('users-pane-list');
  const paneModeration = document.getElementById('users-pane-moderation');
  const showUsersSubtab = (name) => {
    currentUsersSubtab = name;
    if (paneList) paneList.classList.toggle('hidden', name !== 'list');
    if (paneModeration) paneModeration.classList.toggle('hidden', name !== 'moderation');
    if (subtabList) subtabList.classList.toggle('active', name === 'list');
    if (subtabModeration) subtabModeration.classList.toggle('active', name === 'moderation');
    if (name === 'moderation') loadListingModerations();
    else loadAdminUsers();
  };
  if (subtabList) subtabList.addEventListener('click', () => showUsersSubtab('list'));
  if (subtabModeration) subtabModeration.addEventListener('click', () => showUsersSubtab('moderation'));

  const modBtnPrev = document.getElementById('admin-moderations-btn-prev');
  if (modBtnPrev) modBtnPrev.addEventListener('click', () => {
    if (moderationsState.page > 1) { moderationsState.page--; loadListingModerations(); }
  });
  const modBtnNext = document.getElementById('admin-moderations-btn-next');
  if (modBtnNext) modBtnNext.addEventListener('click', () => {
    if (moderationsState.page < moderationsState.totalPages) { moderationsState.page++; loadListingModerations(); }
  });

  // Busca e filtros da aba Harems
  let haremsSearchTimer = null;
  const adminHaremsSearchInput = document.getElementById('admin-harems-search-input');
  if (adminHaremsSearchInput) {
    adminHaremsSearchInput.addEventListener('input', () => {
      clearTimeout(haremsSearchTimer);
      haremsSearchTimer = setTimeout(() => {
        haremsState.search = adminHaremsSearchInput.value.trim();
        haremsState.page = 1;
        loadAdminHarems();
      }, 300);
    });
  }

  const adminHaremsMinInput = document.getElementById('admin-harems-min-input');
  if (adminHaremsMinInput) {
    adminHaremsMinInput.addEventListener('input', () => {
      clearTimeout(haremsSearchTimer);
      haremsSearchTimer = setTimeout(() => {
        haremsState.minHarem = adminHaremsMinInput.value.trim();
        haremsState.page = 1;
        loadAdminHarems();
      }, 300);
    });
  }

  const adminHaremsSortSelect = document.getElementById('admin-harems-sort-select');
  if (adminHaremsSortSelect) {
    adminHaremsSortSelect.addEventListener('change', () => {
      haremsState.sort = adminHaremsSortSelect.value;
      haremsState.page = 1;
      loadAdminHarems();
    });
  }

  // Paginação de Harems
  const haremsBtnPrev = document.getElementById('admin-harems-btn-prev');
  if (haremsBtnPrev) {
    haremsBtnPrev.addEventListener('click', () => {
      if (haremsState.page > 1) {
        haremsState.page--;
        loadAdminHarems();
      }
    });
  }

  const haremsBtnNext = document.getElementById('admin-harems-btn-next');
  if (haremsBtnNext) {
    haremsBtnNext.addEventListener('click', () => {
      if (haremsState.page < haremsState.totalPages) {
        haremsState.page++;
        loadAdminHarems();
      }
    });
  }

  // Controles do Modal de Auditoria de Usuário
  const auditFilterDays = document.getElementById('audit-filter-days');
  if (auditFilterDays) {
    auditFilterDays.addEventListener('change', () => {
      const val = auditFilterDays.value;
      auditState.days = val !== '' ? Number(val) : 30;
      auditState.page = 1;
      loadUserAudit();
    });
  }

  const auditFilterType = document.getElementById('audit-filter-type');
  if (auditFilterType) {
    auditFilterType.addEventListener('change', () => {
      auditState.type = auditFilterType.value || 'ALL';
      auditState.page = 1;
      loadUserAudit();
    });
  }

  const auditFilterRollCrystals = document.getElementById('audit-filter-roll-crystals');
  if (auditFilterRollCrystals) {
    auditFilterRollCrystals.addEventListener('change', () => {
      auditState.includeRollCrystals = Boolean(auditFilterRollCrystals.checked);
      auditState.page = 1;
      loadUserAudit();
    });
  }

  const btnRefreshAudit = document.getElementById('btn-refresh-audit');
  if (btnRefreshAudit) {
    btnRefreshAudit.addEventListener('click', () => {
      loadUserAudit();
    });
  }

  const auditBtnPrev = document.getElementById('audit-btn-prev');
  if (auditBtnPrev) {
    auditBtnPrev.addEventListener('click', () => {
      if (auditState.page > 1) {
        auditState.page--;
        loadUserAudit();
      }
    });
  }

  const auditBtnNext = document.getElementById('audit-btn-next');
  if (auditBtnNext) {
    auditBtnNext.addEventListener('click', () => {
      if (auditState.page < auditState.totalPages) {
        auditState.page++;
        loadUserAudit();
      }
    });
  }

  // Busca de negociações
  let tradesSearchTimer = null;
  const adminTradesSearchInput = document.getElementById('admin-trades-search-input');
  if (adminTradesSearchInput) {
    adminTradesSearchInput.addEventListener('input', () => {
      clearTimeout(tradesSearchTimer);
      tradesSearchTimer = setTimeout(() => {
        tradesState.search = adminTradesSearchInput.value.trim();
        tradesState.page = 1;
        loadAdminTrades();
      }, 300);
    });
  }

  const adminTradesTypeFilter = document.getElementById('admin-trades-type-filter');
  if (adminTradesTypeFilter) {
    adminTradesTypeFilter.addEventListener('change', () => {
      tradesState.type = adminTradesTypeFilter.value || 'all';
      tradesState.page = 1;
      loadAdminTrades();
    });
  }

  // Paginação de negociações
  const tradesBtnPrev = document.getElementById('admin-trades-btn-prev');
  if (tradesBtnPrev) {
    tradesBtnPrev.addEventListener('click', () => {
      if (tradesState.page > 1) {
        tradesState.page--;
        loadAdminTrades();
      }
    });
  }

  const tradesBtnNext = document.getElementById('admin-trades-btn-next');
  if (tradesBtnNext) {
    tradesBtnNext.addEventListener('click', () => {
      if (tradesState.page < tradesState.totalPages) {
        tradesState.page++;
        loadAdminTrades();
      }
    });
  }

  // Busca de inatividade
  let inactivitySearchTimer = null;
  const adminInactivitySearchInput = document.getElementById('admin-inactivity-search-input');
  if (adminInactivitySearchInput) {
    adminInactivitySearchInput.addEventListener('input', () => {
      clearTimeout(inactivitySearchTimer);
      inactivitySearchTimer = setTimeout(() => {
        inactivityState.search = adminInactivitySearchInput.value.trim();
        inactivityState.page = 1;
        loadAdminInactivity();
      }, 300);
    });
  }

  // Paginação de inatividade
  const inactivityBtnPrev = document.getElementById('admin-inactivity-btn-prev');
  if (inactivityBtnPrev) {
    inactivityBtnPrev.addEventListener('click', () => {
      if (inactivityState.page > 1) {
        inactivityState.page--;
        loadAdminInactivity();
      }
    });
  }

  const inactivityBtnNext = document.getElementById('admin-inactivity-btn-next');
  if (inactivityBtnNext) {
    inactivityBtnNext.addEventListener('click', () => {
      if (inactivityState.page < inactivityState.totalPages) {
        inactivityState.page++;
        loadAdminInactivity();
      }
    });
  }

  // Paginação dos jogadores inativos agora
  const currentInactiveBtnPrev = document.getElementById('admin-inactivity-current-btn-prev');
  if (currentInactiveBtnPrev) {
    currentInactiveBtnPrev.addEventListener('click', () => {
      if (currentInactiveState.page > 1) {
        currentInactiveState.page--;
        loadAdminCurrentInactivePlayers();
      }
    });
  }

  const currentInactiveBtnNext = document.getElementById('admin-inactivity-current-btn-next');
  if (currentInactiveBtnNext) {
    currentInactiveBtnNext.addEventListener('click', () => {
      if (currentInactiveState.page < currentInactiveState.totalPages) {
        currentInactiveState.page++;
        loadAdminCurrentInactivePlayers();
      }
    });
  }

  // Busca dos jogadores inativos agora
  let currentInactiveSearchTimer = null;
  const currentInactiveSearchInput = document.getElementById('admin-inactivity-current-search-input');
  if (currentInactiveSearchInput) {
    currentInactiveSearchInput.addEventListener('input', () => {
      clearTimeout(currentInactiveSearchTimer);
      currentInactiveSearchTimer = setTimeout(() => {
        currentInactiveState.search = currentInactiveSearchInput.value.trim();
        currentInactiveState.page = 1;
        loadAdminCurrentInactivePlayers();
      }, 300);
    });
  }

  const currentInactiveRefreshBtn = document.getElementById('admin-inactivity-current-btn-refresh');
  if (currentInactiveRefreshBtn) {
    currentInactiveRefreshBtn.addEventListener('click', () => {
      currentInactiveState.page = 1;
      loadAdminCurrentInactivePlayers();
    });
  }

  // Formulário de Casamento Administrativo
  const adminMarryForm = document.getElementById('admin-marry-form');
  if (adminMarryForm) {
    adminMarryForm.addEventListener('submit', handleAdminMarrySubmit);
  }
}

// ========================================================
// AUTENTICAÇÃO DO ADMIN
// ========================================================
async function checkAdminSession() {
  if (!adminToken) {
    showLoginView();
    return;
  }

  try {
    const res = await Api.get('/api/admin/me', {
      'Authorization': `Bearer ${adminToken}`
    });

    if (res.success && res.data?.authenticated) {
      showAdminView();
      loadAdminCatalog();
      loadSuggestions();
    } else {
      showLoginView();
    }
  } catch (_) {
    showLoginView();
  }
}

async function handleAdminLogin(e) {
  e.preventDefault();
  const password = document.getElementById('admin-password-input').value;

  try {
    const res = await Api.post('/api/admin/login', { password });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Senha incorreta.', '❌');
      return;
    }

    adminToken = res.data.token;
    localStorage.setItem('waifu_admin_token', adminToken);

    Api.showToast('Login de administrador realizado!', '🔓');
    showAdminView();
    loadAdminCatalog();
    loadSuggestions();
  } catch (err) {
    Api.showToast('Erro de comunicação no login.', '❌');
  }
}

async function handleAdminLogout() {
  try {
    await Api.post('/api/admin/logout', {}, {
      'Authorization': `Bearer ${adminToken}`
    });
  } catch (_) {}

  adminToken = '';
  localStorage.removeItem('waifu_admin_token');
  showLoginView();
  Api.showToast('Sessão encerrada.', '🔒');
}

function showLoginView() {
  document.getElementById('admin-login-section').classList.remove('hidden');
  document.getElementById('admin-main-section').classList.add('hidden');
  document.getElementById('btn-admin-logout').classList.add('hidden');
}

function showAdminView() {
  document.getElementById('admin-login-section').classList.add('hidden');
  document.getElementById('admin-main-section').classList.remove('hidden');
  document.getElementById('btn-admin-logout').classList.remove('hidden');
}

// ========================================================
// CATÁLOGO E EDIÇÃO DE PERSONAGENS
// ========================================================
async function loadAdminCatalog() {
  const grid = document.getElementById('admin-catalog-grid');
  const totalCountEl = document.getElementById('admin-total-count');
  const pageIndicatorEl = document.getElementById('admin-page-indicator');
  const btnPrev = document.getElementById('admin-btn-prev');
  const btnNext = document.getElementById('admin-btn-next');

  const params = new URLSearchParams({
    page: catalogState.page,
    limit: catalogState.limit
  });
  if (catalogState.search) params.append('search', catalogState.search);
  if (catalogState.rarity) params.append('rarity', catalogState.rarity);
  if (catalogState.gender) params.append('gender', catalogState.gender);
  if (catalogState.maritalStatus) params.append('maritalStatus', catalogState.maritalStatus);
  if (catalogState.status) params.append('status', catalogState.status);
  if (catalogState.sort) params.append('sort', catalogState.sort);

  try {
    let res = await Api.get(`/api/admin/characters?${params.toString()}`, {
      'Authorization': `Bearer ${adminToken}`,
      'Cache-Control': 'no-cache'
    });
    if (!res?.success && (res?.statusCode === 404 || res?.error === 'Not Found')) {
      res = await Api.get(`/characters?${params.toString()}`);
    }
    const resultData = res?.data;
    const characters = resultData?.data || [];

    catalogState.total = resultData?.total || 0;
    catalogState.totalPages = Math.max(1, resultData?.totalPages || 1);

    totalCountEl.textContent = `${catalogState.total.toLocaleString('pt-BR')} personagens`;
    pageIndicatorEl.textContent = `${catalogState.page} / ${catalogState.totalPages}`;
    btnPrev.disabled = catalogState.page <= 1;
    btnNext.disabled = catalogState.page >= catalogState.totalPages;

    grid.innerHTML = '';
    if (characters.length === 0) {
      grid.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 24px;">Nenhum personagem encontrado.</div>';
      return;
    }

    characters.forEach(char => {
      const isMythic = Boolean(char.isMythic || char.baseRarity === 'MYTHIC');
      const rarityKey = isMythic ? 'MYTHIC' : (char.baseRarity || 'COMMON');
      const rarity = RARITY_CONFIG[rarityKey] || RARITY_CONFIG.COMMON;
      const isInactive = char.isActive === false;
      const card = document.createElement('div');
      card.className = `waifu-card rarity-${rarityKey.toLowerCase()}`;
      card.id = `admin-card-${char.id}`;
      card.style.borderColor = isInactive ? '#94a3b8' : (isMythic ? '#a855f7' : (rarityKey === 'COMMON' ? '#000000' : rarity.color));
      if (isInactive) {
        card.style.opacity = '0.85';
        card.style.filter = 'grayscale(25%)';
      }

      const rarityBadgeHtml = isMythic
        ? `<div class="badge-rarity" style="background: linear-gradient(135deg, #581c87, #3b0764); border-color: #c084fc; color: #facc15; font-weight: 900;">🔮 Mítico</div>`
        : `<div class="badge-rarity" style="border-color: ${rarity.color}; color: ${rarity.color};">${rarity.emoji} ${rarity.label}</div>`;

      card.innerHTML = `
        <div class="card-img-wrapper" style="position: relative;">
          <img src="${char.imageUrl || '/media/characters/default.jpg'}" alt="${escapeHtml(char.name)}">
          ${rarityBadgeHtml}
          ${isInactive ? `
            <div style="position: absolute; top: 6px; left: 6px; background: #dc2626; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 6px; border-radius: 4px; border: 1.5px solid #000; z-index: 2; box-shadow: 1px 1px 0 #000;">
              🚫 Desabilitada
            </div>
          ` : ''}
        </div>
        <div class="card-info">
          <div class="card-name">${escapeHtml(char.name)}</div>
          <div class="card-series">${escapeHtml(char.series || 'Sem série')}</div>
          <div class="card-actions" style="display: flex; gap: 4px; margin-top: 8px;">
            <button class="btn-retro btn-sm btn-gold" style="flex: 1;" onclick="openEditCharacterModal('${char.id}')">
              <i class="fas fa-edit"></i> Editar
            </button>
            ${isInactive ? `
              <button class="btn-retro btn-sm" style="background: #22c55e; color: #fff; font-weight: 700; padding: 4px 8px;" title="Reativar waifu" onclick="quickToggleActive('${char.id}', true)">
                <i class="fas fa-undo"></i>
              </button>
            ` : ''}
          </div>
        </div>
      `;
      grid.appendChild(card);
    });
  } catch (err) {
    console.error('Erro ao carregar catálogo admin:', err);
  }
}

async function quickToggleActive(charId, newStatus) {
  try {
    const res = await Api.put(`/api/admin/characters/${encodeURIComponent(charId)}`, {
      isActive: newStatus
    }, {
      'Authorization': `Bearer ${adminToken}`
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao alterar status.', '❌');
      return;
    }

    Api.showToast(newStatus ? 'Personagem reativada com sucesso! ✨' : 'Personagem desabilitada.', '✅');
    loadAdminCatalog();
  } catch (err) {
    Api.showToast('Erro de comunicação com o servidor.', '❌');
  }
}

function renderAdminPhotosGrid() {
  const container = document.getElementById('admin-photos-grid');
  const countEl = document.getElementById('admin-photos-count');
  if (countEl) countEl.textContent = currentEditingImages.length;
  if (!container) return;

  container.innerHTML = '';
  if (currentEditingImages.length === 0) {
    container.innerHTML = '<div style="grid-column: 1 / -1; font-size: 12px; color: #64748b; font-style: italic; padding: 10px; background: #fff; border: 1px dashed #cbd5e1; border-radius: 4px; text-align: center;">Nenhuma foto cadastrada.</div>';
    return;
  }

  currentEditingImages.forEach((imgUrl, idx) => {
    const isPrimary = idx === 0;
    const item = document.createElement('div');
    item.style.position = 'relative';
    item.style.border = isPrimary ? '2px solid #eab308' : '1.5px solid #2d241e';
    item.style.borderRadius = '4px';
    item.style.overflow = 'hidden';
    item.style.background = '#111';
    item.style.boxShadow = isPrimary ? '0 0 6px rgba(234, 179, 8, 0.4)' : 'none';

    item.innerHTML = `
      <div style="aspect-ratio: 9/14; width: 100%; position: relative;">
        <img src="${escapeHtml(imgUrl)}" style="width: 100%; height: 100%; object-fit: cover;" onerror="this.src='/media/characters/default.jpg'">
        ${isPrimary ? '<span style="position: absolute; top: 4px; left: 4px; background: #eab308; color: #000; font-weight: 800; font-size: 10px; padding: 2px 6px; border-radius: 3px; border: 1px solid #000;">⭐ Principal</span>' : ''}
      </div>
      <div style="padding: 4px; background: #fff; border-top: 1px solid #2d241e; display: flex; flex-direction: column; gap: 3px;">
        ${!isPrimary ? `
          <button type="button" class="btn-retro btn-sm btn-gold" style="padding: 2px 4px; font-size: 10px; width: 100%;" onclick="adminSetPrimaryPhoto(${idx})">
            ⭐ Tornar Principal
          </button>
        ` : ''}
        <button type="button" class="btn-retro btn-sm" style="padding: 2px 4px; font-size: 10px; width: 100%;" data-action="replace-photo">
          🔄 Substituir
        </button>
        <button type="button" class="btn-retro btn-sm btn-danger" style="padding: 2px 4px; font-size: 10px; width: 100%;" onclick="adminDeletePhoto(${idx})">
          🗑️ Excluir
        </button>
      </div>
    `;
    item.querySelector('[data-action="replace-photo"]').addEventListener('click', () => triggerAdminReplacePhoto(imgUrl, idx));
    container.appendChild(item);
  });
}

function triggerAdminAddPhoto() {
  adminPhotoAction = 'ADD';
  adminTargetPhoto = null;
  const section = document.getElementById('admin-photo-upload-section');
  const title = document.getElementById('admin-photo-action-title');
  if (title) title.innerHTML = '➕ <b>Adicionar Nova Foto Oficial:</b>';
  if (section) section.classList.remove('hidden');
  const input = document.getElementById('edit-file-input');
  if (input) {
    input.value = '';
    input.click();
  }
}

function triggerAdminReplacePhoto(photoUrl, index) {
  adminPhotoAction = 'REPLACE';
  adminTargetPhoto = photoUrl;
  const section = document.getElementById('admin-photo-upload-section');
  const title = document.getElementById('admin-photo-action-title');
  if (title) title.innerHTML = `🔄 <b>Substituir Foto #${index + 1}:</b>`;
  if (section) section.classList.remove('hidden');
  const input = document.getElementById('edit-file-input');
  if (input) {
    input.value = '';
    input.click();
  }
}

function cancelAdminPhotoUpload() {
  const section = document.getElementById('admin-photo-upload-section');
  if (section) section.classList.add('hidden');
  const container = document.getElementById('admin-cropper-container');
  if (container) container.classList.add('hidden');
  if (adminCropperInstance) {
    adminCropperInstance.destroy();
    adminCropperInstance = null;
  }
  const input = document.getElementById('edit-file-input');
  if (input) input.value = '';
}

async function adminDeletePhoto(index) {
  if (index >= 0 && index < currentEditingImages.length) {
    const confirmed = await Api.showConfirm({
      icon: '🖼️',
      title: 'Remover Foto',
      message: 'Deseja realmente remover esta foto da lista do personagem?',
      confirmText: 'Remover Foto',
      confirmClass: 'btn-danger'
    });
    if (!confirmed) return;
    currentEditingImages.splice(index, 1);
    renderAdminPhotosGrid();
  }
}

function adminSetPrimaryPhoto(index) {
  if (index > 0 && index < currentEditingImages.length) {
    const selected = currentEditingImages.splice(index, 1)[0];
    currentEditingImages.unshift(selected);
    renderAdminPhotosGrid();
  }
}

async function openEditCharacterModal(charId) {
  try {
    let res = await Api.get(`/api/admin/characters/${encodeURIComponent(charId)}`, {
      'Authorization': `Bearer ${adminToken}`,
      'Cache-Control': 'no-cache'
    });
    if (!res?.success && (res?.statusCode === 404 || res?.error === 'Not Found')) {
      res = await Api.get(`/characters/${encodeURIComponent(charId)}`);
    }
    const char = res?.data;
    if (!char) {
      Api.showToast('Personagem não encontrado.', '❌');
      return;
    }

    currentEditingCharacterId = char.id;
    document.getElementById('edit-name').value = char.name || '';
    const seriesEl = document.getElementById('edit-series');
    if (seriesEl) seriesEl.value = char.series || '';
    document.getElementById('edit-rarity').value = char.baseRarity || 'COMMON';
    const genderEl = document.getElementById('edit-gender');
    if (genderEl) genderEl.value = char.gender || 'FEMALE';
    document.getElementById('edit-description').value = char.description || '';
    const tagsEl = document.getElementById('edit-tags');
    if (tagsEl) tagsEl.value = Array.isArray(char.tags) ? char.tags.join(', ') : (char.tags || '');
    const activeEl = document.getElementById('edit-active');
    if (activeEl) activeEl.checked = char.isActive !== false;
    const waifuRankEl = document.getElementById('edit-waifu-rank');
    if (waifuRankEl) waifuRankEl.value = char.waifuRank ?? '';
    const mudaeRankEl = document.getElementById('edit-mudae-rank');
    if (mudaeRankEl) mudaeRankEl.value = char.rank ?? '';

    // Carrega galeria de fotos
    currentEditingImages = Array.isArray(char.imageUrls) ? [...char.imageUrls] : (char.imageUrl ? [char.imageUrl] : []);
    renderAdminPhotosGrid();
    cancelAdminPhotoUpload();

    openModal('modal-edit-char');
  } catch (err) {
    Api.showToast('Erro ao buscar detalhes do personagem.', '❌');
  }
}

async function handleSaveCharacterEdit(e) {
  e.preventDefault();
  if (!currentEditingCharacterId) return;

  const name = document.getElementById('edit-name').value.trim();
  const series = document.getElementById('edit-series')?.value.trim() || '';
  const baseRarity = document.getElementById('edit-rarity').value;
  const gender = document.getElementById('edit-gender')?.value || 'OTHER';
  const description = document.getElementById('edit-description').value.trim();
  const tagsStr = document.getElementById('edit-tags')?.value.trim() || '';
  const tags = tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : [];
  const isActive = document.getElementById('edit-active')?.checked ?? true;
  // Vazio limpa o rank no servidor
  const waifuRank = document.getElementById('edit-waifu-rank')?.value.trim() ?? '';
  const mudaeRank = document.getElementById('edit-mudae-rank')?.value.trim() ?? '';

  const doSave = async (imageBlob = null) => {
    let payload;
    let headers = { 'Authorization': `Bearer ${adminToken}` };

    if (imageBlob) {
      payload = new FormData();
      payload.append('name', name);
      payload.append('series', series);
      payload.append('baseRarity', baseRarity);
      payload.append('gender', gender);
      payload.append('description', description);
      payload.append('tags', tags.join(','));
      payload.append('isActive', isActive ? 'true' : 'false');
      payload.append('waifuRank', waifuRank);
      payload.append('rank', mudaeRank);
      payload.append('imageUrls', JSON.stringify(currentEditingImages));
      payload.append('photoAction', adminPhotoAction);
      if (adminTargetPhoto) {
        payload.append('targetPhoto', adminTargetPhoto);
      }
      payload.append('image', imageBlob, 'admin_crop.png');
    } else {
      payload = {
        name,
        series,
        baseRarity,
        gender,
        description,
        tags,
        isActive,
        waifuRank,
        rank: mudaeRank,
        imageUrls: currentEditingImages,
      };
    }

    try {
      const res = await Api.put(`/api/admin/characters/${encodeURIComponent(currentEditingCharacterId)}`, payload, headers);
      if (!res.success) {
        Api.showToast(res.error?.message || 'Falha ao salvar edição.', '❌');
        return;
      }

      closeModal('modal-edit-char');
      Api.showToast('Personagem e fotos atualizados com sucesso!', '💾');
      loadAdminCatalog();
    } catch (err) {
      Api.showToast('Erro de comunicação ao salvar alterações.', '❌');
    }
  };

  if (adminCropperInstance) {
    const canvas = adminCropperInstance.getCroppedCanvas({ width: 450, height: 700 });
    canvas.toBlob(blob => doSave(blob), 'image/png');
  } else {
    doSave(null);
  }
}

// ========================================================
// MODERAÇÃO DE SUGESTÕES
// ========================================================
async function loadSuggestions() {
  const container = document.getElementById('suggestions-list');

  try {
    const query = new URLSearchParams({
      status: suggestionFilterStatus,
      type: suggestionFilterType || 'all',
      limit: '100',
    });
    const res = await Api.get(`/api/admin/suggestions?${query.toString()}`, {
      'Authorization': `Bearer ${adminToken}`
    });

    const suggestions = res?.data?.data || [];
    currentDisplayedSuggestions = suggestions;

    container.innerHTML = '';
    if (suggestions.length === 0) {
      container.innerHTML = `
        <div style="text-align: center; padding: 36px; background: #fff; border: 2px solid #2d241e; border-radius: 6px;">
          <div style="font-size: 32px; margin-bottom: 6px;">✨</div>
          <p style="font-weight: 700;">Nenhuma sugestão encontrada com status "${suggestionFilterStatus}".</p>
        </div>
      `;
    } else {
      suggestions.forEach(s => {
        container.appendChild(createSuggestionItem(s));
      });
    }
  } catch (err) {
    console.error('Erro ao carregar sugestões:', err);
  }

  // Badge de pendentes + pílulas de tipo se atualizam a cada reload
  // (approve/reject chamam loadSuggestions, então o contador cai sozinho)
  refreshSuggestionTypeCounts();
}

// ========================================================
// PÍLULAS DE TIPO + BADGE DE PENDENTES (Moderação de Sugestões)
// ========================================================
async function refreshSuggestionTypeCounts() {
  const pendingBadge = document.getElementById('pending-badge');
  const typePills = document.querySelectorAll('#suggestion-type-pills .retro-pill');

  try {
    const res = await Api.get('/api/admin/suggestions/type-counts', {
      'Authorization': `Bearer ${adminToken}`
    });

    const counts = res?.data?.byType || {};
    const total = res?.data?.total ?? 0;

    if (pendingBadge) pendingBadge.textContent = total;

    typePills.forEach(pill => {
      const type = pill.dataset.type || 'all';
      if (!pill.dataset.baseLabel) pill.dataset.baseLabel = pill.textContent.trim();
      const base = pill.dataset.baseLabel;
      const n = type === 'all' ? total : (counts[type] || 0);

      if (n > 0) {
        pill.textContent = `${base} (${n})`;
        pill.classList.remove('pill-dim');
      } else {
        pill.textContent = base;
        pill.classList.add('pill-dim');
      }
    });
  } catch (err) {
    console.error('Erro ao atualizar contagem de tipos de sugestão:', err);
  }
}

function createSuggestionItem(s) {
  const card = document.createElement('div');
  card.style.background = '#ffffff';
  card.style.border = '2px solid #2d241e';
  card.style.borderRadius = '6px';
  card.style.boxShadow = '3px 3px 0px #2d241e';
  card.style.padding = '16px';
  card.id = `suggestion-${s.id}`;

  const isPending = s.status === 'PENDING';
  const char = s.character || {};
  const user = s.user || {};
  const currentRarity = RARITY_CONFIG[s.currentRarity || char.baseRarity] || RARITY_CONFIG.COMMON;
  const suggestedRarity = RARITY_CONFIG[s.suggestedRarity] || RARITY_CONFIG.COMMON;

  let bodyContent = '';

  if (s.type === 'RARITY') {
    const fromRarityStr = s.currentRarity || char.baseRarity || 'COMMON';
    const toRarityStr = s.suggestedRarity || 'COMMON';
    bodyContent = `
      <div style="margin: 10px 0; background: #fffdf5; border: 1.5px solid #2d241e; border-radius: 6px; padding: 12px;">
        <div style="display: flex; gap: 12px; align-items: center; margin-bottom: 8px; flex-wrap: wrap;">
          <span style="font-size: 13px; font-weight: 700;">Mudança de Raridade:</span>
          <span class="badge-rarity" style="position: static; border-color: ${currentRarity.color}; color: ${currentRarity.color};">
            ${currentRarity.emoji} ${currentRarity.label}
          </span>
          <span style="font-weight: 800; font-size: 14px;">➔</span>
          <span class="badge-rarity" style="position: static; border-color: ${suggestedRarity.color}; color: ${suggestedRarity.color};">
            ${suggestedRarity.emoji} ${suggestedRarity.label}
          </span>
          <code style="background: #e2e8f0; padding: 2px 6px; border-radius: 4px; font-weight: 800; font-size: 12px;">${fromRarityStr} -> ${toRarityStr}</code>
        </div>
        <div style="font-size: 13px; font-weight: 600; color: #475569;">
          <strong>Justificativa do Usuário:</strong> <em>"${escapeHtml(s.reason || 'Sem justificativa')}"</em>
        </div>
      </div>
    `;
  } else if (s.type === 'EDIT') {
    const nameChanged = s.suggestedName && s.suggestedName.trim() !== (char.name || '').trim();
    const seriesChanged = s.suggestedSeries && s.suggestedSeries.trim() !== (char.series || '').trim();
    const genderChanged = s.suggestedGender && s.suggestedGender !== char.gender;
    const rarityChanged = s.suggestedRarity && s.suggestedRarity !== (char.baseRarity || s.currentRarity);
    const stripRankTag = (tags) => (tags || []).filter((t) => !String(t).toLowerCase().startsWith('mudae-rank:'));
    const curTagsNorm = [...stripRankTag(char.tags)].sort().join(',');
    const sugTagsNorm = [...stripRankTag(s.suggestedTags)].sort().join(',');
    const tagsChanged = s.suggestedTags && stripRankTag(s.suggestedTags).length > 0 && sugTagsNorm !== curTagsNorm;
    const rankChanged = s.suggestedRank !== undefined && s.suggestedRank !== null && s.suggestedRank !== char.rank;
    const curDesc = (char.description || '').trim();
    const sugDesc = (s.suggestedDescription || '').trim();
    const descChanged = s.suggestedDescription !== undefined && s.suggestedDescription !== null && sugDesc !== curDesc;

    const hasAnyChange = nameChanged || seriesChanged || genderChanged || rarityChanged || tagsChanged || descChanged || rankChanged;

    bodyContent = `
      <div style="margin: 10px 0; background: #eff6ff; border: 1.5px solid #3b82f6; border-radius: 6px; padding: 12px;">
        <div style="font-weight: 800; font-size: 14px; margin-bottom: 8px; color: #1e40af;">
          📝 Sugestão de Edição de Dados do Personagem
        </div>
        ${!hasAnyChange ? `
          <div style="margin-bottom: 10px; background: #fef3c7; border: 1.5px solid #f59e0b; color: #92400e; padding: 10px; border-radius: 6px; font-size: 13px;">
            <strong>⚠️ Nenhum campo com alteração direta detectada!</strong><br>
            Os valores enviados para nome, série, gênero, raridade, tags e biografia são idênticos aos já cadastrados no catálogo.<br>
            <span style="font-size: 12px; color: #78350f;">O usuário colocou a proposta/informação apenas na <strong>Justificativa</strong> abaixo.</span>
          </div>
          <div style="margin-bottom: 10px; font-size: 12px; background: #fff; padding: 8px; border-radius: 4px; border: 1px solid #cbd5e1;">
            <strong>Descrição / Biografia Atual no Catálogo:</strong><br>
            <em style="color: #475569;">"${escapeHtml(char.description || s.suggestedDescription || 'Sem biografia cadastrada')}"</em>
          </div>
        ` : `
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 8px; font-size: 13px;">
            ${nameChanged ? `<div><strong>Nome:</strong> <span style="text-decoration: line-through; color: #64748b;">${escapeHtml(char.name || '')}</span> ➔ <strong style="color: #2563eb;">${escapeHtml(s.suggestedName)}</strong></div>` : ''}
            ${seriesChanged ? `<div><strong>Série:</strong> <span style="text-decoration: line-through; color: #64748b;">${escapeHtml(char.series || '')}</span> ➔ <strong style="color: #2563eb;">${escapeHtml(s.suggestedSeries)}</strong></div>` : ''}
            ${genderChanged ? `<div><strong>Gênero:</strong> <span style="text-decoration: line-through; color: #64748b;">${escapeHtml(char.gender || '(não definido)')}</span> ➔ <strong style="color: #2563eb;">${escapeHtml(s.suggestedGender)}</strong></div>` : ''}
            ${rarityChanged ? `<div><strong>Raridade:</strong> <span style="text-decoration: line-through; color: #64748b;">${escapeHtml(char.baseRarity || '')}</span> ➔ <strong style="color: #2563eb;">${escapeHtml(char.baseRarity)} -> ${escapeHtml(s.suggestedRarity)}</strong></div>` : ''}
            ${tagsChanged ? `<div><strong>Tags:</strong> <strong style="color: #2563eb;">${escapeHtml(stripRankTag(char.tags).join(', ') || '(nenhuma)')} ➔ ${escapeHtml(stripRankTag(s.suggestedTags).join(', '))}</strong></div>` : ''}
            ${rankChanged ? `<div><strong>🌐 Rank Mudae:</strong> <span style="text-decoration: line-through; color: #64748b;">${char.rank ?? '(sem rank)'}</span> ➔ <strong style="color: #2563eb;">${s.suggestedRank}</strong></div>` : ''}
          </div>
          ${descChanged ? `
            <div style="margin-top: 8px; font-size: 12px; background: #fff; padding: 8px; border-radius: 4px; border: 1px solid #bfdbfe;">
              <strong>Nova Descrição Sugerida:</strong><br>${escapeHtml(s.suggestedDescription)}
            </div>
          ` : ''}
        `}
        <div style="margin-top: 8px; font-size: 13px; font-weight: 600; color: #334155;">
          <strong>Justificativa do Usuário:</strong> <em>"${escapeHtml(s.reason || 'Sem justificativa')}"</em>
        </div>
      </div>
    `;
  } else if (s.type === 'IMAGE') {
    const act = s.actionData?.action;
    const target = s.actionData?.targetPhoto;
    if (act === 'DELETE') {
      const targetSrc = target ? (target.startsWith('http') ? target : `/media/${target}`) : (char.imageUrl || '/media/characters/default.jpg');
      bodyContent = `
        <div style="margin: 10px 0; background: #fef2f2; border: 1.5px solid #ef4444; border-radius: 6px; padding: 12px;">
          <div style="display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap;">
            <div>
              <span style="font-size: 12px; font-weight: 800; color: #dc2626; display: block; margin-bottom: 4px;">⚠️ Foto Apontada para Remoção:</span>
              <div style="width: 100px; aspect-ratio: 9/14; border: 2px solid #ef4444; border-radius: 4px; overflow: hidden;">
                <img src="${targetSrc}" style="width: 100%; height: 100%; object-fit: cover;">
              </div>
            </div>
            <div style="flex: 1; min-width: 200px;">
              <span style="background: #ef4444; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 4px;">🗑️ SUGESTÃO: EXCLUSÃO DE FOTO</span>
              <p style="font-size: 13px; color: #1e293b; margin-top: 6px;">O usuário sugeriu <strong>excluir</strong> uma foto da galeria do personagem.</p>
              <p style="font-size: 13px; color: #475569; margin-top: 6px;"><strong>Motivo informado:</strong> <em>"${escapeHtml(s.reason || 'Foto incorreta ou com problema.')}"</em></p>
              <div style="margin-top: 8px; font-size: 12px; color: #b91c1c; font-weight: bold; background: #fee2e2; padding: 6px 10px; border-radius: 4px; border: 1px solid #fca5a5;">
                Ao aceitar, esta foto específica será desvinculada do personagem.
              </div>
            </div>
          </div>
        </div>
      `;
    } else if (act === 'REPLACE') {
      const targetSrc = target ? (target.startsWith('http') ? target : `/media/${target}`) : (char.imageUrl || '/media/characters/default.jpg');
      bodyContent = `
        <div style="margin: 10px 0; background: #eff6ff; border: 1.5px solid #3b82f6; border-radius: 6px; padding: 12px;">
          <div style="display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap;">
            <div>
              <span style="font-size: 12px; font-weight: 700; color: #64748b; display: block; margin-bottom: 4px;">Foto Atual (a ser substituída):</span>
              <div style="width: 100px; aspect-ratio: 9/14; border: 1.5px solid #2d241e; border-radius: 4px; overflow: hidden; opacity: 0.75;">
                <img src="${targetSrc}" style="width: 100%; height: 100%; object-fit: cover;">
              </div>
            </div>
            <div>
              <span style="font-size: 12px; font-weight: 800; color: #2563eb; display: block; margin-bottom: 4px;">🔄 Nova Foto Sugerida (Troca):</span>
              <div style="width: 100px; aspect-ratio: 9/14; border: 2px solid #2563eb; border-radius: 4px; overflow: hidden; box-shadow: 2px 2px 0px #2d241e;">
                <img src="${s.imageUrl}" style="width: 100%; height: 100%; object-fit: cover;">
              </div>
            </div>
            <div style="flex: 1; min-width: 200px;">
              <span style="background: #2563eb; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 4px;">🔄 SUGESTÃO: TROCAR FOTO ATUAL</span>
              <p style="font-size: 13px; color: #1e293b; margin-top: 6px;">O usuário sugeriu <strong>SUBSTITUIR</strong> a foto atual do personagem por esta nova foto enviada.</p>
              <p style="font-size: 13px; color: #475569; margin-top: 6px;"><strong>Motivo informado:</strong> <em>"${escapeHtml(s.reason || 'Substituição de foto.')}"</em></p>
              <div style="margin-top: 8px; font-size: 12px; color: #1d4ed8; font-weight: 600; background: #dbeafe; padding: 6px 10px; border-radius: 4px; border: 1px solid #bfdbfe;">
                💡 Você pode aceitar substituindo a foto atual OU forçar adicioná-la como foto nova na galeria pelos botões abaixo.
              </div>
            </div>
          </div>
        </div>
      `;
    } else {
      bodyContent = `
        <div style="margin: 10px 0; background: #f0fdf4; border: 1.5px solid #22c55e; border-radius: 6px; padding: 12px;">
          <div style="display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap;">
            <div>
              <span style="font-size: 12px; font-weight: 700; color: #64748b; display: block; margin-bottom: 4px;">Foto Atual:</span>
              <div style="width: 100px; aspect-ratio: 9/14; border: 1.5px solid #2d241e; border-radius: 4px; overflow: hidden;">
                <img src="${char.imageUrl || '/media/characters/default.jpg'}" style="width: 100%; height: 100%; object-fit: cover;">
              </div>
            </div>
            <div>
              <span style="font-size: 12px; font-weight: 800; color: #16a34a; display: block; margin-bottom: 4px;">➕ Nova Foto Sugerida (Adição):</span>
              <div style="width: 100px; aspect-ratio: 9/14; border: 2px solid #16a34a; border-radius: 4px; overflow: hidden; box-shadow: 2px 2px 0px #2d241e;">
                <img src="${s.imageUrl}" style="width: 100%; height: 100%; object-fit: cover;">
              </div>
            </div>
            <div style="flex: 1; min-width: 200px;">
              <span style="background: #16a34a; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 4px;">➕ SUGESTÃO: ADICIONAR NOVA FOTO</span>
              <p style="font-size: 13px; color: #1e293b; margin-top: 6px;">O usuário sugeriu <strong>ADICIONAR</strong> esta foto à galeria do personagem (mantendo a foto atual).</p>
              <p style="font-size: 13px; color: #475569; margin-top: 6px;"><strong>Comentário / Motivo:</strong> <em>"${escapeHtml(s.reason || 'Sem comentário')}"</em></p>
              <div style="margin-top: 8px; font-size: 12px; color: #15803d; font-weight: 600; background: #dcfce7; padding: 6px 10px; border-radius: 4px; border: 1px solid #bbf7d0;">
                💡 Você pode aceitar adicionando como nova foto OU forçar a troca da foto atual pelos botões abaixo.
              </div>
            </div>
          </div>
        </div>
      `;
    }
  } else if (s.type === 'MARRIAGE_PHOTO') {
    bodyContent = `
      <div style="margin: 10px 0; background: #fdf2f8; border: 1.5px solid #ec4899; border-radius: 6px; padding: 12px;">
        <div style="display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap;">
          <div>
            <span style="font-size: 12px; font-weight: 800; color: #ec4899; display: block; margin-bottom: 4px;">💍 Foto Enviada pelo Jogador:</span>
            <div style="width: 110px; border: 2px solid #ec4899; border-radius: 4px; overflow: hidden; box-shadow: 2px 2px 0px #2d241e;">
              <img src="${s.imageUrl}" style="width: 100%; display: block; object-fit: cover;">
            </div>
          </div>
          <div style="flex: 1; min-width: 200px;">
            <span style="background: #ec4899; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 4px;">💍 SUGESTÃO: FOTO OFICIAL DE CASAMENTO</span>
            <p style="font-size: 13px; color: #1e293b; margin-top: 6px;">O usuário casado com este personagem enviou uma foto própria para valer como <strong>foto oficial do casamento</strong> do casal.</p>
            <p style="font-size: 13px; color: #475569; margin-top: 6px;"><strong>Comentário / Motivo:</strong> <em>"${escapeHtml(s.reason || 'Sem comentário')}"</em></p>
            <div style="margin-top: 8px; font-size: 12px; color: #9d174d; font-weight: 600; background: #fce7f3; padding: 6px 10px; border-radius: 4px; border: 1px solid #fbcfe8;">
              💡 Ao aceitar, esta foto passa a ser a foto oficial do casamento no site (sobrepõe a foto gerada pelas Ravenas; gerar uma nova foto depois desfaz o override).
            </div>
          </div>
        </div>
      </div>
    `;
  } else if (s.type === 'NEW_CHARACTER') {
    bodyContent = `
      <div style="margin: 10px 0; background: #fffdf5; border: 1.5px solid #2d241e; border-radius: 6px; padding: 12px;">
        <div style="display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap;">
          ${s.imageUrl ? `
            <div>
              <span style="font-size: 12px; font-weight: 700; display: block; margin-bottom: 4px;">Foto Sugerida:</span>
              <div style="width: 100px; aspect-ratio: 9/14; border: 2px solid #22c55e; border-radius: 4px; overflow: hidden; box-shadow: 2px 2px 0px #2d241e;">
                <img src="${s.imageUrl}" style="width: 100%; height: 100%; object-fit: cover;">
              </div>
            </div>
          ` : ''}
          <div style="flex: 1; min-width: 200px;">
            <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 6px; flex-wrap: wrap;">
              <span class="badge-rarity" style="position: static; border-color: ${suggestedRarity.color}; color: ${suggestedRarity.color};">
                ${suggestedRarity.emoji} ${suggestedRarity.label}
              </span>
              <span class="badge-rarity" style="position: static; border-color: #64748b; color: #475569;">
                ${s.suggestedGender === 'MALE' ? '♂ Masculino' : (s.suggestedGender === 'OTHER' ? '⚧ Outro' : '♀ Feminino')}
              </span>
              <span style="font-weight: 800; font-size: 15px;">${escapeHtml(s.characterName || 'Sem nome')}</span>
              <span style="font-size: 12px; color: #64748b;">(${escapeHtml(s.series || 'Sem série')})</span>
            </div>
            ${s.description ? `<p style="font-size: 12px; color: #475569; margin-bottom: 6px;"><strong>Descrição:</strong> ${escapeHtml(s.description)}</p>` : ''}
            <p style="font-size: 12px; color: #475569;"><strong>Motivo do Usuário:</strong> <em>"${escapeHtml(s.reason || 'Sem motivo informado')}"</em></p>
            <div style="margin-top: 8px; font-size: 12px; color: #16a34a; font-weight: bold; background: #f0fdf4; padding: 6px 10px; border-radius: 4px; border: 1px solid #bbf7d0;">
              ✨ Ao aceitar, o personagem será adicionado ao catálogo oficial e adicionado na Wishlist do autor automaticamente (se houver vaga).
            </div>
          </div>
        </div>
      </div>
    `;
  } else if (s.type === 'DELETE_CHARACTER') {
    bodyContent = `
      <div style="margin: 10px 0; background: #fef2f2; border: 1.5px solid #ef4444; border-radius: 6px; padding: 12px;">
        <div style="display: flex; gap: 16px; align-items: flex-start; flex-wrap: wrap;">
          <div>
            <div style="width: 80px; aspect-ratio: 9/14; border: 1.5px solid #2d241e; border-radius: 4px; overflow: hidden;">
              <img src="${char.imageUrl || '/media/characters/default.jpg'}" style="width: 100%; height: 100%; object-fit: cover;">
            </div>
          </div>
          <div style="flex: 1; min-width: 200px;">
            <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 6px;">
              <span style="background: #ef4444; color: #fff; font-size: 11px; font-weight: 800; padding: 2px 8px; border-radius: 4px;">🔞 DENÚNCIA / EXCLUSÃO</span>
              <strong style="font-size: 15px;">${escapeHtml(char.name || s.characterName || 'Personagem')}</strong>
            </div>
            <p style="font-size: 13px; color: #991b1b; font-weight: 600; margin-top: 4px;">
              <strong>Motivo da Denúncia:</strong> <em>"${escapeHtml(s.reason || 'Conteúdo impróprio / pedido de exclusão.')}"</em>
            </p>
            <div style="margin-top: 8px; font-size: 12px; color: #b91c1c; font-weight: bold; background: #fee2e2; padding: 6px 10px; border-radius: 4px; border: 1px solid #fca5a5;">
              ⚠️ Ao aceitar, o personagem será excluído permanentemente do jogo, haréns e wishlists.
            </div>
          </div>
        </div>
      </div>
    `;
  }

  const charTitle = s.type === 'NEW_CHARACTER' ? (s.characterName || 'Novo Personagem') : (char.name || 'Personagem');
  const charSeries = s.type === 'NEW_CHARACTER' ? (s.series || 'Sem série') : (char.series || 'Sem série');
  const userName = user.name || (s.type === 'DELETE_CHARACTER' ? 'Denúncia Pública / Jogador' : 'Jogador');

  // Avisos de casamento/soulmate (compactos, sem nome do cônjuge; soulmate em rosa)
  let marriageHtml = '';
  if (s.isSoulmateOfSuggester) {
    marriageHtml = `<div style="margin: 6px 0; font-size: 11px; font-weight: 800; color: #9d174d; background: #fdf2f8; border: 1px solid #f9a8d4; border-radius: 4px; padding: 3px 8px;">💖 Soulmate do autor</div>`;
  } else if (s.isSoulmate) {
    marriageHtml = `<div style="margin: 6px 0; font-size: 11px; font-weight: 800; color: #be185d; background: #fdf2f8; border: 1px solid #fbcfe8; border-radius: 4px; padding: 3px 8px;">💖 Soulmate</div>`;
  } else if (s.isMarriedToSuggester) {
    marriageHtml = `<div style="margin: 6px 0; font-size: 11px; font-weight: 800; color: #991b1b; background: #fef2f2; border: 1px solid #fca5a5; border-radius: 4px; padding: 3px 8px;">💍 Casado com o autor</div>`;
  } else if (s.marriage) {
    marriageHtml = `<div style="margin: 6px 0; font-size: 11px; font-weight: 700; color: #475569; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 4px; padding: 3px 8px;">💍 Casado</div>`;
  }

  // Controles de bloqueio de sugestões
  const targetUserId = s.userId || user.id;
  let userBlockHtml = '';
  if (targetUserId) {
    if (s.isUserBlocked) {
      const dur = s.userBlockInfo?.duration === 'forever' ? 'Pra sempre' : `Até ${new Date(s.userBlockInfo?.expiresAt).toLocaleDateString('pt-BR')}`;
      userBlockHtml = `
        <span style="background: #fee2e2; border: 1.5px solid #dc2626; color: #991b1b; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 800; margin-left: 6px;" title="Bloqueado de enviar sugestões">
          🚫 Bloqueado (${dur})
        </span>
        <button class="btn-retro btn-sm" style="margin-left: 4px; font-size: 11px; padding: 2px 6px;" data-action="unblock-user-suggestions" title="Desbloquear envio de sugestões deste usuário">
          <i class="fas fa-unlock"></i> Desbloquear
        </button>
      `;
    } else {
      userBlockHtml = `
        <button class="btn-retro btn-sm btn-danger" style="margin-left: 6px; font-size: 11px; padding: 2px 6px;" data-action="block-user-suggestions" title="Bloquear este usuário de enviar sugestões por suspeita de spam">
          <i class="fas fa-ban"></i> Bloquear
        </button>
      `;
    }
  }

  let aiAdvisorHtml = '';
  if (s.aiAdvisor) {
    aiAdvisorHtml = `
      <div style="margin: 10px 0;" id="ai-advisor-container-${s.id}">
        ${formatAiAdvisorCard(s.aiAdvisor, s.id, true)}
      </div>
    `;
  } else if (s.type === 'RARITY' || s.suggestedRarity || s.type === 'EDIT' || s.type === 'NEW_CHARACTER') {
    aiAdvisorHtml = `
      <div style="margin: 8px 0;" id="ai-advisor-container-${s.id}">
        <button class="btn-retro btn-sm" style="font-size: 11px; background: #fdf4ff; border-color: #d946ef; color: #86198f; font-weight: 700;" onclick="fetchAiAdvisor('${s.id}')" id="btn-ai-${s.id}">
          <i class="fas fa-robot"></i> 🤖 Consultar Parecer da IA
        </button>
      </div>
    `;
  }

  let actionButtonsHtml = '';
  if (isPending) {
    if (s.type === 'IMAGE' && s.imageUrl) {
      const isReplaceProposal = s.actionData?.action === 'REPLACE';
      const proposedLabel = isReplaceProposal ? 'Trocar' : 'Adicionar';
      actionButtonsHtml = `
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; flex-wrap: wrap;">
          <button class="btn-retro btn-sm btn-danger" onclick="rejectSuggestion('${s.id}')">
            <i class="fas fa-times"></i> Recusar
          </button>
          <button class="btn-retro btn-sm" style="background: #2563eb; color: #fff; font-weight: 700;" onclick="approveSuggestion('${s.id}', { overridePhotoAction: 'ADD' })" title="Adiciona como foto nova na galeria do personagem sem remover a foto atual">
            <i class="fas fa-plus"></i> Aceitar (Nova Foto)
          </button>
          <button class="btn-retro btn-sm" style="background: #d97706; color: #fff; font-weight: 700;" onclick="approveSuggestion('${s.id}', { overridePhotoAction: 'REPLACE' })" title="Substitui a foto atual do personagem pela nova foto enviada">
            <i class="fas fa-sync-alt"></i> Aceitar (Trocar Foto Atual)
          </button>
          <button class="btn-retro btn-sm btn-gold" onclick="approveSuggestion('${s.id}')" title="Aceita conforme a solicitação original (${proposedLabel})">
            <i class="fas fa-check"></i> Aceitar Proposto (${proposedLabel})
          </button>
        </div>
      `;
    } else if (s.type === 'MARRIAGE_PHOTO' && s.imageUrl) {
      actionButtonsHtml = `
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; flex-wrap: wrap;">
          <button class="btn-retro btn-sm btn-danger" onclick="rejectSuggestion('${s.id}')">
            <i class="fas fa-times"></i> Recusar
          </button>
          <button class="btn-retro btn-sm" style="background: #2563eb; color: #fff; font-weight: 700;" onclick="acceptAsGallerySuggestion('${s.id}')" title="Adiciona a foto à galeria do personagem, sem virar foto oficial de casamento (para o usuário, aparece negada: Aceita como foto de personagem)">
            <i class="fas fa-plus"></i> + Add Foto
          </button>
          <button class="btn-retro btn-sm btn-gold" onclick="approveSuggestion('${s.id}')" title="Aceita como foto oficial do casamento">
            <i class="fas fa-check"></i> Aceitar e Aplicar
          </button>
        </div>
      `;
    } else {
      const isRarityChange = s.type === 'RARITY' || (s.type === 'EDIT' && Boolean(s.suggestedRarity)) || s.type === 'NEW_CHARACTER';
      const isMarriedChar = Boolean(s.isMarriedToSuggester || s.marriage || char.wasEverMarried || char.isClaimed);
      // O personagem JÁ é Lendário: não há upgrade de raridade a validar, o Lendário continua liberado.
      const isAlreadyLegendary = char.baseRarity === 'LEGENDARY';

      if (isRarityChange) {
        actionButtonsHtml = `
          <div style="display: flex; justify-content: flex-end; gap: 6px; margin-top: 10px; flex-wrap: wrap; align-items: center;">
            <button class="btn-retro btn-sm btn-danger" onclick="rejectSuggestion('${s.id}')">
              <i class="fas fa-times"></i> Recusar
            </button>
            <button class="btn-retro btn-sm btn-gold" onclick="approveSuggestion('${s.id}')" title="Aceita conforme a solicitação original">
              <i class="fas fa-check"></i> Aceitar (${s.suggestedRarity || 'Proposto'})
            </button>
            <div style="display: inline-flex; gap: 4px; border-left: 2px solid #cbd5e1; padding-left: 8px; margin-left: 4px; flex-wrap: wrap; align-items: center;">
              <span style="font-size: 11px; font-weight: 800; color: #64748b; margin-right: 2px;">Aceitar como:</span>
              <button class="btn-retro btn-sm" style="background: #f1f5f9; border-color: #94a3b8; color: #334155; font-weight: 700; padding: 3px 8px; font-size: 11px;" onclick="approveSuggestion('${s.id}', { overrideRarity: 'COMMON' })" title="Aceitar com raridade Comum">
                ⚪ Comum
              </button>
              <button class="btn-retro btn-sm" style="background: #f0fdf4; border-color: #22c55e; color: #15803d; font-weight: 700; padding: 3px 8px; font-size: 11px;" onclick="approveSuggestion('${s.id}', { overrideRarity: 'UNCOMMON' })" title="Aceitar com raridade Incomum">
                🟢 Incomum
              </button>
              <button class="btn-retro btn-sm" style="background: #eff6ff; border-color: #3b82f6; color: #1d4ed8; font-weight: 700; padding: 3px 8px; font-size: 11px;" onclick="approveSuggestion('${s.id}', { overrideRarity: 'RARE' })" title="Aceitar com raridade Raro">
                🔵 Raro
              </button>
              <button class="btn-retro btn-sm" style="background: #faf5ff; border-color: #a855f7; color: #7e22ce; font-weight: 700; padding: 3px 8px; font-size: 11px;" onclick="approveSuggestion('${s.id}', { overrideRarity: 'EPIC' })" title="Aceitar com raridade Épico">
                🟣 Épico
              </button>
              ${(!isMarriedChar || isAlreadyLegendary || s.type === 'NEW_CHARACTER') ? `
                <button class="btn-retro btn-sm" style="background: #fefce8; border-color: #eab308; color: #a16207; font-weight: 700; padding: 3px 8px; font-size: 11px;" onclick="approveSuggestion('${s.id}', { overrideRarity: 'LEGENDARY' })" title="Aceitar com raridade Lendário">
                  ⭐ Lendário
                </button>
              ` : ''}
            </div>
          </div>
        `;
      } else {
        actionButtonsHtml = `
          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px;">
            <button class="btn-retro btn-sm btn-danger" onclick="rejectSuggestion('${s.id}')">
              <i class="fas fa-times"></i> Recusar
            </button>
            <button class="btn-retro btn-sm btn-gold" onclick="approveSuggestion('${s.id}')">
              <i class="fas fa-check"></i> Aceitar e Aplicar
            </button>
          </div>
        `;
      }
    }
  } else {
    const isAiAutoApproved = s.reviewedBy && s.reviewedBy.includes('ia-auto-approval');
    const reviewerText = isAiAutoApproved ? '🤖 Consenso com IA' : (s.reviewedBy ? `por ${escapeHtml(s.reviewedBy)}` : '');
    let extraButtonsHtml = '';
    if (s.status === 'REJECTED') {
      extraButtonsHtml = `<button class="btn-retro btn-sm" onclick="restoreSuggestion('${s.id}')" title="Voltar para pendente para nova avaliação"><i class="fas fa-undo"></i> Restaurar</button>`;
    } else if (s.type === 'DELETE_CHARACTER' && char.isActive === false) {
      extraButtonsHtml = `<button class="btn-retro btn-sm btn-danger" onclick="openRestoreDeletedModal('${s.id}')" title="Reativar o personagem excluído (com ou sem estorno da bonificação)"><i class="fas fa-undo"></i> Restaurar personagem</button>`;
    } else if (s.type !== 'DELETE_CHARACTER') {
      extraButtonsHtml = `<button class="btn-retro btn-sm" onclick="undoApprovedSuggestion('${s.id}')" title="Voltar o personagem ao estado anterior à aprovação e devolver a sugestão para pendente"><i class="fas fa-undo"></i> Desfazer</button>`;
    }
    actionButtonsHtml = `
      <div style="display: flex; justify-content: flex-end; align-items: center; gap: 8px; font-size: 12px; font-weight: 800; color: ${s.status === 'APPROVED' ? '#16a34a' : '#dc2626'}; flex-wrap: wrap;">
        ${isAiAutoApproved ? '<span style="background: #fdf4ff; border: 1.5px solid #d946ef; color: #86198f; padding: 2px 8px; border-radius: 4px; font-size: 11px;">🤖 AUTO-APROVADO POR IA</span>' : ''}
        <span>Status: ${s.status === 'APPROVED' ? 'APROVADA E APLICADA ✅' : 'RECUSADA ❌'} ${reviewerText ? `(${reviewerText})` : ''}</span>
        ${extraButtonsHtml}
      </div>
    `;
  }

  const charRarity = char.baseRarity || s.suggestedRarity || null;
  const charRarityEmoji = charRarity && RARITY_CONFIG[charRarity] ? RARITY_CONFIG[charRarity].emoji : '';
  const charRarityLabel = charRarity && RARITY_CONFIG[charRarity] ? RARITY_CONFIG[charRarity].label : '';
  const catalogSearchUrl = `/admin?q=${encodeURIComponent(charTitle)}`;
  const duplicatesHtml = s.type === 'DELETE_CHARACTER'
    ? `<div id="dup-container-${s.id}" style="margin: 10px 0; background: #f8fafc; border: 2px solid #cbd5e1; border-radius: 6px; padding: 10px;">
         <div style="font-size: 12px; font-weight: 800; color: #475569;">
           <i class="fas fa-spinner fa-spin"></i> Buscando possíveis duplicatas...
         </div>
       </div>`
    : '';

  card.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 1px dashed #cbd5e1; padding-bottom: 8px; flex-wrap: wrap; gap: 8px;">
      <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
        <a href="${catalogSearchUrl}" target="_blank" rel="noopener noreferrer" style="color: #1d4ed8; text-decoration: none; font-size: 15px; font-weight: 800; display: inline-flex; align-items: center; gap: 4px;" title="Buscar '${escapeHtml(charTitle)}' no catálogo do admin em nova aba">
          <span>${escapeHtml(charTitle)}</span>
          <i class="fas fa-external-link-alt" style="font-size: 11px; opacity: 0.7;"></i>
        </a>
        ${charRarityEmoji ? `<span title="Raridade: ${escapeHtml(charRarityLabel)}" style="font-size: 15px;">${charRarityEmoji}</span>` : ''}
        ${(char.id || s.characterId) ? `
          <a href="/character/${encodeURIComponent(char.id || s.characterId)}" target="_blank" rel="noopener noreferrer" class="btn-retro btn-sm" style="font-size: 11px; padding: 2px 8px; text-decoration: none; background: #eff6ff; border-color: #3b82f6; color: #1d4ed8; font-weight: 700;" title="Abrir página do personagem em nova aba">
            <i class="fas fa-eye"></i> Ver Waifu
          </a>
        ` : ''}
        <span style="font-size: 12px; color: #64748b;">(${escapeHtml(charSeries)})</span>
      </div>
      <div style="font-size: 12px; font-weight: 700; display: flex; align-items: center; flex-wrap: wrap;">
        <span>Sugerido por: <strong>${escapeHtml(userName)}</strong> em ${new Date(s.createdAt).toLocaleDateString('pt-BR')}</span>
        ${userBlockHtml}
      </div>
    </div>

    ${marriageHtml}

    ${bodyContent}

    ${duplicatesHtml}

    ${aiAdvisorHtml}

    ${actionButtonsHtml}
  `;

  if (s.type === 'DELETE_CHARACTER') {
    setTimeout(() => loadPossibleDuplicates(s.id), 0);
  }

  if (targetUserId) {
    card.querySelector('[data-action="unblock-user-suggestions"]')
      ?.addEventListener('click', () => unblockUserSuggestions(targetUserId));
    card.querySelector('[data-action="block-user-suggestions"]')
      ?.addEventListener('click', () => openBlockSuggestionsModal(targetUserId, userName));
  }

  return card;
}

function openBlockSuggestionsModal(userId, userName) {
  const modal = document.getElementById('modal-block-suggestions');
  if (!modal) return;
  document.getElementById('block-suggestions-user-id').value = userId;
  document.getElementById('block-suggestions-user-name').textContent = userName;
  modal.classList.remove('hidden');
}

async function confirmBlockSuggestions() {
  const userId = document.getElementById('block-suggestions-user-id').value;
  const durationInput = document.querySelector('input[name="block-suggestions-duration"]:checked');
  const duration = durationInput ? durationInput.value : '24h';

  if (!userId) {
    Api.showToast('ID do usuário não identificado.', '❌');
    return;
  }

  const btn = document.getElementById('btn-confirm-block-suggestions');
  if (btn) btn.disabled = true;
  Api.showLoading('Aguarde... Bloqueando usuário...', 'Registrando bloqueio de sugestões no Redis...');

  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/block-suggestions`, {
      duration,
      reason: 'Suspeita de spam',
    }, {
      'Authorization': `Bearer ${adminToken}`,
    });

    if (res.success) {
      Api.showToast(res.data?.message || 'Usuário bloqueado de enviar sugestões!', '🚫');
      closeModal('modal-block-suggestions');
      loadSuggestions();
      loadAdminUsers();
    } else {
      Api.showToast(res.error?.message || 'Falha ao bloquear usuário.', '❌');
    }
  } catch (err) {
    Api.showToast('Erro de comunicação ao bloquear usuário.', '❌');
  } finally {
    Api.hideLoading();
    if (btn) btn.disabled = false;
  }
}

async function unblockUserSuggestions(userId) {
  const confirmed = await Api.showConfirm({
    icon: '🔓',
    title: 'Desbloquear Usuário',
    message: 'Deseja realmente desbloquear este usuário para que ele volte a enviar sugestões?',
    confirmText: 'Desbloquear',
    confirmClass: 'btn-emerald'
  });
  if (!confirmed) return;

  Api.showLoading('Aguarde... Desbloqueando usuário...', 'Removendo bloqueio no Redis...');
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/unblock-suggestions`, {}, {
      'Authorization': `Bearer ${adminToken}`,
    });

    if (res.success) {
      Api.showToast('Usuário desbloqueado com sucesso!', '✨');
      loadSuggestions();
      loadAdminUsers();
    } else {
      Api.showToast(res.error?.message || 'Falha ao desbloquear usuário.', '❌');
    }
  } catch (err) {
    Api.showToast('Erro de comunicação ao desbloquear usuário.', '❌');
  } finally {
    Api.hideLoading();
  }
}

async function approvePageSuggestions() {
  const pendingIds = (currentDisplayedSuggestions || [])
    .filter(s => s && s.status === 'PENDING' && s.id)
    .map(s => s.id);

  if (pendingIds.length === 0) {
    Api.showToast('Não há sugestões pendentes exibidas na página atual.', 'ℹ️');
    return;
  }

  const confirmedPage = await Api.showConfirm({
    icon: '✅',
    title: 'Aprovar Sugestões da Página',
    message: `Deseja aceitar e aplicar todas as ${pendingIds.length} sugestões pendentes filtradas na página atual?`,
    confirmText: `Aprovar (${pendingIds.length})`,
    confirmClass: 'btn-emerald'
  });
  if (!confirmedPage) return;

  Api.showLoading('Aguarde... Aprovando página...', `Processando ${pendingIds.length} sugestão(ões) filtradas...`);
  try {
    const res = await Api.post('/api/admin/suggestions/approve-batch', { ids: pendingIds }, {
      'Authorization': `Bearer ${adminToken}`
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao aprovar sugestões da página.', '❌');
      return;
    }

    const approvedCount = res.data?.approvedCount ?? pendingIds.length;
    Api.showToast(`${approvedCount} sugestão(ões) da página aceitas e aplicadas!`, '✅');
    loadSuggestions();
  } catch (err) {
    console.error('Erro ao aprovar sugestões da página:', err);
    Api.showToast('Erro de comunicação com o servidor.', '❌');
  } finally {
    Api.hideLoading();
  }
}

async function approveAllSuggestions() {
  const confirmedAll = await Api.showConfirm({
    icon: '⚡',
    title: 'Aprovar Todas as Sugestões',
    message: 'Deseja aceitar e aplicar TODAS as sugestões pendentes agora?',
    notice: 'Todas as modificações pendentes na fila serão aplicadas imediatamente no banco de dados.',
    noticeTone: 'warning',
    confirmText: 'Aprovar Todas',
    confirmClass: 'btn-emerald'
  });
  if (!confirmedAll) return;

  Api.showLoading('Aguarde... Aprovando todas as sugestões...', 'Processando fila e aplicando modificações no banco de dados...');
  try {
    const res = await Api.post('/api/admin/suggestions/approve-all', {}, {
      'Authorization': `Bearer ${adminToken}`
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao aprovar sugestões.', '❌');
      return;
    }

    Api.showToast(res.data?.message || 'Todas as sugestões foram aceitas e aplicadas!', '✅');
    loadSuggestions();
  } catch (err) {
    console.error('Erro ao aprovar todas as sugestões:', err);
    Api.showToast('Erro de comunicação com o servidor.', '❌');
  } finally {
    Api.hideLoading();
  }
}

async function approveSuggestion(suggestionId, options = {}) {
  let confirmMsg = 'Deseja aceitar esta sugestão e aplicar as alterações ao personagem imediatamente?';
  if (options.overrideRarity) {
    const rMap = {
      COMMON: 'Comum (⚪)',
      UNCOMMON: 'Incomum (🟢)',
      RARE: 'Raro (🔵)',
      EPIC: 'Épico (🟣)',
      LEGENDARY: 'Lendário (⭐)',
    };
    confirmMsg = `Confirmar aprovação com a raridade alterada para ${rMap[options.overrideRarity] || options.overrideRarity}?`;
  } else if (options.overridePhotoAction === 'ADD') {
    confirmMsg = 'Confirmar aprovação ADICIONANDO como nova foto na galeria?';
  } else if (options.overridePhotoAction === 'REPLACE') {
    confirmMsg = 'Confirmar aprovação SUBSTITUINDO a foto atual pela nova foto enviada?';
  }
  const confirmedSingle = await Api.showConfirm({
    icon: '✅',
    title: 'Aprovar Sugestão',
    message: confirmMsg,
    confirmText: 'Aprovar',
    confirmClass: 'btn-emerald'
  });
  if (!confirmedSingle) return;

  Api.showLoading('Aguarde... Aprovando sugestão...', 'Aplicando alterações e atualizando catálogo...');
  try {
    const res = await Api.post(`/api/admin/suggestions/${suggestionId}/approve`, options, {
      'Authorization': `Bearer ${adminToken}`
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao aprovar.', '❌');
      return;
    }

    Api.showToast('Sugestão aceita e aplicada com sucesso!', '✅');
    loadSuggestions();
  } catch (err) {
    Api.showToast('Erro de comunicação ao aprovar.', '❌');
  } finally {
    Api.hideLoading();
  }
}

async function acceptAsGallerySuggestion(suggestionId) {
  const confirmed = await Api.showConfirm({
    icon: '🖼️',
    title: 'Adicionar como foto de personagem',
    message: 'Adicionar esta foto à galeria do personagem, sem virar foto oficial de casamento? Para o usuário, a sugestão aparecerá como negada ("Aceita como foto de personagem").',
    confirmText: 'Adicionar à galeria',
    confirmClass: 'btn-emerald'
  });
  if (!confirmed) return;

  Api.showLoading('Aguarde... Adicionando à galeria...', 'Aplicando alterações e atualizando catálogo...');
  try {
    const res = await Api.post(`/api/admin/suggestions/${suggestionId}/accept-as-gallery`, {}, {
      'Authorization': `Bearer ${adminToken}`
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao adicionar à galeria.', '❌');
      return;
    }

    Api.showToast('Foto adicionada à galeria do personagem!', '✅');
    loadSuggestions();
  } catch (err) {
    Api.showToast('Erro de comunicação ao adicionar à galeria.', '❌');
  } finally {
    Api.hideLoading();
  }
}

function formatAiAdvisorCard(adv, id, isHidden = false) {
  if (!adv) return '';
  const aiModelLabel = adv.model ? ` (${escapeHtml(adv.model)})` : '';
  const hasStructured = Boolean(adv.structured);
  const st = adv.structured || {};
  const isAgreed = Boolean(st.agreesWithUser);
  const usedFallbackBadge = adv.usedFallback
    ? '<span style="font-size: 10px; background: #e0e7ff; color: #3730a3; border: 1px solid #c7d2fe; padding: 1px 6px; border-radius: 4px; font-weight: 700;">Fallback</span>'
    : '';

  const verdictStyles = {
    PROCEDENTE: { bg: '#dcfce7', text: '#15803d', border: '#86efac', icon: '🎯', label: 'Procedente' },
    PARCIALMENTE_PROCEDENTE: { bg: '#dbeafe', text: '#1d4ed8', border: '#93c5fd', icon: '🎯', label: 'Parcialmente Procedente' },
    EXAGERO: { bg: '#fef3c7', text: '#b45309', border: '#fde68a', icon: '⚠️', label: 'Exagero' },
    FALSO_MENTIRA: { bg: '#fee2e2', text: '#b91c1c', border: '#fca5a5', icon: '❌', label: 'Falso / Mentira' },
  };

  const rarityBadges = {
    LEGENDARY: { bg: '#fef08a', text: '#854d0e', border: '#facc15', label: '🟡 LENDÁRIO' },
    EPIC: { bg: '#f5d0fe', text: '#86198f', border: '#e879f9', label: '🟣 ÉPICO' },
    RARE: { bg: '#e0f2fe', text: '#0369a1', border: '#7dd3fc', label: '🔵 RARO' },
    UNCOMMON: { bg: '#dcfce7', text: '#15803d', border: '#86efac', label: '🟢 INCOMUM' },
    COMMON: { bg: '#f3f4f6', text: '#374151', border: '#d1d5db', label: '⚪ COMUM' },
  };

  const vInfo = verdictStyles[st.verdict] || verdictStyles.PROCEDENTE;
  const rInfo = rarityBadges[st.recommendedRarity] || rarityBadges.COMMON;

  let structuredBodyHtml = '';
  if (hasStructured) {
    structuredBodyHtml = `
      <div style="background: #ffffff; border: 1px solid #f0abfc; border-radius: 6px; padding: 12px; margin-bottom: 8px;">
        <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; border-bottom: 1px solid #fae8ff; padding-bottom: 8px;">
          <span style="font-size: 11px; font-weight: 800; color: #701a75;">VEREDITO DA IA:</span>
          <span style="display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 12px; background: ${vInfo.bg}; color: ${vInfo.text}; border: 1px solid ${vInfo.border};">
            ${vInfo.icon} ${vInfo.label}
          </span>
          <span style="font-size: 11px; font-weight: 800; color: #701a75; margin-left: 6px;">RECOMENDAÇÃO:</span>
          <span style="display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 12px; background: ${rInfo.bg}; color: ${rInfo.text}; border: 1px solid ${rInfo.border};">
            ${rInfo.label}
          </span>
          ${isAgreed ? `
            <span style="display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 4px; font-weight: 800; font-size: 11px; background: #dcfce7; color: #166534; border: 1px solid #86efac;">
              ✨ Concorda com o usuário (Auto-Aprovado)
            </span>
          ` : ''}
        </div>
        <div style="display: grid; grid-template-columns: 1fr; gap: 6px; font-size: 12.5px; line-height: 1.45; color: #1e293b;">
          ${st.balizadorMudae ? `<div><strong>🏆 Balizador Mudae:</strong> ${escapeHtml(st.balizadorMudae)}</div>` : ''}
          ${st.popCultureStatus ? `<div><strong>🌟 Cultura Pop/Geek & Obra:</strong> ${escapeHtml(st.popCultureStatus)}</div>` : ''}
          ${st.factsChecked ? `<div><strong>🔍 Fatos Apurados:</strong> ${escapeHtml(st.factsChecked)}</div>` : ''}
          ${st.claimAnalysis ? `<div><strong>⚖️ Checagem da Alegação:</strong> ${escapeHtml(st.claimAnalysis)}</div>` : ''}
          ${st.justification ? `<div><strong>💡 Justificativa:</strong> ${escapeHtml(st.justification)}</div>` : ''}
        </div>
      </div>
    `;
  } else {
    structuredBodyHtml = `
      <div style="background: #ffffff; border: 1px solid #f0abfc; border-radius: 4px; padding: 10px; font-size: 13px; line-height: 1.5;">
        ${Api.sanitizeBasicHtml(adv.response || '')}
      </div>
    `;
  }

  return `
    <div style="background: #fdf4ff; border: 1.5px solid #d946ef; border-radius: 6px; padding: 10px;">
      <div style="display: flex; justify-content: space-between; align-items: center; cursor: pointer;" onclick="toggleAiAdvisor('${id}')">
        <div style="font-weight: 800; font-size: 13px; color: #86198f; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
          <i class="fas fa-robot"></i> 🤖 Parecer da IA${aiModelLabel}
          <span style="font-size: 11px; background: #fae8ff; color: #a21caf; border: 1px solid #e879f9; padding: 1px 6px; border-radius: 4px; font-weight: 700;">Mudae + Pop & AniList/IMDb/IGDB</span>
          ${usedFallbackBadge}
          ${isAgreed ? '<span style="font-size: 11px; background: #dcfce7; color: #15803d; border: 1px solid #86efac; padding: 1px 6px; border-radius: 4px; font-weight: 800;">✨ Auto-Aprovado</span>' : ''}
        </div>
        <div style="display: flex; gap: 6px;">
          <button class="btn-retro btn-sm" id="btn-ai-refresh-${id}" style="font-size: 11px; padding: 2px 6px;" onclick="event.stopPropagation(); fetchAiAdvisor('${id}', true)" title="Reconsultar IA">
            <i class="fas fa-sync-alt"></i>
          </button>
          <button class="btn-retro btn-sm" style="font-size: 11px; padding: 2px 8px;" onclick="event.stopPropagation(); toggleAiAdvisor('${id}')">
            <i class="fas fa-chevron-${isHidden ? 'down' : 'up'}" id="ai-arrow-${id}"></i> ${isHidden ? 'Ver Parecer & Prompt' : 'Ocultar'}
          </button>
        </div>
      </div>
      <div id="ai-advisor-content-${id}" class="${isHidden ? 'hidden' : ''}" style="margin-top: 10px; border-top: 1px dashed #e879f9; padding-top: 8px;">
        ${structuredBodyHtml}
        <details style="margin-top: 8px; font-size: 12px; background: #faf5ff; border: 1px solid #e9d5ff; border-radius: 4px; padding: 6px 8px;">
          <summary style="font-weight: 700; color: #7e22ce; cursor: pointer;">
            📜 Ver Prompt de IA Enviado ao Modelo
          </summary>
          <div style="margin-top: 6px; font-family: monospace; font-size: 11px; white-space: pre-wrap; background: #f3e8ff; padding: 8px; border-radius: 4px; color: #3b0764; max-height: 250px; overflow-y: auto;">
<strong>--- SYSTEM PROMPT ---</strong>
${escapeHtml(adv.systemPrompt || '')}

<strong>--- USER PROMPT ---</strong>
${escapeHtml(adv.userPrompt || '')}
${adv.searchedQueries?.length ? `\n<strong>--- CONSULTAS / FERRAMENTAS EXECUTADAS ---</strong>\n${escapeHtml(adv.searchedQueries.join('\n'))}` : ''}
          </div>
        </details>
      </div>
    </div>
  `;
}

function toggleAiAdvisor(id) {
  const content = document.getElementById(`ai-advisor-content-${id}`);
  const arrow = document.getElementById(`ai-arrow-${id}`);
  if (!content) return;
  const isHidden = content.classList.contains('hidden');
  if (isHidden) {
    content.classList.remove('hidden');
    if (arrow) {
      arrow.classList.remove('fa-chevron-down');
      arrow.classList.add('fa-chevron-up');
    }
  } else {
    content.classList.add('hidden');
    if (arrow) {
      arrow.classList.remove('fa-chevron-up');
      arrow.classList.add('fa-chevron-down');
    }
  }
}

async function fetchAiAdvisor(id, refresh = false) {
  const container = document.getElementById(`ai-advisor-container-${id}`);
  const btn = document.getElementById(`btn-ai-${id}`);
  const refreshBtn = document.getElementById(`btn-ai-refresh-${id}`);
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Consultando IA & Web...';
  }
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
  }

  try {
    const res = await Api.get(`/api/admin/suggestions/${id}/ai-advisor${refresh ? '?refresh=true' : ''}`, {
      'Authorization': `Bearer ${adminToken}`,
    });

    if (res.success && res.data && res.data.response) {
      const adv = res.data;
      if (container) {
        container.innerHTML = formatAiAdvisorCard(adv, id, false);
      }
      if (adv.autoApproved) {
        Api.showToast('🤖 Parecer obtido! A sugestão foi aprovada automaticamente pela IA!', '✨');
        loadSuggestions();
      } else {
        Api.showToast('Parecer da IA obtido com sucesso!', '🤖');
      }
    } else {
      Api.showToast(res.error?.message || 'Falha ao obter parecer da IA.', '❌');
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<i class="fas fa-robot"></i> 🤖 Consultar Parecer da IA';
      }
      if (refreshBtn) {
        refreshBtn.disabled = false;
        refreshBtn.innerHTML = '<i class="fas fa-sync-alt"></i>';
      }
    }
  } catch (err) {
    Api.showToast('Erro de comunicação ao consultar IA.', '❌');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-robot"></i> 🤖 Consultar Parecer da IA';
    }
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.innerHTML = '<i class="fas fa-sync-alt"></i>';
    }
  }
}

async function restoreSuggestion(suggestionId) {
  Api.showLoading('Aguarde... Restaurando sugestão...', 'Devolvendo sugestão para a fila de pendentes...');
  try {
    const res = await Api.post(`/api/admin/suggestions/${suggestionId}/restore`, {}, {
      'Authorization': `Bearer ${adminToken}`
    });
    if (res.success) {
      Api.showToast(res.data?.message || 'Sugestão restaurada para pendente.', '✅');
      loadSuggestions();
    } else {
      Api.showToast(res.error?.message || 'Erro ao restaurar sugestão.', '❌');
    }
  } catch (err) {
    Api.showToast('Erro ao restaurar sugestão: ' + (err?.message || 'falha de comunicação'), '❌');
  } finally {
    Api.hideLoading();
  }
}

async function undoApprovedSuggestion(suggestionId) {
  const confirmed = await Api.showConfirm({
    icon: '↩️',
    title: 'Desfazer aprovação?',
    message: 'O personagem volta ao estado anterior à aprovação e a sugestão retorna para pendente. Continuar?',
    confirmText: 'Desfazer',
    confirmClass: 'btn-danger'
  });
  if (!confirmed) return;

  Api.showLoading('Aguarde... Desfazendo aprovação...', 'Restaurando estado anterior do personagem...');
  try {
    const res = await Api.post(`/api/admin/suggestions/${suggestionId}/undo`, {}, {
      'Authorization': `Bearer ${adminToken}`
    });
    if (res.success) {
      Api.showToast(res.data?.message || 'Aprovação desfeita.', '✅');
      loadSuggestions();
    } else {
      Api.showToast(res.error?.message || 'Erro ao desfazer aprovação.', '❌');
    }
  } catch (err) {
    Api.showToast('Erro ao desfazer aprovação: ' + (err?.message || 'falha de comunicação'), '❌');
  } finally {
    Api.hideLoading();
  }
}

function openRestoreDeletedModal(suggestionId) {
  const input = document.getElementById('restore-deleted-id');
  if (input) input.value = suggestionId;
  const onlyRadio = document.getElementById('restore-deleted-only');
  if (onlyRadio) onlyRadio.checked = true;
  const modal = document.getElementById('modal-restore-deleted');
  if (modal) modal.classList.remove('hidden');
}

async function confirmRestoreDeleted() {
  const suggestionId = document.getElementById('restore-deleted-id')?.value;
  if (!suggestionId) return;
  const deductCompensation = document.getElementById('restore-deleted-deduct')?.checked === true;
  if (typeof closeModal === 'function') closeModal('modal-restore-deleted');

  Api.showLoading('Aguarde... Restaurando personagem...', 'Reativando personagem e verificando casamento/bonificação...');
  try {
    const res = await Api.post(`/api/admin/suggestions/${suggestionId}/restore-deleted`, { deductCompensation }, {
      'Authorization': `Bearer ${adminToken}`
    });
    if (res.success) {
      Api.showToast(res.data?.message || 'Personagem restaurado.', '✅');
      loadSuggestions();
    } else {
      Api.showToast(res.error?.message || 'Erro ao restaurar personagem.', '❌');
    }
  } catch (err) {
    Api.showToast('Erro ao restaurar personagem: ' + (err?.message || 'falha de comunicação'), '❌');
  } finally {
    Api.hideLoading();
  }
}

async function rejectSuggestion(suggestionId) {
  const reason = await Api.showPrompt({
    icon: '❌',
    title: 'Recusar Sugestão',
    message: 'Informe um motivo para a recusa (opcional):',
    inputLabel: 'Motivo da recusa',
    placeholder: 'Ex: Imagem duplicada, nome incorreto, baixa resolução...',
    defaultValue: '',
    confirmText: 'Recusar Sugestão',
    confirmClass: 'btn-danger'
  });
  if (reason === null) return; // cancelou o modal

  Api.showLoading('Aguarde... Recusando sugestão...', 'Atualizando status e registrando motivo da recusa...');
  try {
    const res = await Api.post(`/api/admin/suggestions/${suggestionId}/reject`, {
      rejectionReason: reason
    }, {
      'Authorization': `Bearer ${adminToken}`
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao recusar.', '❌');
      return;
    }

    Api.showToast('Sugestão recusada.', '❌');
    loadSuggestions();
  } catch (err) {
    Api.showToast('Erro de comunicação ao recusar.', '❌');
  } finally {
    Api.hideLoading();
  }
}

// ========================================================
// GESTÃO DE USUÁRIOS
// ========================================================
async function loadAdminUsers() {
  const tbody = document.getElementById('admin-users-tbody');
  const totalCountEl = document.getElementById('admin-users-total-count');
  const pageIndicatorEl = document.getElementById('admin-users-page-indicator');
  const btnPrev = document.getElementById('admin-users-btn-prev');
  const btnNext = document.getElementById('admin-users-btn-next');

  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 24px;"><i class="fas fa-spinner fa-spin"></i> Carregando lista de usuários...</td></tr>';

  try {
    const params = new URLSearchParams({
      page: usersState.page,
      limit: usersState.limit,
    });
    if (usersState.search) params.append('search', usersState.search);

    const res = await Api.get(`/api/admin/users?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 24px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar usuários.')}</td></tr>`;
      return;
    }

    const { users, pagination } = res.data;
    usersState.total = pagination.total;
    usersState.totalPages = pagination.totalPages;

    if (totalCountEl) totalCountEl.textContent = `${usersState.total.toLocaleString('pt-BR')} usuários`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${usersState.page} / ${usersState.totalPages}`;
    if (btnPrev) btnPrev.disabled = usersState.page <= 1;
    if (btnNext) btnNext.disabled = usersState.page >= usersState.totalPages;

    if (users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 24px;">Nenhum usuário encontrado com os filtros atuais.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    users.forEach((u) => {
      const tr = document.createElement('tr');
      const cleanNumber = (u.id || '').replace('@s.whatsapp.net', '').replace('@c.us', '');
      const domKey = (u.publicId || u.id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
      const platformBadge = u.platform === 'WHATSAPP'
        ? '<span style="color: #16a34a; font-weight: 700;"><i class="fab fa-whatsapp"></i> WhatsApp</span>'
        : `<span style="font-weight: 700;">${escapeHtml(u.platform)}</span>`;

      tr.innerHTML = `
        <td style="font-weight: 800;">
          ${escapeHtml(u.name)}
          ${u.isBlockedFromSuggestions ? `<span class="badge-rarity" style="position: static; border-color: #dc2626; color: #dc2626; font-size: 10px; padding: 1px 5px; margin-left: 6px; display: inline-block;" title="Usuário bloqueado de enviar sugestões">🚫 Bloqueado</span>` : ''}
        </td>
        <td>
          <div style="font-family: monospace; font-size: 13px; font-weight: 700;">${escapeHtml(cleanNumber)}</div>
          <small style="font-size: 11px;">${platformBadge}</small>
        </td>
        <td style="text-align: center; font-weight: 800;">
          <span class="badge-rarity" style="position: static; border-color: #2563eb; color: #2563eb; display: inline-block;">
            💍 ${Number(u.totalHarem || 0)}
          </span>
        </td>
        <td style="text-align: center; font-weight: 800;">
          <span class="badge-rarity" style="position: static; border-color: #f59e0b; color: #f59e0b; display: inline-block;">
            ⭐ ${Number(u.totalWishlist || 0)}
          </span>
        </td>
        <td style="text-align: center;" id="zinthos-cell-${domKey}"></td>
        <td style="text-align: center;">
          <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; min-width: 330px; max-width: 420px; margin: 0 auto;">
            <button class="btn-retro btn-sm" data-action="impersonate" title="Acessar painel web deste usuário">
              <i class="fas fa-external-link-alt"></i> Painel
            </button>
            <button class="btn-retro btn-sm btn-gold" data-action="marry" title="Casar personagem com este usuário">
              <i class="fas fa-ring"></i> Casar
            </button>
            <button class="btn-retro btn-sm btn-blue" data-action="reset-rolls" title="Reseta o usuário para o máximo de rolls que ele pode ter">
              <i class="fas fa-dice"></i> Rolls
            </button>
            <button class="btn-retro btn-sm btn-emerald" data-action="reset-claim-cooldowns" title="Reseta todos os cooldowns de casamento do usuário (liberando ele pra casar)">
              <i class="fas fa-clock"></i> Cds
            </button>
            <button class="btn-retro btn-sm" style="background: #8b5cf6; color: #fff; font-weight: 800; border-color: #7c3aed;" data-action="mythic-slots" title="Conceder slots de personagens míticos para este usuário (Atual: ${Number(u.mythicSlots || 0)} slots)">
              🔮 +Myt
            </button>
            <button class="btn-retro btn-sm" style="background: #f59e0b; color: #fff; font-weight: 800; border-color: #d97706;" data-action="grant-item" title="Conceder um item da loja (consumível, borda ou background) para este usuário">
              🎁 +Item
            </button>
            <button class="btn-retro btn-sm" style="background: #0284c7; color: #fff; font-weight: 800; border-color: #0369a1;" data-action="audit" title="Auditoria de atividades (casamentos, anúncios, ofertas e vendas)">
              <i class="fas fa-clipboard-list"></i> Auditoria
            </button>
            <button class="btn-retro btn-sm" style="background: #ec4899; color: #fff; font-weight: 800; border-color: #be185d;" data-action="send-message" title="Enviar mensagem manual como se o personagem tivesse enviado (teste)">
              💬 +Msg
            </button>
            ${u.isBlockedFromSuggestions ? `
              <button class="btn-retro btn-sm" style="background: #16a34a; color: #fff; font-weight: 700; grid-column: span 2;" data-action="unblock-suggestions" title="Usuário bloqueado de enviar sugestões. Clique para desbloquear.">
                <i class="fas fa-unlock"></i> Desbloq.
              </button>
            ` : `
              <button class="btn-retro btn-sm" style="background: #fee2e2; border-color: #ef4444; color: #dc2626; font-weight: 700; grid-column: span 2;" data-action="block-suggestions" title="Bloquear envio de sugestões">
                <i class="fas fa-ban"></i> Bloquear
              </button>
            `}
          </div>
        </td>
      `;

      // Dados de jogadores (nome, id) chegam aos handlers via closure, nunca por JS inline
      const userActions = {
        'impersonate': () => impersonateUser(u.id),
        'marry': () => openAdminMarryModal(u.id, u.name),
        'reset-rolls': () => adminResetRolls(u.id, u.name),
        'reset-claim-cooldowns': () => adminResetClaimCooldowns(u.id, u.name),
        'mythic-slots': () => openAdminMythicSlotsModal(u.id, u.name, Number(u.mythicSlots || 0)),
        'grant-item': () => openGrantItemModal(u.id, u.name),
        'audit': () => openUserAuditModal(u.id, u.name),
        'send-message': () => openAdminSendMessageModal(u.id, u.name),
        'unblock-suggestions': () => unblockUserSuggestions(u.id),
        'block-suggestions': () => openBlockSuggestionsModal(u.id, u.name),
      };
      tr.querySelectorAll('[data-action]').forEach((btn) => {
        const handler = userActions[btn.dataset.action];
        if (handler) btn.addEventListener('click', handler);
      });

      setZinthosCell(tr.querySelector('td[id^="zinthos-cell-"]'), u.id, domKey, u.kakera || 0);
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Erro ao listar usuários:', err);
    tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 24px; color: red;">Erro de comunicação ao carregar lista de usuários.</td></tr>';
  }
}

async function loadListingModerations() {
  const tbody = document.getElementById('admin-moderations-tbody');
  const totalCountEl = document.getElementById('admin-moderations-total-count');
  const pageIndicatorEl = document.getElementById('admin-moderations-page-indicator');
  const btnPrev = document.getElementById('admin-moderations-btn-prev');
  const btnNext = document.getElementById('admin-moderations-btn-next');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;"><i class="fas fa-spinner fa-spin"></i> Carregando moderações...</td></tr>';
  try {
    const params = new URLSearchParams({ page: moderationsState.page, limit: moderationsState.limit });
    const res = await Api.get(`/api/admin/listings/moderations?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar moderações.')}</td></tr>`;
      return;
    }
    const { moderations, pagination } = res.data;
    moderationsState.total = pagination.total;
    moderationsState.totalPages = pagination.totalPages;
    if (totalCountEl) totalCountEl.textContent = `${moderationsState.total.toLocaleString('pt-BR')} moderações`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${moderationsState.page} / ${moderationsState.totalPages}`;
    if (btnPrev) btnPrev.disabled = moderationsState.page <= 1;
    if (btnNext) btnNext.disabled = moderationsState.page >= moderationsState.totalPages;
    if (moderations.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;">Nenhuma moderação registrada ainda.</td></tr>';
      return;
    }
    tbody.innerHTML = '';
    moderations.forEach((m) => {
      const tr = document.createElement('tr');
      const date = new Date(m.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
      tr.innerHTML = `
        <td style="text-align: center; white-space: nowrap;">${m.allowedAt
          ? '<span class="badge-rarity" style="position: static; border-color: #059669; color: #059669; display: inline-block;">✓ Permitido</span>'
          : `<button class="btn-retro btn-sm" data-allow-moderation="${escapeHtml(m.id)}" title="Restaurar descrição original e permitir textos iguais/similares"><i class="fas fa-check"></i> Permitir</button>`}</td>
        <td style="white-space: nowrap;">${escapeHtml(date)}</td>
        <td style="font-weight: 800;">${escapeHtml(m.user?.name || m.userId)}<br><small>${escapeHtml(m.source || 'AI')}</small></td>
        <td>${escapeHtml(m.character?.name || m.characterId)}<br><small>${escapeHtml(m.character?.series || '')}</small></td>
        <td style="max-width: 260px; word-break: break-word;">${escapeHtml(m.interest)}</td>
        <td><span class="badge-rarity" style="position: static; border-color: #dc2626; color: #dc2626; display: inline-block;">${escapeHtml(m.category)}</span></td>
        <td style="max-width: 220px; word-break: break-word;">${escapeHtml(m.reason || '')}${m.model ? `<br><small>${escapeHtml(m.model)}</small>` : ''}</td>
        <td style="text-align: center;">${m.confidence != null ? `${Math.round(Number(m.confidence) * 100)}%` : '—'}</td>`;
      tbody.appendChild(tr);
    });
    tbody.querySelectorAll('[data-allow-moderation]').forEach((btn) => {
      btn.addEventListener('click', () => allowListingModeration(btn.dataset.allowModeration, btn));
    });
  } catch (err) {
    console.error('Erro ao listar moderações:', err);
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">Erro de comunicação ao carregar moderações.</td></tr>';
  }
}

async function allowListingModeration(id, btn) {
  const confirmed = await Api.showConfirm({
    icon: '✅',
    title: 'Permitir descrição',
    message: 'Restaurar a descrição original deste anúncio e permitir textos iguais/similares no futuro? Anúncios com esse texto deixarão de ser mascarados pela moderação automática.',
    confirmText: 'Permitir',
    confirmClass: 'btn-emerald',
  });
  if (!confirmed) return;
  if (btn) btn.disabled = true;
  try {
    const res = await Api.post(`/api/admin/listings/moderations/${encodeURIComponent(id)}/allow`, {}, {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!res.success) {
      Api.showToast(res.error?.message || 'Erro ao permitir o anúncio.', '❌');
      if (btn) btn.disabled = false;
      return;
    }
    Api.showToast(
      res.data?.restored ? 'Descrição original restaurada e texto permitido.' : 'Texto permitido (descrição já não estava mascarada ou não pôde ser restaurada).',
      '✅',
    );
    loadListingModerations();
  } catch (err) {
    console.error('Erro ao permitir moderação:', err);
    Api.showToast('Erro de comunicação ao permitir o anúncio.', '❌');
    if (btn) btn.disabled = false;
  }
}

async function loadAdminHarems() {
  const tbody = document.getElementById('admin-harems-tbody');
  const totalCountEl = document.getElementById('admin-harems-total-count');
  const pageIndicatorEl = document.getElementById('admin-harems-page-indicator');
  const btnPrev = document.getElementById('admin-harems-btn-prev');
  const btnNext = document.getElementById('admin-harems-btn-next');

  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;"><i class="fas fa-spinner fa-spin"></i> Carregando haréns...</td></tr>';

  try {
    const params = new URLSearchParams({
      page: haremsState.page,
      limit: haremsState.limit,
      sort: haremsState.sort,
    });
    if (haremsState.search) params.append('search', haremsState.search);
    if (haremsState.minHarem) params.append('minHarem', haremsState.minHarem);

    const res = await Api.get(`/api/admin/harems?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar haréns.')}</td></tr>`;
      return;
    }

    const { harems, pagination, threshold } = res.data;
    haremsState.total = pagination.total;
    haremsState.totalPages = pagination.totalPages;

    if (totalCountEl) totalCountEl.textContent = `${haremsState.total.toLocaleString('pt-BR')} haréns`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${pagination.page} / ${pagination.totalPages}`;
    if (btnPrev) btnPrev.disabled = pagination.page <= 1;
    if (btnNext) btnNext.disabled = pagination.page >= pagination.totalPages;

    if (harems.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;">Nenhum harém encontrado com os filtros atuais.</td></tr>';
      return;
    }

    const fmt = (n) => Number(n || 0).toLocaleString('pt-BR');
    tbody.innerHTML = '';
    harems.forEach((h) => {
      const tr = document.createElement('tr');
      const overload = h.overload || { excess: 0, increasePercent: 0, fee: 0 };
      const overloadCell = overload.excess > 0
        ? `<span style="color: #dc2626; font-weight: 800;" title="${overload.excess} personagens acima do limite de ${fmt(threshold)}">+${overload.increasePercent.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}% (${fmt(overload.fee)})</span>`
        : '<span style="color: #9ca3af;">—</span>';
      const nameCell = h.publicId
        ? `<a href="/user/${encodeURIComponent(h.publicId)}" target="_blank" rel="noopener" style="font-weight: 800;" title="Abrir harém público">${escapeHtml(h.name)}${h.haremPrivate ? ' 🔒' : ''}</a>`
        : `<span style="font-weight: 800;">${escapeHtml(h.name)}</span>${h.haremPrivate ? ' 🔒' : ''}`;
      const pctCell = h.feePercentOfGain !== null && h.feePercentOfGain !== undefined
        ? `${h.feePercentOfGain.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
        : '—';

      tr.innerHTML = `
        <td>${nameCell}</td>
        <td style="text-align: center; font-weight: 800;">${fmt(h.haremCount)}</td>
        <td style="text-align: center;">🪙 ${fmt(h.baseCost)}</td>
        <td style="text-align: center;">${overloadCell}</td>
        <td style="text-align: center; font-weight: 800;">🪙 ${fmt(h.totalCost)}</td>
        <td style="text-align: center; ${h.feePaidToday > 0 ? 'font-weight: 800;' : ''}">${h.feePaidToday > 0 ? `🪙 ${fmt(h.feePaidToday)}` : '<span style="color: #9ca3af;">—</span>'}</td>
        <td style="text-align: center;">🪙 ${fmt(h.avgDailyGain7d)}</td>
        <td style="text-align: center; font-weight: 800;">${pctCell}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Erro ao listar haréns:', err);
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">Erro de comunicação ao carregar lista de haréns.</td></tr>';
  }
}

async function loadAdminHaremsSummary() {
  const el = document.getElementById('admin-harems-summary');
  if (!el) return;
  try {
    const res = await Api.get('/api/admin/harems/summary', {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!res.success) {
      el.textContent = 'Resumo indisponível.';
      return;
    }
    const s = res.data;
    const fmt = (n) => Number(n || 0).toLocaleString('pt-BR');
    const bands = (s.bands || []).map((b) => `${b.label}: ${fmt(b.count)}`).join(' · ');
    el.innerHTML = `<span title="Haréns acima do limite pagam a Taxa de Sobrelotação">📊 ${fmt(s.totalHarems)} haréns</span>`
      + ` · <span style="color: #dc2626;">${fmt(s.aboveThreshold)} acima do limite (${fmt(s.threshold)})</span>`
      + ` · <span title="Soma da taxa total estimada de todos os haréns (taxas de jogador ativo)">taxa estimada/dia: 🪙 ${fmt(s.estimatedDailyCost)}</span>`
      + ` · <span title="Zinthos cobrados de hospedagem hoje (inclui confisco)">coletado hoje: 🪙 ${fmt(s.feePaidToday)}</span> (${fmt(s.feePayersToday)} jogadores)`
      + (bands ? `<br><small style="font-weight: 400; color: #6b7280;">Distribuição por tamanho: ${bands}</small>` : '');
  } catch (err) {
    console.error('Erro ao carregar resumo de haréns:', err);
    el.textContent = 'Resumo indisponível.';
  }
}

function setZinthosCell(cell, userId, domKey, amount) {
  if (!cell) return;
  const numAmount = Number(amount || 0);
  const formatted = numAmount.toLocaleString('pt-BR');
  cell.innerHTML = `
    <div style="display: inline-flex; align-items: center; justify-content: center; gap: 6px;">
      <span class="badge-rarity" data-action="edit-zinthos" style="position: static; border-color: #f59e0b; color: #b45309; background: #fef3c7; font-weight: 800; display: inline-block; cursor: pointer;" title="Clique para editar Zinthos">
        🪙 ${escapeHtml(formatted)}
      </span>
      <button class="btn-retro btn-sm" data-action="edit-zinthos" title="Editar Zinthos" style="padding: 2px 6px; font-size: 11px;">
        <i class="fas fa-edit"></i>
      </button>
    </div>
  `;
  cell.querySelectorAll('[data-action="edit-zinthos"]').forEach((el) => {
    el.addEventListener('click', () => editUserZinthos(userId, domKey, numAmount));
  });
}

function editUserZinthos(userId, domKey, currentAmount) {
  const cell = document.getElementById(`zinthos-cell-${domKey}`);
  if (!cell) return;

  const safeDomKey = escapeHtml(String(domKey));
  const numAmount = Number(currentAmount || 0);

  cell.innerHTML = `
    <div style="display: inline-flex; align-items: center; justify-content: center; gap: 4px;">
      <input type="number" id="zinthos-input-${safeDomKey}" class="retro-input" value="${numAmount}" min="0" step="1" style="width: 105px; padding: 2px 6px; font-size: 12px; height: 28px; text-align: right;">
      <button class="btn-retro btn-sm btn-gold" id="btn-save-zinthos-${safeDomKey}" data-action="save-zinthos" title="Salvar Zinthos" style="padding: 2px 7px; font-size: 11px; height: 28px;">
        <i class="fas fa-check"></i>
      </button>
      <button class="btn-retro btn-sm" data-action="cancel-zinthos" title="Cancelar" style="padding: 2px 7px; font-size: 11px; height: 28px;">
        <i class="fas fa-times"></i>
      </button>
    </div>
  `;

  cell.querySelector('[data-action="save-zinthos"]')
    .addEventListener('click', () => saveUserZinthos(userId, domKey));
  cell.querySelector('[data-action="cancel-zinthos"]')
    .addEventListener('click', () => cancelEditUserZinthos(userId, domKey, numAmount));

  const input = document.getElementById(`zinthos-input-${domKey}`);
  if (input) {
    input.addEventListener('keydown', (event) => handleZinthosKey(event, userId, domKey, numAmount));
    input.focus();
    input.select();
  }
}

function handleZinthosKey(event, userId, domKey, currentAmount) {
  if (event.key === 'Enter') {
    event.preventDefault();
    saveUserZinthos(userId, domKey);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    cancelEditUserZinthos(userId, domKey, currentAmount);
  }
}

function cancelEditUserZinthos(userId, domKey, currentAmount) {
  setZinthosCell(document.getElementById(`zinthos-cell-${domKey}`), userId, domKey, currentAmount);
}

async function saveUserZinthos(userId, domKey) {
  const input = document.getElementById(`zinthos-input-${domKey}`);
  const saveBtn = document.getElementById(`btn-save-zinthos-${domKey}`);
  if (!input) return;

  const rawVal = input.value.trim();
  const newAmount = parseInt(rawVal, 10);

  if (isNaN(newAmount) || newAmount < 0) {
    Api.showToast('Informe um valor de Zinthos válido (número inteiro ≥ 0).', '⚠️');
    input.focus();
    return;
  }

  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
  }
  input.disabled = true;

  try {
    const res = await Api.patch(`/api/admin/users/${encodeURIComponent(userId)}/zinthos`, {
      zinthos: newAmount,
    }, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao atualizar Zinthos.', '❌');
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = '<i class="fas fa-check"></i>';
      }
      input.disabled = false;
      return;
    }

    const updatedZinthos = res.data?.zinthos ?? newAmount;
    setZinthosCell(document.getElementById(`zinthos-cell-${domKey}`), userId, domKey, updatedZinthos);
    Api.showToast(`Saldo de Zinthos atualizado: ${Number(updatedZinthos).toLocaleString('pt-BR')} 🪙`, '✅');
  } catch (err) {
    console.error('Erro ao salvar Zinthos:', err);
    Api.showToast('Erro de comunicação ao atualizar Zinthos.', '❌');
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = '<i class="fas fa-check"></i>';
    }
    input.disabled = false;
  }
}

async function impersonateUser(userId) {
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/session`, {}, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao gerar link de acesso.', '❌');
      return;
    }

    Api.showToast('Link de acesso gerado com sucesso! Abrindo painel...', '🚀');
    window.open(res.data.url, '_blank');
  } catch (err) {
    Api.showToast('Erro ao acessar painel do usuário.', '❌');
  }
}

async function adminResetRolls(userId, userName) {
  const displayName = userName || userId;
  const confirmed = await Api.showConfirm({
    icon: '🎲',
    title: 'Resetar Rolls',
    message: `Deseja realmente resetar os rolls de "${displayName}" para o máximo?`,
    confirmText: 'Resetar Rolls',
    confirmClass: 'btn-primary'
  });
  if (!confirmed) return;

  Api.showLoading('Aguarde... Resetando rolls...', `Restaurando rolls para o máximo de ${displayName}...`);
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/reset-rolls`, {}, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (res.success) {
      Api.showToast(res.data?.message || 'Rolls resetados com sucesso para o máximo!', '🎲');
    } else {
      Api.showToast(res.error?.message || 'Falha ao resetar rolls.', '❌');
    }
  } catch (err) {
    console.error('Erro ao resetar rolls:', err);
    Api.showToast('Erro de comunicação ao resetar rolls.', '❌');
  } finally {
    Api.hideLoading();
  }
}

async function adminResetClaimCooldowns(userId, userName) {
  const displayName = userName || userId;
  const confirmed = await Api.showConfirm({
    icon: '⏱️',
    title: 'Resetar Cooldowns de Casamento',
    message: `Deseja realmente resetar todos os cooldowns de casamento de "${displayName}"?`,
    notice: 'O usuário será liberado para realizar casamentos imediatamente.',
    noticeTone: 'info',
    confirmText: 'Resetar Cooldowns',
    confirmClass: 'btn-primary'
  });
  if (!confirmed) return;

  Api.showLoading('Aguarde... Resetando cooldowns...', `Limpando cooldowns de casamento de ${displayName}...`);
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/reset-claim-cooldowns`, {}, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (res.success) {
      Api.showToast(res.data?.message || 'Cooldowns de casamento resetados com sucesso!', '💍');
    } else {
      Api.showToast(res.error?.message || 'Falha ao resetar cooldowns.', '❌');
    }
  } catch (err) {
    console.error('Erro ao resetar cooldowns:', err);
    Api.showToast('Erro de comunicação ao resetar cooldowns.', '❌');
  } finally {
    Api.hideLoading();
  }
}

window.adminResetRolls = adminResetRolls;
window.adminResetClaimCooldowns = adminResetClaimCooldowns;

function openAdminMarryModal(userId, userName) {
  selectedMarryTargetUser = { id: userId, name: userName };
  const cleanNumber = (userId || '').replace('@s.whatsapp.net', '');
  document.getElementById('marry-user-display-name').textContent = `${userName} (${cleanNumber})`;
  document.getElementById('admin-marry-char-input').value = '';
  openModal('modal-admin-marry');
}

async function handleAdminMarrySubmit(e) {
  e.preventDefault();
  if (!selectedMarryTargetUser) return;

  const charInput = document.getElementById('admin-marry-char-input').value.trim();
  if (!charInput) {
    Api.showToast('Por favor, informe o ID ou nome da personagem.', '⚠️');
    return;
  }

  const btnConfirm = document.getElementById('btn-confirm-admin-marry');
  btnConfirm.disabled = true;
  btnConfirm.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Casando...';
  Api.showLoading('Aguarde... Realizando casamento...', 'Criando vínculo matrimonial e processando dados...');

  try {
    const res = await Api.post(
      `/api/admin/users/${encodeURIComponent(selectedMarryTargetUser.id)}/marry`,
      { characterId: charInput },
      { Authorization: `Bearer ${adminToken}` }
    );

    if (!res.success) {
      Api.showToast(res.error?.message || 'Não foi possível casar este personagem.', '❌');
      return;
    }

    const isKey = res.action === 'KEY_GRANTED';
    const charName = res.data?.character?.name || charInput;
    const msg = res.data?.message || (isKey ? `Chave concedida para ${charName}!` : `Casamento de ${charName} com ${selectedMarryTargetUser.name} realizado com sucesso!`);
    Api.showToast(msg, isKey ? '🔑' : '💍');
    closeModal('modal-admin-marry');
    loadAdminUsers();
  } catch (err) {
    Api.showToast('Erro de comunicação ao realizar casamento.', '❌');
  } finally {
    Api.hideLoading();
    btnConfirm.disabled = false;
    btnConfirm.innerHTML = '<i class="fas fa-ring"></i> Confirmar Casamento';
  }
}

// Modal de Concessão de Slots Míticos
function openAdminMythicSlotsModal(userId, userName, currentSlots) {
  const modal = document.getElementById('modal-admin-mythic-slots');
  const nameEl = document.getElementById('mythic-slots-user-name');
  const idEl = document.getElementById('mythic-slots-user-id');
  const countEl = document.getElementById('mythic-slots-current-count');
  const amountInput = document.getElementById('mythic-slots-amount-input');
  const reasonInput = document.getElementById('mythic-slots-reason-input');

  if (nameEl) nameEl.textContent = userName;
  if (idEl) idEl.value = userId;
  if (countEl) countEl.textContent = `${currentSlots} slot(s)`;
  if (amountInput) amountInput.value = '1';
  if (reasonInput) reasonInput.value = '';

  openModal('modal-admin-mythic-slots');
}

async function confirmAdminMythicSlots(event) {
  if (event) event.preventDefault();
  const idEl = document.getElementById('mythic-slots-user-id');
  const amountInput = document.getElementById('mythic-slots-amount-input');
  const reasonInput = document.getElementById('mythic-slots-reason-input');

  const userId = idEl?.value;
  const amount = parseInt(amountInput?.value, 10);
  const reason = reasonInput?.value?.trim() || 'Concessão Administrativa';

  if (!userId || isNaN(amount) || amount < 1) {
    Api.showToast('Informe uma quantidade válida de slots (mínimo 1).', '❌');
    return;
  }

  Api.showLoading('Concedendo slots...', 'Registrando slots míticos no banco de dados...');
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/mythic-slots`, {
      amount,
      reason,
    }, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao conceder slots.', '❌');
      return;
    }

    Api.showToast(`+${amount} slot(s) mítico(s) concedido(s) com sucesso!`, '🔮');
    closeModal('modal-admin-mythic-slots');
    loadAdminUsers();
  } catch (err) {
    Api.showToast('Erro de comunicação ao conceder slots.', '❌');
  } finally {
    Api.hideLoading();
  }
}

// ========================================================
// CONCESSÃO DE ITENS (botão +Item na aba Usuários)
// ========================================================
const GRANT_ITEM_CATEGORIES = [
  { key: 'CONSUMABLE', label: '🧪 Consumíveis' },
  { key: 'BORDER', label: '✨ Bordas' },
  { key: 'BACKGROUND', label: '🖼️ Backgrounds' },
];

const grantItemState = { userId: null, items: [], activeCategory: 'CONSUMABLE', selectedItemId: null };

async function openGrantItemModal(userId, userName) {
  grantItemState.userId = userId;
  grantItemState.items = [];
  grantItemState.activeCategory = 'CONSUMABLE';
  grantItemState.selectedItemId = null;
  const nameEl = document.getElementById('grant-item-user-name');
  const listEl = document.getElementById('grant-item-list');
  const searchEl = document.getElementById('grant-item-search');
  const qtyEl = document.getElementById('grant-item-qty');
  const expEl = document.getElementById('grant-item-expires');
  if (nameEl) nameEl.textContent = userName;
  if (searchEl) searchEl.value = '';
  if (qtyEl) qtyEl.value = '1';
  if (expEl) expEl.value = '';
  if (listEl) listEl.innerHTML = '<div style="padding: 16px; text-align: center; color: #64748b;"><i class="fas fa-spinner fa-spin"></i> Carregando itens...</div>';
  renderGrantItemTabs();
  openModal('modal-admin-grant-item');
  try {
    const res = await Api.get(`/api/admin/shop/items?userId=${encodeURIComponent(userId)}`, {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!res.success) {
      if (listEl) listEl.innerHTML = `<div style="padding: 16px; text-align: center; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar itens.')}</div>`;
      return;
    }
    grantItemState.items = res.data.items || [];
    renderGrantItemTabs();
    renderGrantItemList();
  } catch (err) {
    console.error('Erro ao carregar itens para concessão:', err);
    if (listEl) listEl.innerHTML = '<div style="padding: 16px; text-align: center; color: red;">Erro de comunicação ao carregar itens.</div>';
  }
}

function renderGrantItemTabs() {
  const tabsEl = document.getElementById('grant-item-tabs');
  if (!tabsEl) return;
  tabsEl.innerHTML = '';
  GRANT_ITEM_CATEGORIES.forEach((cat) => {
    const count = grantItemState.items.filter((i) => i.category === cat.key).length;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-retro btn-sm' + (grantItemState.activeCategory === cat.key ? ' btn-gold' : '');
    btn.textContent = `${cat.label} (${count})`;
    btn.addEventListener('click', () => {
      grantItemState.activeCategory = cat.key;
      renderGrantItemTabs();
      renderGrantItemList();
    });
    tabsEl.appendChild(btn);
  });
}

function renderGrantItemList() {
  const listEl = document.getElementById('grant-item-list');
  if (!listEl) return;
  const search = (document.getElementById('grant-item-search')?.value || '').trim().toLowerCase();
  const filtered = grantItemState.items.filter((item) => {
    if (item.category !== grantItemState.activeCategory) return false;
    if (search && !`${item.name} ${item.id}`.toLowerCase().includes(search)) return false;
    return true;
  });
  if (filtered.length === 0) {
    listEl.innerHTML = '<div style="padding: 16px; text-align: center; color: #64748b;">Nenhum item neste tipo.</div>';
    return;
  }
  listEl.innerHTML = '';
  filtered.forEach((item) => {
    const cfg = item.config || {};
    const meta = [];
    if (Number.isInteger(cfg.expiresInDays) && cfg.expiresInDays > 0) meta.push(`expira em ${cfg.expiresInDays}d`);
    if (item.maxOwned) meta.push(`máx. ${item.maxOwned}`);
    if (!item.isActive) meta.push('inativo');
    if (cfg.hidden) meta.push('oculto');
    const row = document.createElement('button');
    row.type = 'button';
    row.dataset.itemId = item.id;
    row.style.cssText = `display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; padding: 8px 10px; border: 2px solid ${grantItemState.selectedItemId === item.id ? '#f59e0b' : '#e2e8f0'}; border-radius: 6px; background: ${grantItemState.selectedItemId === item.id ? '#fffbeb' : '#fff'}; cursor: pointer; margin-bottom: 6px;`;
    row.innerHTML = `
      ${item.imageUrl
        ? `<img src="${escapeHtml(item.imageUrl)}" alt="" style="width: 40px; height: 40px; object-fit: contain; flex-shrink: 0;">`
        : `<div style="width: 40px; height: 40px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; font-size: 20px;">🎁</div>`}
      <div style="flex: 1; min-width: 0;">
        <div style="font-weight: 800; font-size: 13px;">${escapeHtml(item.name)}</div>
        <div style="font-size: 11px; color: #64748b;">${escapeHtml(item.id)}${meta.length ? ' · ' + escapeHtml(meta.join(' · ')) : ''}</div>
      </div>
      <span style="font-size: 11px; font-weight: 700; color: #475569; flex-shrink: 0;">possui: ${Number(item.ownedQuantity || 0)}</span>
    `;
    row.addEventListener('click', () => selectGrantItem(item));
    listEl.appendChild(row);
  });
}

function selectGrantItem(item) {
  grantItemState.selectedItemId = item.id;
  const expEl = document.getElementById('grant-item-expires');
  if (expEl) {
    const defaultDays = item.config && Number.isInteger(item.config.expiresInDays) && item.config.expiresInDays > 0
      ? item.config.expiresInDays
      : '';
    expEl.value = defaultDays;
  }
  renderGrantItemList();
}

async function confirmGrantItem() {
  const userId = grantItemState.userId;
  const itemId = grantItemState.selectedItemId;
  const amount = parseInt(document.getElementById('grant-item-qty')?.value, 10);
  const expiresRaw = document.getElementById('grant-item-expires')?.value;
  if (!userId || !itemId) {
    Api.showToast('Selecione um item para conceder.', '❌');
    return;
  }
  if (isNaN(amount) || amount < 1 || amount > 100) {
    Api.showToast('Informe uma quantidade válida de 1 a 100.', '❌');
    return;
  }
  // Vazio = sem expiração (0); o campo já vem pré-preenchido com o padrão do item.
  const expiresInDays = expiresRaw === '' || expiresRaw === null ? 0 : parseInt(expiresRaw, 10);
  if (isNaN(expiresInDays) || expiresInDays < 0 || expiresInDays > 3650) {
    Api.showToast('Expiração deve ser um número de 0 a 3650 dias (0 = sem expiração).', '❌');
    return;
  }
  Api.showLoading('Concedendo item...', 'Registrando a concessão no inventário do usuário...');
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/shop/grant`, {
      itemId,
      amount,
      expiresInDays,
    }, {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!res.success) {
      Api.showToast(res.error?.message || 'Falha ao conceder item.', '❌');
      return;
    }
    const itemName = grantItemState.items.find((i) => i.id === itemId)?.name || itemId;
    const granted = res.data?.granted ?? amount;
    Api.showToast(`${granted}x ${itemName} concedido(s)${granted !== amount ? ` (limite atingiu: ${amount - granted} não concedido(s))` : ''}!`, '🎁');
    closeModal('modal-admin-grant-item');
  } catch (err) {
    Api.showToast('Erro de comunicação ao conceder item.', '❌');
  } finally {
    Api.hideLoading();
  }
}

// ========================================================
// GESTÃO DE NEGOCIAÇÕES (CLASSIFICADOS)
// ========================================================
async function loadAdminTrades() {
  const tbody = document.getElementById('admin-trades-tbody');
  const totalCountEl = document.getElementById('admin-trades-total-count');
  const pageIndicatorEl = document.getElementById('admin-trades-page-indicator');
  const btnPrev = document.getElementById('admin-trades-btn-prev');
  const btnNext = document.getElementById('admin-trades-btn-next');

  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;"><i class="fas fa-spinner fa-spin"></i> Carregando lista de negociações...</td></tr>';

  try {
    const params = new URLSearchParams({
      page: tradesState.page,
      limit: tradesState.limit,
      type: tradesState.type || 'all',
    });
    if (tradesState.search) params.append('search', tradesState.search);

    const res = await Api.get(`/api/admin/market/trades?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar negociações.')}</td></tr>`;
      return;
    }

    const { trades, pagination } = res.data;
    tradesState.total = pagination.total;
    tradesState.totalPages = pagination.totalPages;

    if (totalCountEl) totalCountEl.textContent = `${tradesState.total.toLocaleString('pt-BR')} negociações`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${tradesState.page} / ${tradesState.totalPages}`;
    if (btnPrev) btnPrev.disabled = tradesState.page <= 1;
    if (btnNext) btnNext.disabled = tradesState.page >= tradesState.totalPages;

    if (trades.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;">Nenhuma negociação encontrada com os filtros atuais.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    trades.forEach((trade) => {
      const tr = document.createElement('tr');
      const dateStr = new Date(trade.updatedAt || trade.createdAt).toLocaleString('pt-BR');
      const isShop = trade.type === 'SHOP';

      const typeBadgeHtml = isShop
        ? '<span class="badge-rarity" style="position: static; border-color: #7c3aed; color: #7c3aed; background: rgba(124,58,237,0.1); font-weight: 800; display: inline-block;">🛒 Lojinha</span>'
        : '<span class="badge-rarity" style="position: static; border-color: #0284c7; color: #0284c7; background: rgba(2,132,199,0.1); font-weight: 800; display: inline-block;">🏷️ Classificados</span>';

      // Seller / Buyer info
      const cleanSellerNumber = (trade.seller?.id || '').replace('@s.whatsapp.net', '').replace('@c.us', '');
      const sellerPlatformBadge = isShop
        ? '<span style="color: #7c3aed; font-size: 11px; font-weight: 700;"><i class="fas fa-store"></i> Sistema</span>'
        : trade.seller?.platform === 'WHATSAPP'
          ? '<span style="color: #16a34a; font-size: 11px;"><i class="fab fa-whatsapp"></i> WhatsApp</span>'
          : `<small style="font-size: 11px;">${escapeHtml(trade.seller?.platform || '')}</small>`;

      const cleanBuyerNumber = (trade.buyer?.id || '').replace('@s.whatsapp.net', '').replace('@c.us', '');
      const buyerPlatformBadge = trade.buyer?.platform === 'WHATSAPP'
        ? '<span style="color: #16a34a; font-size: 11px;"><i class="fab fa-whatsapp"></i> WhatsApp</span>'
        : `<small style="font-size: 11px;">${escapeHtml(trade.buyer?.platform || '')}</small>`;

      // Subject column (Character OR Shop item)
      let subjectHtml = '';
      if (isShop && trade.shopPurchase) {
        const sp = trade.shopPurchase;
        const catIcon = sp.category === 'CONSUMABLE' ? '🧪' : sp.category === 'BACKGROUND' ? '🖼️' : '✨';
        const thumbHtml = sp.imageUrl
          ? `<img src="${escapeHtml(sp.imageUrl)}" style="width: 40px; height: 40px; object-fit: contain; border-radius: 6px; border: 1.5px solid #7c3aed; background: rgba(124,58,237,0.08); padding: 2px;">`
          : `<div style="width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; border-radius: 6px; border: 1.5px solid #7c3aed; background: rgba(124,58,237,0.08); font-size: 18px;">${catIcon}</div>`;
        subjectHtml = `
          <div style="display: flex; align-items: center; gap: 10px;">
            ${thumbHtml}
            <div>
              <div style="font-weight: 800; font-size: 14px; color: #7c3aed;">${Number(sp.quantity || 1)}x ${escapeHtml(sp.itemName)}</div>
              <div style="font-size: 11px; color: var(--text-muted); font-family: monospace;">${escapeHtml(sp.itemId)}</div>
            </div>
          </div>
        `;
      } else {
        const char = trade.character || {};
        const rarity = RARITY_CONFIG[char.baseRarity] || RARITY_CONFIG.COMMON;
        const charImg = char.imageUrl || '/media/characters/default.jpg';
        subjectHtml = `
          <div style="display: flex; align-items: center; gap: 10px;">
            <img src="${escapeHtml(charImg)}" style="width: 44px; height: 56px; object-fit: cover; border-radius: 4px; border: 1.5px solid ${rarity.color};" onerror="this.src='/media/characters/default.jpg'">
            <div>
              <div style="font-weight: 800; font-size: 14px; color: ${rarity.color};">${escapeHtml(char.name || char.id)}</div>
              <div style="font-size: 11px; color: var(--text-muted);">${escapeHtml(char.series || '')}</div>
              ${trade.listingInterest ? `<div style="font-size: 11px; color: var(--accent-gold); font-style: italic;">Pediu: "${escapeHtml(trade.listingInterest)}"</div>` : ''}
            </div>
          </div>
        `;
      }

      // Offered items formatting
      const offered = trade.offeredItems || {};
      let itemsHtml = '';
      if (offered.isFree) {
        itemsHtml = '<div style="color: #10b981; font-weight: 700;">🎁 Doação (Grátis)</div>';
      } else {
        const parts = [];
        if (offered.zinthos && Number(offered.zinthos) > 0) {
          parts.push(`<div style="font-weight: 800; color: #b45309;">🪙 ${Number(offered.zinthos).toLocaleString('pt-BR')} Zinthos</div>`);
        }
        if (Array.isArray(offered.offeredWaifus) && offered.offeredWaifus.length > 0) {
          parts.push(`<div style="margin-top: 2px;"><strong>Waifus:</strong> ${offered.offeredWaifus.map(w => {
            const wRarity = RARITY_CONFIG[w.baseRarity] || RARITY_CONFIG.COMMON;
            return `<span class="badge-tag" style="background:${wRarity.color};color:#fff;padding:2px 6px;margin:2px;font-size:11px;display:inline-block;">${escapeHtml(w.name || w.id)}</span>`;
          }).join(' ')}</div>`);
        }
        if (Array.isArray(offered.fishes) && offered.fishes.length > 0) {
          const fishSummary = {};
          offered.fishes.forEach(f => {
            const k = f.name || 'Peixe';
            fishSummary[k] = (fishSummary[k] || 0) + 1;
          });
          parts.push(`<div style="margin-top: 2px;"><strong>Peixes:</strong> ${Object.entries(fishSummary).map(([n, c]) => `${c}x ${escapeHtml(n)}`).join(', ')}</div>`);
        }
        if (Array.isArray(offered.fishingBuffs) && offered.fishingBuffs.length > 0) {
          parts.push(`<div style="margin-top: 2px;"><strong>Buffs:</strong> ${offered.fishingBuffs.map(b => escapeHtml(b.originalName || b.type || 'Buff')).join(', ')}</div>`);
        }
        if (Array.isArray(offered.farmItems) && offered.farmItems.length > 0) {
          parts.push(`<div style="margin-top: 2px;"><strong>Fazenda:</strong> ${offered.farmItems.map(it => `${Number(it.amount) || 0}x ${escapeHtml(it.name || it.itemId)}`).join(', ')}</div>`);
        }
        itemsHtml = parts.join('') || '<span style="color: var(--text-muted);">Sem itens</span>';
      }

      // Status badge
      let statusHtml = '';
      if (trade.status === 'ACCEPTED') {
        statusHtml = '<span class="badge-rarity" style="position: static; border-color: #16a34a; color: #16a34a; font-weight: 800; display: inline-block;">Concluída</span>';
      } else if (trade.isReverted) {
        statusHtml = `<span class="badge-rarity" style="position: static; border-color: #dc2626; color: #dc2626; font-weight: 800; display: inline-block;" title="${escapeHtml(trade.cancelReason || 'Revertida')}">Revertida</span>`;
      } else {
        statusHtml = `<span class="badge-rarity" style="position: static; border-color: #64748b; color: #64748b; font-weight: 700; display: inline-block;">${escapeHtml(trade.status)}</span>`;
      }

      // Action button
      let actionHtml = '';
      if (isShop) {
        actionHtml = '<span style="font-size: 12px; color: var(--text-muted);">-</span>';
      } else if (trade.status === 'ACCEPTED') {
        actionHtml = `
          <button class="btn-retro btn-sm btn-danger" data-action="revert-trade" title="Reverter esta negociação e devolver os personagens e itens aos donos originais">
            <i class="fas fa-undo"></i> Reverter
          </button>
        `;
      } else if (trade.isReverted) {
        actionHtml = '<span style="font-size: 12px; color: var(--text-muted); font-weight: 700;"><i class="fas fa-check"></i> Revertida</span>';
      } else {
        actionHtml = '<span style="font-size: 12px; color: var(--text-muted);">-</span>';
      }

      tr.innerHTML = `
        <td style="font-size: 12px; white-space: nowrap;">
          <div style="font-weight: 700;">${dateStr}</div>
          <small style="color: var(--text-muted); font-family: monospace;" title="${escapeHtml(trade.id)}">ID: ${escapeHtml(trade.id.slice(0, 10))}...</small>
        </td>
        <td style="text-align: center; white-space: nowrap;">${typeBadgeHtml}</td>
        <td>${subjectHtml}</td>
        <td>
          <div style="font-weight: 800;">${escapeHtml(trade.seller?.name || 'Vendedor')}</div>
          ${isShop ? '' : `<div style="font-family: monospace; font-size: 12px;">${escapeHtml(cleanSellerNumber)}</div>`}
          ${sellerPlatformBadge}
        </td>
        <td>
          <div style="font-weight: 800;">${escapeHtml(trade.buyer?.name || 'Comprador')}</div>
          <div style="font-family: monospace; font-size: 12px;">${escapeHtml(cleanBuyerNumber)}</div>
          ${buyerPlatformBadge}
        </td>
        <td style="font-size: 12px;">
          ${itemsHtml}
        </td>
        <td style="text-align: center;">
          ${statusHtml}
        </td>
        <td style="text-align: center;">
          ${actionHtml}
        </td>
      `;
      tr.querySelector('[data-action="revert-trade"]')?.addEventListener('click', () => {
        adminRevertTrade(trade.id, char.name || '', trade.seller?.name || '', trade.buyer?.name || '');
      });
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Erro ao listar negociações:', err);
    tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px; color: red;">Erro de comunicação ao carregar lista de negociações.</td></tr>';
  }
}

async function adminRevertTrade(offerId, charName, sellerName, buyerName) {
  const confirmed = await Api.showConfirm({
    icon: '⏪',
    title: 'Reverter Negociação',
    message: 'Deseja realmente REVERTER esta negociação dos Classificados?',
    details: [
      { label: 'Personagem', value: charName },
      { label: 'Vendedor original', value: sellerName },
      { label: 'Comprador', value: buyerName }
    ],
    steps: [
      `O personagem anunciado retornará para ${sellerName}.`,
      `As waifus e itens ofertados retornarão para ${buyerName}.`,
      `Os Zinthos pagos serão estornados para ${buyerName}.`,
      'O anúncio voltará a ficar ATIVO nos classificados.'
    ],
    notice: 'Ao confirmar, todas as devoluções e estornos acima serão aplicados imediatamente.',
    noticeTone: 'warning',
    confirmText: 'Reverter Negociação',
    confirmClass: 'btn-danger'
  });
  if (!confirmed) return;

  Api.showLoading('Aguarde...', `Revertendo negociação de ${charName}...`);
  try {
    const res = await Api.post(`/api/admin/market/trades/${encodeURIComponent(offerId)}/revert`, {}, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (res.success) {
      Api.showToast(res.data?.message || 'Negociação revertida com sucesso!', '🔄');
      loadAdminTrades();
    } else {
      Api.showToast(res.error?.message || 'Falha ao reverter negociação.', '❌');
    }
  } catch (err) {
    console.error('Erro ao reverter negociação:', err);
    Api.showToast('Erro de comunicação ao reverter negociação.', '❌');
  } finally {
    Api.hideLoading();
  }
}

// ========================================================
// JOGADORES INATIVOS AGORA (acima da tabela de confiscos)
// ========================================================
async function loadAdminCurrentInactivePlayers() {
  const tbody = document.getElementById('admin-inactivity-current-tbody');
  const totalCountEl = document.getElementById('admin-inactivity-current-total-count');
  const pageIndicatorEl = document.getElementById('admin-inactivity-current-page-indicator');
  const btnPrev = document.getElementById('admin-inactivity-current-btn-prev');
  const btnNext = document.getElementById('admin-inactivity-current-btn-next');

  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;"><i class="fas fa-spinner fa-spin"></i> Carregando jogadores inativos...</td></tr>';

  try {
    const params = new URLSearchParams({
      page: currentInactiveState.page,
      limit: currentInactiveState.limit,
    });
    if (currentInactiveState.search) params.append('search', currentInactiveState.search);

    const res = await Api.get(`/api/admin/inactivity/current?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar jogadores inativos.')}</td></tr>`;
      return;
    }

    const { items, pagination } = res.data;
    currentInactiveState.total = pagination.total;
    currentInactiveState.totalPages = pagination.totalPages;

    if (totalCountEl) totalCountEl.textContent = `${currentInactiveState.total.toLocaleString('pt-BR')} jogadores inativos`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${currentInactiveState.page} / ${currentInactiveState.totalPages}`;
    if (btnPrev) btnPrev.disabled = currentInactiveState.page <= 1;
    if (btnNext) btnNext.disabled = currentInactiveState.page >= currentInactiveState.totalPages;

    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px;">Nenhum jogador além da carência no momento. 🎉</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    items.forEach((item) => {
      const tr = document.createElement('tr');

      const cleanUserNumber = (item.userId || '').replace('@s.whatsapp.net', '').replace('@c.us', '');
      const userPlatformBadge = item.platform === 'WHATSAPP'
        ? '<span style="color: #16a34a; font-size: 11px;"><i class="fab fa-whatsapp"></i> WhatsApp</span>'
        : `<small style="font-size: 11px;">${escapeHtml(item.platform || '')}</small>`;

      const offlineHours = item.offlineHours || 0;
      const offlineDays = item.offlineDays || 0;
      const offlineStr = offlineDays > 0 ? `${offlineDays}d ${offlineHours % 24}h` : `${offlineHours}h`;

      let estimatedBadge = '<span style="color: #64748b; font-size: 12px;">Indeterminado</span>';
      if (item.estimatedDays !== null && item.estimatedDays !== undefined) {
        const color = item.estimatedDays <= 3 ? '#ef4444' : item.estimatedDays <= 14 ? '#f59e0b' : '#64748b';
        estimatedBadge = `<span style="font-weight: 800; color: ${color};">${item.estimatedDays} dia${item.estimatedDays > 1 ? 's' : ''}</span>`;
      }

      tr.innerHTML = `
        <td>
          <div style="font-weight: 800; font-size: 13px;">${escapeHtml(item.name || item.userId || 'Desconhecido')}</div>
          <div style="font-size: 11px; color: var(--text-muted);">${userPlatformBadge} <code>${escapeHtml(cleanUserNumber || item.userId || '')}</code></div>
        </td>
        <td style="font-size: 12px; font-weight: 700;">${escapeHtml(offlineStr)}</td>
        <td style="font-weight: 800; font-size: 13px; color: #10b981;">${Number(item.balance || 0).toLocaleString('pt-BR')} z</td>
        <td style="text-align: center; font-size: 13px; font-weight: 700;">${Number(item.waifus || 0).toLocaleString('pt-BR')}</td>
        <td style="font-size: 13px;">${Number(item.valueRemainingWithDiscount || 0).toLocaleString('pt-BR')} z</td>
        <td style="font-size: 13px;">${Number(item.chargedSinceInactive || 0).toLocaleString('pt-BR')} z</td>
        <td style="font-size: 13px;" title="${Number(item.multiplier ?? 1).toFixed(2)}x multiplicador">${Number(item.dailyFee || 0).toLocaleString('pt-BR')} z</td>
        <td>${estimatedBadge}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; padding: 24px; color: red;">Falha de comunicação ao carregar jogadores inativos.</td></tr>';
  }
}

// ========================================================
// GESTÃO DE INATIVIDADE (CONFISCO DE WAIFUS)
// ========================================================
async function loadAdminInactivity() {
  const tbody = document.getElementById('admin-inactivity-tbody');
  const totalCountEl = document.getElementById('admin-inactivity-total-count');
  const pageIndicatorEl = document.getElementById('admin-inactivity-page-indicator');
  const btnPrev = document.getElementById('admin-inactivity-btn-prev');
  const btnNext = document.getElementById('admin-inactivity-btn-next');

  // Elementos de Métricas / Status Operacional
  const badgeStatus = document.getElementById('admin-inactivity-status-badge');
  const lastRunEl = document.getElementById('admin-inactivity-last-run');
  const totalConfiscatedEl = document.getElementById('admin-inactivity-total-confiscated');
  const totalZinthosEl = document.getElementById('admin-inactivity-total-zinthos');
  const totalUsersEl = document.getElementById('admin-inactivity-total-users');

  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px;"><i class="fas fa-spinner fa-spin"></i> Carregando registros de inatividade e confiscos...</td></tr>';

  try {
    const params = new URLSearchParams({
      page: inactivityState.page,
      limit: inactivityState.limit,
    });
    if (inactivityState.search) params.append('search', inactivityState.search);

    const res = await Api.get(`/api/admin/inactivity?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 24px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar registros de inatividade.')}</td></tr>`;
      return;
    }

    const { items, pagination, metrics } = res.data;
    inactivityState.total = pagination.total;
    inactivityState.totalPages = pagination.totalPages;

    if (totalCountEl) totalCountEl.textContent = `${inactivityState.total.toLocaleString('pt-BR')} registros`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${inactivityState.page} / ${inactivityState.totalPages}`;
    if (btnPrev) btnPrev.disabled = inactivityState.page <= 1;
    if (btnNext) btnNext.disabled = inactivityState.page >= inactivityState.totalPages;

    // Atualiza Métricas e Status Operacional
    if (metrics) {
      if (totalConfiscatedEl) totalConfiscatedEl.textContent = Number(metrics.totalConfiscated || 0).toLocaleString('pt-BR');
      if (totalZinthosEl) totalZinthosEl.textContent = Number(metrics.totalZinthosRecovered || 0).toLocaleString('pt-BR');
      if (totalUsersEl) totalUsersEl.textContent = Number(metrics.totalUsersAffected || 0).toLocaleString('pt-BR');

      if (lastRunEl) {
        lastRunEl.textContent = metrics.lastExecution
          ? `Último confisco: ${new Date(metrics.lastExecution).toLocaleString('pt-BR')} (${metrics.hoursSinceLastExecution ?? 0}h atrás)`
          : 'Nenhum confisco registrado até o momento.';
      }

      if (badgeStatus) {
        if (metrics.isSystemOperational) {
          badgeStatus.innerHTML = '<i class="fas fa-check-circle" style="color: #22c55e;"></i> Operacional (Cobrança Ativa)';
          badgeStatus.style.color = '#22c55e';
        } else {
          badgeStatus.innerHTML = '<i class="fas fa-exclamation-triangle" style="color: #f59e0b;"></i> Aguardando Próximo Ciclo';
          badgeStatus.style.color = '#f59e0b';
        }
      }
    }

    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 24px;">Nenhum registro de confisco encontrado. O sistema realiza as cobranças e confiscos automaticamente às 04:00 BRT.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    items.forEach((item) => {
      const tr = document.createElement('tr');
      const dateStr = new Date(item.createdAt).toLocaleString('pt-BR');
      const lastActiveStr = item.user?.lastActiveAt
        ? new Date(item.user.lastActiveAt).toLocaleString('pt-BR')
        : '<span style="color: var(--text-muted);">Não registrada</span>';

      const cleanUserNumber = (item.user?.id || '').replace('@s.whatsapp.net', '').replace('@c.us', '');
      const userPlatformBadge = item.user?.platform === 'WHATSAPP'
        ? '<span style="color: #16a34a; font-size: 11px;"><i class="fab fa-whatsapp"></i> WhatsApp</span>'
        : `<small style="font-size: 11px;">${escapeHtml(item.user?.platform || '')}</small>`;

      const rCfg = RARITY_CONFIG[item.character.rarity] || RARITY_CONFIG.COMMON;
      const rarityColor = rCfg?.color || '#94a3b8';
      const rarityLabel = rCfg?.label || item.character.rarity;

      tr.innerHTML = `
        <td style="font-size: 12px; font-weight: 700;">${escapeHtml(dateStr)}</td>
        <td>
          <div style="font-weight: 800; font-size: 13px;">${escapeHtml(item.user?.name || item.user?.id || 'Desconhecido')}</div>
          <div style="font-size: 11px; color: var(--text-muted);">${userPlatformBadge} <code>${escapeHtml(cleanUserNumber || item.user?.id || '')}</code></div>
        </td>
        <td style="font-size: 12px;">${lastActiveStr}</td>
        <td>
          <div style="font-weight: 800; font-size: 13px; color: #f59e0b;">${escapeHtml(item.character.name)}</div>
          <div style="font-size: 11px; color: var(--text-muted); font-family: monospace;">${escapeHtml(item.character.id)}</div>
        </td>
        <td>
          <span class="badge-tag" style="background: ${rarityColor}; color: #000; font-weight: 800; font-size: 11px;">
            ${escapeHtml(rarityLabel)}
          </span>
        </td>
        <td style="font-weight: 800; font-size: 13px; color: #10b981;">
          +${Number(item.recoveredValue || 0).toLocaleString('pt-BR')} Zinthos
        </td>
        <td style="font-size: 12px;">
          ${item.debtBefore !== null && item.debtAfter !== null
            ? `<span title="Dívida antes: ${item.debtBefore}z | Restante: ${item.debtAfter}z">De ${item.debtBefore}z → ${item.debtAfter}z</span>`
            : '<span style="color: #22c55e;">Quitado</span>'}
        </td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    tbody.innerHTML = '<tr style="color: red;"><td colspan="7" style="text-align: center; padding: 24px;">Falha de comunicação ao carregar registros de inatividade.</td></tr>';
  }
}

// ========================================================
// AUDITORIA COMPLETA DE USUÁRIO
// ========================================================
const auditState = {
  userId: '',
  userName: '',
  page: 1,
  limit: 30,
  days: 30,
  type: 'ALL',
  includeRollCrystals: false,
  total: 0,
  totalPages: 1,
};

function openUserAuditModal(userId, userName) {
  auditState.userId = userId;
  auditState.userName = userName;
  auditState.page = 1;
  const daysEl = document.getElementById('audit-filter-days');
  const daysVal = daysEl ? daysEl.value : '';
  auditState.days = daysVal !== '' ? Number(daysVal) : 30;
  auditState.type = document.getElementById('audit-filter-type')?.value || 'ALL';
  auditState.includeRollCrystals = Boolean(document.getElementById('audit-filter-roll-crystals')?.checked);

  const titleEl = document.getElementById('audit-modal-title');
  if (titleEl) {
    const cleanNumber = (userId || '').replace('@s.whatsapp.net', '').replace('@c.us', '');
    titleEl.innerHTML = `
      <i class="fas fa-clipboard-list" style="color: #0284c7;"></i>
      <span>Auditoria de Atividades — <strong>${escapeHtml(userName)}</strong> <code>(${escapeHtml(cleanNumber)})</code></span>
    `;
  }

  openModal('modal-user-audit');
  loadUserAudit();
}

async function loadUserAudit() {
  const tbody = document.getElementById('audit-table-tbody');
  const cardsContainer = document.getElementById('audit-stats-cards');
  const totalCountEl = document.getElementById('audit-total-records-count');
  const pageIndicatorEl = document.getElementById('audit-page-indicator');
  const btnPrev = document.getElementById('audit-btn-prev');
  const btnNext = document.getElementById('audit-btn-next');

  if (!tbody || !auditState.userId) return;

  tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 30px; color: #64748b;"><i class="fas fa-spinner fa-spin"></i> Carregando auditoria detalhada...</td></tr>';

  try {
    const params = new URLSearchParams({
      days: auditState.days,
      type: auditState.type,
      page: auditState.page,
      limit: auditState.limit,
      includeRollCrystals: String(auditState.includeRollCrystals),
    });

    const res = await Api.get(`/api/admin/users/${encodeURIComponent(auditState.userId)}/audit?${params.toString()}`, {
      Authorization: `Bearer ${adminToken}`,
    });

    if (!res.success) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 30px; color: red;">${escapeHtml(res.error?.message || 'Erro ao carregar auditoria.')}</td></tr>`;
      return;
    }

    const { summary, items, pagination, user } = res.data;
    auditState.total = pagination.total;
    auditState.totalPages = pagination.totalPages;

    if (totalCountEl) totalCountEl.textContent = `${pagination.total.toLocaleString('pt-BR')} registros`;
    if (pageIndicatorEl) pageIndicatorEl.textContent = `${pagination.page} / ${pagination.totalPages}`;
    if (btnPrev) btnPrev.disabled = pagination.page <= 1;
    if (btnNext) btnNext.disabled = pagination.page >= pagination.totalPages;

    // Render Stats Cards
    if (cardsContainer) {
      const mb = summary.marriagesByRarity || {};
      const periodLabel = summary.days === 0 ? 'Hoje' : `${summary.days}d`;
      cardsContainer.innerHTML = `
        <div style="background: #fdf2f8; border: 2px solid #fbcfe8; border-radius: 6px; padding: 8px 12px;">
          <div style="font-size: 11px; font-weight: 700; color: #db2777; text-transform: uppercase;">💍 Casamentos (${periodLabel})</div>
          <div style="font-size: 20px; font-weight: 900; color: #9d174d;">${Number(summary.marriagesCount || 0).toLocaleString('pt-BR')}</div>
          <div style="font-size: 11px; margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px;">
            <span style="color: #b45309; font-weight: 800;" title="Lendárias">🟡 ${mb.LEGENDARY || 0}</span>
            <span style="color: #7e22ce; font-weight: 800;" title="Épicas">🟣 ${mb.EPIC || 0}</span>
            <span style="color: #1d4ed8; font-weight: 800;" title="Raras">🔵 ${mb.RARE || 0}</span>
            <span style="color: #15803d; font-weight: 800;" title="Incomuns">🟢 ${mb.UNCOMMON || 0}</span>
            <span style="color: #475569; font-weight: 800;" title="Comuns">⚪ ${mb.COMMON || 0}</span>
          </div>
        </div>

        <div style="background: #fef2f2; border: 2px solid #fecaca; border-radius: 6px; padding: 8px 12px;">
          <div style="font-size: 11px; font-weight: 700; color: #dc2626; text-transform: uppercase;">💔 Divórcios (${periodLabel})</div>
          <div style="font-size: 20px; font-weight: 900; color: #991b1b;">${Number(summary.divorcesCount || 0).toLocaleString('pt-BR')}</div>
          <div style="font-size: 11px; color: #b91c1c; margin-top: 4px;">Separações no período</div>
        </div>

        <div style="background: #fefce8; border: 2px solid #fef08a; border-radius: 6px; padding: 8px 12px;">
          <div style="font-size: 11px; font-weight: 700; color: #b45309; text-transform: uppercase;">📢 Anúncios Criados</div>
          <div style="font-size: 20px; font-weight: 900; color: #854d0e;">${Number(summary.listingsCount || 0).toLocaleString('pt-BR')}</div>
          <div style="font-size: 11px; color: #a16207; margin-top: 4px;">Classificados no período</div>
        </div>

        <div style="background: #eff6ff; border: 2px solid #bfdbfe; border-radius: 6px; padding: 8px 12px;">
          <div style="font-size: 11px; font-weight: 700; color: #1d4ed8; text-transform: uppercase;">🤝 Ofertas Enviadas</div>
          <div style="font-size: 20px; font-weight: 900; color: #1e40af;">${Number(summary.offersSentCount || 0).toLocaleString('pt-BR')}</div>
          <div style="font-size: 11px; color: #2563eb; margin-top: 4px;">Propostas como comprador</div>
        </div>

        <div style="background: #ecfdf5; border: 2px solid #a7f3d0; border-radius: 6px; padding: 8px 12px;">
          <div style="font-size: 11px; font-weight: 700; color: #047857; text-transform: uppercase;">💰 Vendas Concluídas</div>
          <div style="font-size: 20px; font-weight: 900; color: #065f46;">${Number(summary.salesCount || 0).toLocaleString('pt-BR')}</div>
          <div style="font-size: 11px; color: #059669; margin-top: 4px;">De ${Number(summary.offersReceivedCount || 0)} ofertas recebidas</div>
        </div>

        <div style="background: #f8fafc; border: 2px solid #cbd5e1; border-radius: 6px; padding: 8px 12px;">
          <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">🪙 Saldo Atual</div>
          <div style="font-size: 20px; font-weight: 900; color: #0f172a;">${Number(user?.kakera || 0).toLocaleString('pt-BR')}</div>
          <div style="font-size: 11px; color: #64748b; margin-top: 4px;">Zinthos em carteira</div>
        </div>
      `;
    }

    if (items.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 30px; color: #64748b;">Nenhuma atividade registrada para este usuário com os filtros selecionados.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    items.forEach((item) => {
      const tr = document.createElement('tr');
      const dateStr = item.timestamp ? new Date(item.timestamp).toLocaleString('pt-BR') : '-';

      // Badge de Raridade do Personagem
      let charHtml = '<span style="color: #64748b;">—</span>';
      if (item.character) {
        const rCfg = RARITY_CONFIG[item.character.rarity] || RARITY_CONFIG.COMMON;
        const rColor = rCfg?.color || '#94a3b8';
        const rLabel = rCfg?.label || item.character.rarity;
        charHtml = `
          <div style="font-weight: 800; font-size: 13px; color: #0f172a;">${escapeHtml(item.character.name)}</div>
          <div style="display: flex; align-items: center; gap: 6px; margin-top: 2px;">
            <span class="badge-tag" style="background: ${rColor}; color: #000; font-weight: 800; font-size: 10px; padding: 1px 5px;">
              ${escapeHtml(rLabel)}
            </span>
            ${item.character.series ? `<small style="font-size: 11px; color: #64748b;">${escapeHtml(item.character.series)}</small>` : ''}
          </div>
        `;
      }

      // Badge da Ação
      const actionBadge = `
        <span class="badge-rarity" style="position: static; border-color: ${item.badge.color}; color: ${item.badge.color}; font-weight: 800; font-size: 11px; display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px;">
          <i class="${item.badge.icon}"></i> ${escapeHtml(item.badge.label)}
        </span>
        ${item.status && item.status !== 'COMPLETED' ? `
          <div style="font-size: 10px; font-weight: 700; color: ${item.status === 'ACCEPTED' ? '#16a34a' : item.status === 'REJECTED' ? '#dc2626' : item.status === 'PENDING' ? '#d97706' : '#64748b'}; margin-top: 3px;">
            Status: ${escapeHtml(item.status)}
          </div>
        ` : ''}
      `;

      // Formatação de Valores / Moeda
      let currencyHtml = '<span style="color: #64748b;">—</span>';
      if (item.currency && item.currency.formatted) {
        currencyHtml = `<div style="font-weight: 700; font-size: 12px; color: #0f172a;">${escapeHtml(item.currency.formatted)}</div>`;
      }

      // Detalhes / Origem / Contraparte
      let detailsHtml = `<div style="font-size: 12px; color: #334155;">${escapeHtml(item.details)}</div>`;
      if (item.counterpart) {
        if (item.counterpart.group) {
          const isWhatsAppGroup = item.counterpart.group.endsWith('@g.us');
          detailsHtml += `
            <div style="font-size: 11px; color: #64748b; margin-top: 2px;">
              ${isWhatsAppGroup ? `<i class="fab fa-whatsapp" style="color: #16a34a;"></i> Grupo: <code>${escapeHtml(item.counterpart.group.split('@')[0])}</code>` : `Origem: <strong>${escapeHtml(item.counterpart.group)}</strong>`}
            </div>
          `;
        } else if (item.counterpart.name) {
          detailsHtml += `
            <div style="font-size: 11px; color: #64748b; margin-top: 2px;">
              ${escapeHtml(item.counterpart.role || 'Contraparte')}: <strong>${escapeHtml(item.counterpart.name)}</strong>
            </div>
          `;
        }
      }

      tr.innerHTML = `
        <td style="font-size: 12px; font-weight: 700; white-space: nowrap;">${escapeHtml(dateStr)}</td>
        <td style="text-align: center;">${actionBadge}</td>
        <td>${charHtml}</td>
        <td>${currencyHtml}</td>
        <td>${detailsHtml}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Erro ao carregar auditoria:', err);
    tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 30px; color: red;">Erro de comunicação ao carregar auditoria.</td></tr>';
  }
}

// Helpers de Modal
const HAREM_MSG_RARITY_STYLE = {
  LEGENDARY: { color: '#a855f7', label: 'LENDÁRIA' },
  EPIC: { color: '#f97316', label: 'ÉPICA' },
  RARE: { color: '#2563eb', label: 'RARA' },
  UNCOMMON: { color: '#16a34a', label: 'INCOMUM' },
  COMMON: { color: '#6b7280', label: 'COMUM' },
};

async function openAdminSendMessageModal(userId, userName) {
  const nameEl = document.getElementById('admin-send-msg-user-name');
  const idEl = document.getElementById('admin-send-msg-user-id');
  const select = document.getElementById('admin-send-msg-character');
  const textEl = document.getElementById('admin-send-msg-text');
  if (nameEl) nameEl.textContent = userName;
  if (idEl) idEl.value = userId;
  if (textEl) textEl.value = '';
  if (select) {
    select.innerHTML = '<option value="">Carregando harém...</option>';
    select.disabled = true;
  }
  openModal('modal-admin-send-message');
  try {
    const res = await Api.get(`/api/admin/users/${encodeURIComponent(userId)}/harem-message-options`, {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!select) return;
    if (!res?.success || !Array.isArray(res.data) || res.data.length === 0) {
      select.innerHTML = '<option value="">Nenhum personagem no harém</option>';
      return;
    }
    select.innerHTML = res.data.map((c) => {
      const r = HAREM_MSG_RARITY_STYLE[c.baseRarity] || HAREM_MSG_RARITY_STYLE.COMMON;
      const badges = [
        c.isSoulmate ? '💖 SOULMATE' : '',
        c.isMythic ? '🔮 MÍTICA' : '',
        c.isFavorite ? '⭐ FAVORITA' : '',
        c.keys > 2 ? `🔑 ${c.keys} chaves` : '',
      ].filter(Boolean).join(' · ');
      const label = `${c.name}${badges ? ` — ${badges}` : ''} (${r.label})`;
      return `<option value="${escapeHtml(c.characterId)}" style="color: ${r.color}; font-weight: 700;">${escapeHtml(label)}</option>`;
    }).join('');
    select.disabled = false;
  } catch (_) {
    if (select) select.innerHTML = '<option value="">Erro ao carregar harém</option>';
  }
}

async function confirmAdminSendMessage(event) {
  if (event) event.preventDefault();
  const userId = document.getElementById('admin-send-msg-user-id')?.value;
  const characterId = document.getElementById('admin-send-msg-character')?.value;
  const text = document.getElementById('admin-send-msg-text')?.value?.trim();
  if (!userId || !characterId) { Api.showToast('Selecione um personagem.', '❌'); return; }
  if (!text) { Api.showToast('Digite a mensagem.', '❌'); return; }
  try {
    const res = await Api.post(`/api/admin/users/${encodeURIComponent(userId)}/harem-message`, { characterId, text }, {
      Authorization: `Bearer ${adminToken}`,
    });
    if (!res?.success) { Api.showToast(res?.error?.message || 'Falha ao enviar mensagem.', '❌'); return; }
    closeModal('modal-admin-send-message');
    Api.showToast('Mensagem inserida — aparece no harém do usuário como se o personagem tivesse enviado.', '💬');
  } catch (_) {
    Api.showToast('Erro de comunicação ao enviar mensagem.', '❌');
  }
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('hidden');
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

// Escape HTML completo (texto e valores de atributo entre aspas). Para dados que
// precisam chegar a handlers, use data-* + addEventListener em vez de JS inline.
function escapeHtml(str) {
  return Api.escapeHtml(str);
}

// ---------------------------------------------------------------------------
// Fila de denúncias de mensagem do chat (/admin)
// ---------------------------------------------------------------------------
const chatReportState = { reports: [], durations: ['24h', '7d', '30d', 'forever'], search: '' };

const CHAT_REPORT_REASON_LABELS = {
  SPAM: 'Spam',
  HARASSMENT: 'Assédio',
  SCAM: 'Golpe',
  INAPPROPRIATE: 'Conteúdo inadequado',
  OTHER: 'Outro',
};

const CHAT_DURATION_LABELS = { '24h': '24h', '7d': '7d', '30d': '30d', forever: 'pra sempre' };

async function loadChatReports() {
  const listEl = document.getElementById('chat-report-list');
  const badgeEl = document.getElementById('chat-report-badge');
  const summaryEl = document.getElementById('chat-report-summary');
  if (!listEl || listEl.dataset.loading === '1') return;

  listEl.dataset.loading = '1';
  try {
    const res = await Api.get('/api/admin/chat/reports?limit=100', {
      'Authorization': `Bearer ${adminToken}`,
      'Cache-Control': 'no-cache',
    });
    if (!res?.success) {
      listEl.innerHTML = `<div style="text-align:center;padding:24px;">${escapeHtml(res?.error?.message || 'Não foi possível carregar as denúncias.')}</div>`;
      return;
    }

    chatReportState.reports = res.data?.reports || [];
    chatReportState.durations = res.data?.durations?.length ? res.data.durations : chatReportState.durations;

    const openReports = chatReportState.reports.reduce((total, r) => total + (r.reportCount || 1), 0);
    if (badgeEl) badgeEl.textContent = String(openReports);
    if (summaryEl) {
      summaryEl.textContent = `${openReports} denúncia(s) em ${chatReportState.reports.length} mensagem(ns)`;
    }
    renderChatReports();
  } finally {
    listEl.dataset.loading = '0';
  }
}

function renderChatReports() {
  const listEl = document.getElementById('chat-report-list');
  if (!listEl) return;

  const term = chatReportState.search.trim().toLowerCase();
  const reports = term
    ? chatReportState.reports.filter((r) => `${r.author?.name || ''} ${r.body || ''}`.toLowerCase().includes(term))
    : chatReportState.reports;

  if (!reports.length) {
    listEl.innerHTML = '<div style="text-align:center;padding:24px;">Nenhuma denúncia aberta.</div>';
    return;
  }

  listEl.innerHTML = reports.map((report) => {
    const reportId = report.reportIds?.[0] || '';
    const reasons = (report.reasons || []).map((r) => CHAT_REPORT_REASON_LABELS[r] || r).join(', ');
    const sentAt = report.sentAt ? new Date(report.sentAt).toLocaleString('pt-BR') : '-';
    const where = report.inPublicRoom ? 'sala pública' : 'chat privado';
    const gone = report.messageGone ? '<span>· mensagem já saiu do chat</span>' : '';
    const reporters = (report.reporters || []).join(', ');
    const blocked = report.blocked
      ? `<span class="chat-report-blocked">🚫 bloqueado${report.blockedUntil === 'forever' ? ' pra sempre' : ` até ${new Date(report.blockedUntil).toLocaleString('pt-BR')}`}</span>`
      : '';

    const blockButtons = chatReportState.durations
      .map((duration) => `<button class="btn-retro btn-sm" data-report="${escapeHtml(reportId)}" data-action="block" data-duration="${escapeHtml(duration)}">🚫 Bloquear ${escapeHtml(CHAT_DURATION_LABELS[duration] || duration)}</button>`)
      .join('');

    const unblockButton = report.blocked
      ? `<button class="btn-retro btn-sm" data-unblock="${escapeHtml(report.author?.publicId || '')}">🔓 Desbloquear</button>`
      : '';

    return `
      <article class="chat-report-card">
        <div class="chat-report-head">
          <strong>${escapeHtml(report.author?.name || 'sem nome')}</strong>
          <span>· ${report.reportCount || 1} denúncia(s)</span>
          <span>· ${escapeHtml(where)}</span>
          ${gone}
          ${blocked}
        </div>
        <div class="chat-report-body">${escapeHtml(report.body || '[sem texto]')}</div>
        <div class="chat-report-meta">
          motivo: ${escapeHtml(reasons || '-')} · enviado em ${escapeHtml(sentAt)} · denunciado por: ${escapeHtml(reporters || '-')}
        </div>
        <div class="chat-report-actions">
          <button class="btn-retro btn-sm" data-report="${escapeHtml(reportId)}" data-action="delete">🗑️ Apagar mensagem</button>
          ${blockButtons}
          <button class="btn-retro btn-sm" data-report="${escapeHtml(reportId)}" data-action="dismiss">✔️ Descartar</button>
          ${unblockButton}
        </div>
      </article>`;
  }).join('');
}

async function resolveChatReport(reportId, action, duration, btn) {
  const questions = {
    delete: 'Apagar esta mensagem do chat?',
    block: `Bloquear o autor de usar o chat por ${CHAT_DURATION_LABELS[duration] || duration}?`,
    dismiss: 'Descartar esta denúncia?',
  };
  const ok = await Api.showConfirm({
    icon: action === 'block' ? '🚫' : action === 'delete' ? '🗑️' : '✔️',
    title: 'Confirmar Ação',
    message: questions[action] || 'Confirmar a ação?',
    confirmText: 'Confirmar',
    cancelText: 'Cancelar',
    confirmClass: action === 'dismiss' ? 'btn-primary' : 'btn-danger',
  });
  if (!ok) return;

  if (btn) btn.disabled = true;
  try {
    const body = { action };
    if (duration) body.duration = duration;
    const res = await Api.post(
      `/api/admin/chat/reports/${encodeURIComponent(reportId)}/resolve`,
      body,
      { 'Authorization': `Bearer ${adminToken}` }
    );
    if (!res?.success) {
      await Api.showAlert({ icon: '❌', title: 'Erro', message: res?.error?.message || 'Não foi possível aplicar a ação.' });
      if (btn) btn.disabled = false;
      return;
    }
    await loadChatReports();
  } catch (err) {
    await Api.showAlert({ icon: '❌', title: 'Erro', message: 'Erro ao aplicar a ação.' });
    if (btn) btn.disabled = false;
  }
}

async function unblockChatPlayer(publicId, btn) {
  const ok = await Api.showConfirm({
    icon: '🔓',
    title: 'Desbloquear Jogador',
    message: 'Tirar o bloqueio de chat deste jogador?',
    confirmText: 'Desbloquear',
    cancelText: 'Cancelar',
    confirmClass: 'btn-primary',
  });
  if (!ok) return;

  if (btn) btn.disabled = true;
  const res = await Api.post(`/api/admin/chat/users/${encodeURIComponent(publicId)}/unblock`, {}, {
    'Authorization': `Bearer ${adminToken}`,
  });
  if (!res?.success) {
    await Api.showAlert({ icon: '❌', title: 'Erro', message: res?.error?.message || 'Não foi possível desbloquear.' });
    if (btn) btn.disabled = false;
    return;
  }
  await loadChatReports();
}

// Lightbox: clicar numa imagem da aba Sugestões amplia ela quase na altura toda da janela (Esc ou clique fecha)
(function setupSuggestionImageLightbox() {
  let overlay = null;

  function close() {
    if (overlay) overlay.classList.add('hidden');
  }

  function open(src) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'suggestion-image-lightbox';
      overlay.className = 'hidden';
      overlay.style.cssText = 'position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,0.85); display: flex; align-items: center; justify-content: center; cursor: zoom-out;';
      const img = document.createElement('img');
      img.alt = '';
      // Estica até a altura da janela (inclusive imagens pequenas) mantendo a proporção
      img.style.cssText = 'height: 96vh; width: auto; max-width: 96vw; object-fit: contain; border-radius: 6px; box-shadow: 0 0 24px rgba(0,0,0,0.6);';
      overlay.appendChild(img);
      overlay.addEventListener('click', close);
      document.body.appendChild(overlay);
    }
    overlay.querySelector('img').src = src;
    overlay.classList.remove('hidden');
  }

  document.addEventListener('click', (e) => {
    const img = e.target.closest && e.target.closest('#suggestions-list img');
    if (!img) return;
    e.preventDefault();
    e.stopPropagation();
    open(img.currentSrc || img.src);
  }, true);

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Escape' || e.key === 'Esc') && overlay && !overlay.classList.contains('hidden')) {
      e.stopPropagation();
      close();
    }
  }, true);
})();

async function loadPossibleDuplicates(suggestionId) {
  const container = document.getElementById(`dup-container-${suggestionId}`);
  if (!container) return;

  try {
    const res = await fetch(`/api/admin/suggestions/${encodeURIComponent(suggestionId)}/duplicates`, {
      headers: { 'Authorization': `Bearer ${adminToken}` },
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      container.innerHTML = '<div style="font-size: 12px; color: #b91c1c;">Erro ao buscar possíveis duplicatas.</div>';
      return;
    }

    const dups = payload.data || [];
    if (dups.length === 0) {
      container.innerHTML = '<div style="font-size: 12px; color: #64748b; font-weight: 600;">🔍 Nenhuma possível duplicata encontrada no catálogo.</div>';
      return;
    }

    const rowsHtml = dups.map((d) => {
      const rInfo = RARITY_CONFIG[d.baseRarity] || { emoji: '⚪', label: d.baseRarity || '?' };
      const rawImg = d.imageUrl || '/media/characters/default.jpg';
      const imgSrc = (rawImg.startsWith('http://') || rawImg.startsWith('https://') || rawImg.startsWith('/'))
        ? rawImg
        : `/media/${rawImg.replace(/^\/+/, '')}`;
      const marriedBadge = d.isMarried
        ? `<span style="background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 700;">💍 Casado (${escapeHtml(d.marriedToName || 'Jogador')})</span>`
        : `<span style="background: #dcfce7; color: #166534; border: 1px solid #86efac; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 700;">💚 Solteiro</span>`;

      return `
        <div id="dup-row-${suggestionId}-${d.id}" style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; background: #fff; border: 1px solid #cbd5e1; border-radius: 4px; flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 8px; min-width: 200px; flex: 1;">
            <img src="${escapeHtml(imgSrc)}" style="width: 34px; height: 42px; object-fit: cover; border-radius: 4px; border: 1px solid #cbd5e1;">
            <div>
              <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                <span title="Raridade: ${escapeHtml(rInfo.label)}">${rInfo.emoji}</span>
                <a href="/character/${encodeURIComponent(d.id)}" target="_blank" rel="noopener noreferrer" style="font-weight: 800; color: #1d4ed8; text-decoration: none; font-size: 13px;">
                  ${escapeHtml(d.name)} <i class="fas fa-external-link-alt" style="font-size: 10px; opacity: 0.7;"></i>
                </a>
                ${marriedBadge}
              </div>
              <div style="font-size: 11px; color: #64748b;">${escapeHtml(d.series || 'Sem série')} · ${escapeHtml(rInfo.label)}</div>
            </div>
          </div>
          <button type="button" class="btn-retro btn-sm btn-danger" style="font-size: 11px; padding: 4px 10px;" onclick="removeDuplicateCharacter('${d.id}', '${suggestionId}', this)">
            <i class="fas fa-trash"></i> Remover este
          </button>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div style="font-size: 12px; font-weight: 800; color: #334155; margin-bottom: 6px;">
        🔍 Possíveis duplicatas encontradas (${dups.length}):
      </div>
      <div style="display: grid; gap: 6px;">
        ${rowsHtml}
      </div>
    `;
  } catch (err) {
    container.innerHTML = '<div style="font-size: 12px; color: #b91c1c;">Erro ao carregar possíveis duplicatas.</div>';
  }
}

async function removeDuplicateCharacter(characterId, suggestionId, btnEl) {
  const ok = await Api.showConfirm({
    icon: '🗑️',
    title: 'Remover Duplicata',
    message: 'Remover este personagem do catálogo?',
    notice: 'Se estiver casado, o dono receberá a compensação padrão de denúncia.',
    noticeTone: 'danger',
    confirmText: 'Remover',
    cancelText: 'Cancelar',
    confirmClass: 'btn-danger',
  });
  if (!ok) {
    return;
  }
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Removendo...';
  }

  try {
    const res = await fetch(`/api/admin/characters/${encodeURIComponent(characterId)}/remove-duplicate`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ suggestionId }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      throw new Error(payload?.error?.message || 'Erro ao remover personagem.');
    }

    Api.showToast(payload.data?.message || 'Personagem removido com sucesso!', '✅');
    const row = document.getElementById(`dup-row-${suggestionId}-${characterId}`);
    if (row) {
      row.style.opacity = '0.55';
      if (btnEl) {
        btnEl.outerHTML = '<span style="font-size: 11px; font-weight: 800; color: #dc2626;">✅ Removido</span>';
      }
    }
  } catch (err) {
    Api.showToast(err.message || 'Erro ao remover personagem.', '❌');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = '<i class="fas fa-trash"></i> Remover este';
    }
  }
}

async function loadAdminPublicChat() {
  const box = document.getElementById('admin-public-chat-messages');
  if (!box) return;

  try {
    const res = await fetch('/api/admin/chat/public', { headers: { 'Authorization': `Bearer ${adminToken}` } });
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      box.innerHTML = '<div style="color: #b91c1c; font-size: 12px;">Erro ao carregar chat público.</div>';
      return;
    }

    const messages = payload.data?.messages || [];
    if (messages.length === 0) {
      box.innerHTML = '<div style="text-align: center; color: #64748b; font-size: 12px;">Nenhuma mensagem no chat público ainda.</div>';
      return;
    }

    const refs = payload.data || {};
    const bodyText = (m) => {
      const text = String(m.body || '').replace(/\[\[c:(\d{1,9})\]\]/g, (_, id) => {
        const c = refs.characters ? refs.characters[id] : null;
        return `@${c ? c.name : 'personagem'}`;
      });
      if (m.kind === 'LISTING') {
        const l = refs.listings ? refs.listings[m.listingId] : null;
        const label = `📌 Classificado: ${l ? l.character.name : 'indisponível'}`;
        return text ? `${text}\n${label}` : label;
      }
      return text;
    };
    box.innerHTML = messages.map((m) => {
      const authorName = m.author?.name || 'Jogador';
      const isAdmin = authorName.toLowerCase() === 'moothz';
      const authorHtml = isAdmin
        ? `<span style="color: #dc2626; font-weight: 800;">🛡️ ${escapeHtml(authorName)}</span>`
        : `<strong style="color: #0f172a;">${escapeHtml(authorName)}</strong>`;
      const time = m.createdAt ? new Date(m.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
      return `
        <div style="font-size: 13px; line-height: 1.4; padding: 6px 8px; background: #fff; border: 1px solid #e2e8f0; border-radius: 4px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 2px; gap: 8px;">
            <span>${authorHtml}</span>
            <span style="font-size: 11px; color: #94a3b8; display: inline-flex; align-items: center; gap: 8px;">
              ${time}
              <button type="button" class="admin-chat-del-btn" data-msg="${escapeHtml(m.id)}" title="Apagar mensagem" aria-label="Apagar mensagem" style="background: none; border: none; cursor: pointer; color: #94a3b8; padding: 0;"><i class="fas fa-trash"></i></button>
            </span>
          </div>
          <div style="color: #1e293b; word-break: break-word; white-space: pre-wrap;">${escapeHtml(bodyText(m))}</div>
        </div>
      `;
    }).join('');
    box.scrollTop = box.scrollHeight;
  } catch (err) {
    box.innerHTML = '<div style="color: #b91c1c; font-size: 12px;">Erro ao carregar chat público.</div>';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const refreshBtn = document.getElementById('admin-public-chat-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadAdminPublicChat());
  }

  const adminChatBox = document.getElementById('admin-public-chat-messages');
  if (adminChatBox) {
    adminChatBox.addEventListener('click', async (event) => {
      const btn = event.target.closest('.admin-chat-del-btn');
      if (!btn || btn.disabled) return;
      const ok = await Api.showConfirm({
        icon: '🗑️',
        title: 'Apagar Mensagem',
        message: 'Apagar esta mensagem do chat público?',
        confirmText: 'Apagar',
        cancelText: 'Cancelar',
        confirmClass: 'btn-danger',
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        const res = await fetch(`/api/admin/chat/public/messages/${encodeURIComponent(btn.dataset.msg)}`, {
          method: 'DELETE',
          headers: { 'Authorization': `Bearer ${adminToken}` },
        });
        const result = await res.json();
        if (!res.ok || !result.success) {
          throw new Error(result?.error?.message || 'Erro ao apagar mensagem.');
        }
        await loadAdminPublicChat();
      } catch (err) {
        btn.disabled = false;
        await Api.showAlert({ icon: '❌', title: 'Erro', message: err.message || 'Erro ao apagar mensagem.' });
      }
    });
  }

  const chatForm = document.getElementById('admin-public-chat-form');
  if (chatForm) {
    chatForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('admin-public-chat-input');
      const text = input?.value?.trim() || '';
      if (!text) return;

      input.disabled = true;
      try {
        const res = await fetch('/api/admin/chat/public', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        const payload = await res.json();
        if (!res.ok || !payload.success) {
          throw new Error(payload?.error?.message || 'Erro ao enviar mensagem.');
        }
        input.value = '';
        await loadAdminPublicChat();
      } catch (err) {
        Api.showToast(err.message || 'Erro ao enviar mensagem.', '❌');
      } finally {
        input.disabled = false;
        input.focus();
      }
    });
  }
});
