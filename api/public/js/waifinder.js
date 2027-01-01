// js/waifinder.js - Motor de Gestos, Áudio Web, Modo Olhando e Modo Rollando do Waifinder

const RARITY_MAP = {
  COMMON:    { label: 'Comum',    plural: 'Comuns',    color: '#94a3b8', bg: '#475569', class: 'rarity-common' },
  UNCOMMON:  { label: 'Incomum',  plural: 'Incomuns',  color: '#22c55e', bg: '#166534', class: 'rarity-uncommon' },
  RARE:      { label: 'Raro',     plural: 'Raros',     color: '#3b82f6', bg: '#1e40af', class: 'rarity-rare' },
  EPIC:      { label: 'Épico',    plural: 'Épicos',    color: '#a855f7', bg: '#6b21a8', class: 'rarity-epic' },
  LEGENDARY: { label: 'Lendário', plural: 'Lendários', color: '#eab308', bg: '#854d0e', class: 'rarity-legendary' },
  MYTHIC:    { label: '🔮 Mítico', plural: 'Míticos',  color: '#facc15', bg: 'linear-gradient(135deg, #581c87, #3b0764)', class: 'rarity-mythic' }
};

// Peso de raridade para ordenar o histórico: maior raridade primeiro (feedback #160).
const RARITY_WEIGHT = { COMMON: 0, UNCOMMON: 1, RARE: 2, EPIC: 3, LEGENDARY: 4, MYTHIC: 5 };

function rarityWeightOf(character) {
  const key = String((character && (character.baseRarity || character.rarity)) || 'COMMON').toUpperCase();
  return RARITY_WEIGHT[key] ?? RARITY_WEIGHT.COMMON;
}

// Rank Mudae do personagem: menor = mais popular. Nulo/ausente/invalido vira null (por ultimo no desempate).
function rankOf(character) {
  const rank = Number(character && character.rank);
  return Number.isFinite(rank) && rank > 0 ? rank : null;
}

function compareRankAsc(a, b) {
  const ra = rankOf(a);
  const rb = rankOf(b);
  if (ra === rb) return 0;
  if (ra === null) return 1;
  if (rb === null) return -1;
  return ra - rb;
}

// Presets de roll do botão 🎲 (feedback #117): o clique faz N rolls sequenciais.
const ROLL_PRESETS = [1, 3, 6, 9];
const ROLL_PRESET_STORAGE_KEY = 'waifinder_roll_preset';
const ROLL_PRESET_LONG_PRESS_MS = 1000;
const ROLL_PRESET_DOUBLE_TAP_MS = 350;
const ROLL_PRESET_TAP_DELAY_MS = 320;

// Sintetizador Web Audio API Retrô
const WaifinderAudio = {
  ctx: null,
  isMuted: false,

  init() {
    this.isMuted = localStorage.getItem('waifinder_muted') === 'true';
    this.updateMuteButton();
  },

  getContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    return this.ctx;
  },

  toggleMute() {
    this.isMuted = !this.isMuted;
    localStorage.setItem('waifinder_muted', String(this.isMuted));
    this.updateMuteButton();
    if (!this.isMuted) this.playPop();
  },

  updateMuteButton() {
    const btn = document.getElementById('btn-waifinder-mute');
    if (!btn) return;
    btn.innerHTML = this.isMuted
      ? '<i class="fas fa-volume-mute"></i>'
      : '<i class="fas fa-volume-up"></i>';
    btn.title = this.isMuted ? 'Desmutar efeitos' : 'Silenciar efeitos';
  },

  playTone(freq, duration, type = 'sine', gainVal = 0.08) {
    if (this.isMuted) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);

      gain.gain.setValueAtTime(gainVal, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (_) {}
  },

  playSwipe() {
    if (this.isMuted) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(260, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(80, ctx.currentTime + 0.12);

      gain.gain.setValueAtTime(0.09, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    } catch (_) {}
  },

  playLike() {
    if (this.isMuted) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.05);

        gain.gain.setValueAtTime(0.08, now + idx * 0.05);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.05 + 0.15);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + idx * 0.05);
        osc.stop(now + idx * 0.05 + 0.15);
      });
    } catch (_) {}
  },

  playMarry() {
    if (this.isMuted) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.06);
        gain.gain.setValueAtTime(0.1, now + idx * 0.06);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.06 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.06);
        osc.stop(now + idx * 0.06 + 0.28);
      });
    } catch (_) {}
  },

  playWishlist() {
    if (this.isMuted) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      [880, 1174.66, 1396.91].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.06);

        gain.gain.setValueAtTime(0.09, now + idx * 0.06);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.06 + 0.22);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + idx * 0.06);
        osc.stop(now + idx * 0.06 + 0.22);
      });
    } catch (_) {}
  },

  playError() {
    this.playTone(190, 0.18, 'sawtooth', 0.06);
  },

  playPop() {
    this.playTone(480, 0.06, 'sine', 0.06);
  }
};

// Estado da Aplicação
const Waifinder = {
  mode: 'LOOKING', // 'LOOKING' | 'ROLLING'
  cards: [],
  currentIndex: 0,
  isLoading: false,
  isRolling: false,
  isMarrying: false,
  seenIds: [],
  token: '',
  publicId: '',
  userData: null,
  rollsInfo: null,
  claimLockSeconds: 300,
  claimCooldownEndsAt: {},
  rollHistory: [],
  rollHistoryIndex: -1,
  batchMarrySelection: [],
  _batchMarrying: false,
  isHistoryOpen: false,
  isItemsOpen: false,
  _isItemActionBusy: false,
  _rollCountdownTimer: null,
  activeRoll: null,
  activePointerCard: null,
  isDragging: false,
  startX: 0,
  startY: 0,
  currentX: 0,
  currentY: 0,
  genderFilter: 'ALL',
  rollPreset: 1,
  _rollMenuOpen: false,
  _pendingRollTimer: null,
  _lastRollTapAt: 0,
  _longPressTimer: null,
  _longPressFired: false,
  dailyAvailable: false,
  dailyClaimInfo: null,
  isAutoClaimingDaily: false,
  // O backend garante um piso residual (WAIFINDER_ROLL_MIN_INTERVAL_MS, 150ms
  // por padrão) no finally de cada roll; um roll seguinte imediato pode cair
  // nesse lock e receber 429 ROLL_IN_PROGRESS (transitório, sem consumo). O
  // backoff fica acima do piso para o retry sair do lock, sem afrouxar o
  // anti-spam do mutex single-flight.
  ROLL_IN_PROGRESS_RETRY_DELAY_MS: 200,
  ROLL_IN_PROGRESS_MAX_RETRIES: 2,

  async init() {
    WaifinderAudio.init();
    this.initSession();
    this.genderFilter = localStorage.getItem('waifinder_gender') || 'ALL';
    this.rollPreset = this.loadRollPreset();
    this.updateGenderButton();
    this.updateModeUI();
    this.setupEventListeners();
    await this.fetchNextBatch();
  },

  initSession() {
    const params = new URLSearchParams(window.location.search);
    this.token = params.get('token') || '';
    this.publicId = params.get('publicId') || '';

    if (!this.token) {
      const savedToken = this.getCookie('waifu_session') || localStorage.getItem('waifu_session');
      if (savedToken) {
        this.token = savedToken;
      }
    }

    if (this.token && !this.publicId) {
      const savedPublicId =
        this.getCookie('waifu_user_public_id') ||
        this.getCookie('waifu_public_id') ||
        localStorage.getItem('waifu_user_public_id');
      if (savedPublicId) {
        this.publicId = savedPublicId;
      }
    }
  },

  getCookie(name) {
    const nameEQ = name + '=';
    const ca = document.cookie.split(';');
    for (let i = 0; i < ca.length; i++) {
      let c = ca[i];
      while (c.charAt(0) === ' ') c = c.substring(1, c.length);
      if (c.indexOf(nameEQ) === 0) return decodeURIComponent(c.substring(nameEQ.length, c.length));
    }
    return null;
  },

  setCookie(name, value, maxAgeSeconds = 31536000) {
    document.cookie = `${name}=${encodeURIComponent(value)}; max-age=${maxAgeSeconds}; path=/; SameSite=Lax`;
  },

  isAuthenticated() {
    return Boolean(this.token && this.userData);
  },

  hasOpenModal() {
    return Boolean(document.querySelector('.modal-overlay:not(.hidden)'));
  },

  setupEventListeners() {
    const themeBtn = document.getElementById('btn-waifinder-theme');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        document.body.classList.toggle('dark-mode');
        const isDark = document.body.classList.contains('dark-mode');
        localStorage.setItem('waifu_theme', isDark ? 'dark' : 'light');
        themeBtn.innerHTML = isDark ? '<i class="fas fa-sun"></i>' : '<i class="fas fa-moon"></i>';
        WaifinderAudio.playPop();
        if (this.rollsInfo) this.updateRollsDisplay(this.rollsInfo);
      });
    }

    const savedTheme = localStorage.getItem('waifu_theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (savedTheme === 'dark' || (!savedTheme && prefersDark)) {
      document.body.classList.add('dark-mode');
      if (themeBtn) themeBtn.innerHTML = '<i class="fas fa-sun"></i>';
    }

    this.setupLeaveGuard();

    document.getElementById('btn-waifinder-mute')?.addEventListener('click', () => WaifinderAudio.toggleMute());
    document.getElementById('btn-waifinder-mode')?.addEventListener('click', () => this.toggleMode());

    // Botão de Itens é um controle próprio (só em Rollando + autenticado);
    // o link de Harém sempre navega para /user/... — nunca troca de rótulo.
    document.getElementById('btn-waifinder-itens')?.addEventListener('click', () => {
      this.toggleItemsPanel();
    });

    // Fechar modais clicando fora
    document.querySelectorAll('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          this.closeModals();
        }
      });
    });

    // Botão de Ação Inferiores: Passar / Rolar (com presets x1/x3/x6/x9 em Rollando)
    this.setupRollButton();

    document.getElementById('btn-action-like')?.addEventListener('click', () => {
      if (this.mode === 'ROLLING') {
        this.performMarry();
      } else {
        this.swipeCard('right');
      }
    });

    document.getElementById('btn-action-wishlist')?.addEventListener('click', () => {
      if (this.mode === 'ROLLING') {
        this.toggleRollHistory();
      } else {
        this.handleWishlist();
      }
    });
    document.getElementById('btn-action-gender')?.addEventListener('click', () => this.toggleGenderFilter());

    // Atalhos de Teclado Desktop
    window.addEventListener('keydown', (e) => {
      if (document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;

      const key = e.key.toLowerCase();
      if (key === 'escape') {
        if (this.isItemsOpen) { this.closeItemsPanel(); return; }
        this.closeModals();
        return;
      }

      if (this.hasOpenModal()) return;

      if (this.mode === 'ROLLING') {
        // Modo Rollando: C = casar, R = roll, H/V = histórico de rolls livres (ignora A, D e W!)
        if (key === 'r') {
          e.preventDefault();
          this.performRollBatch('left');
        } else if (key === 'c') {
          e.preventDefault();
          this.performMarry();
        } else if (key === 'h' || key === 'v') {
          e.preventDefault();
          this.toggleRollHistory();
        } else if (key === 'g' || key === 's') {
          e.preventDefault();
          this.toggleGenderFilter();
        }
        return;
      }

      // Modo Olhando
      if (key === 'arrowleft' || key === 'a') {
        e.preventDefault();
        this.swipeCard('left');
      } else if (key === 'arrowright' || key === 'd') {
        e.preventDefault();
        this.swipeCard('right');
      } else if (key === 'w') {
        e.preventDefault();
        this.handleWishlist();
      } else if (key === 'g' || key === 's') {
        e.preventDefault();
        this.toggleGenderFilter();
      }
    });
  },

  loadRollPreset() {
    const parsed = Number(localStorage.getItem(ROLL_PRESET_STORAGE_KEY));
    return ROLL_PRESETS.includes(parsed) ? parsed : 1;
  },

  isCoarsePointer() {
    return Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  },

  getRollButtonWrap() {
    return document.getElementById('roll-button-wrap');
  },

  updateRollPresetUI() {
    const btn = document.getElementById('btn-action-pass');
    const wrap = this.getRollButtonWrap();
    if (btn && this.mode === 'ROLLING') {
      const badge = btn.querySelector('.roll-preset-badge');
      if (badge) badge.textContent = `${this.rollPreset}x`;
      btn.setAttribute('aria-expanded', this._rollMenuOpen ? 'true' : 'false');
      btn.title = `Fazer ${this.rollPreset} roll(s) (Atalho: R) — hover / toque duplo / segure para trocar`;
    }
    if (wrap) {
      wrap.classList.toggle('is-roll-dice', this.mode === 'ROLLING');
      wrap.classList.toggle('is-menu-open', this._rollMenuOpen && this.mode === 'ROLLING');
    }
    document.querySelectorAll('.roll-preset-option').forEach((opt) => {
      const active = Number(opt.getAttribute('data-roll-preset')) === this.rollPreset;
      opt.classList.toggle('is-active', active);
      opt.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  },

  openRollPresetMenu() {
    if (this.mode !== 'ROLLING') return;
    this._rollMenuOpen = true;
    this.updateRollPresetUI();
  },

  closeRollPresetMenu() {
    if (!this._rollMenuOpen) return;
    this._rollMenuOpen = false;
    this.updateRollPresetUI();
  },

  selectRollPreset(n) {
    const preset = Number(n);
    if (!ROLL_PRESETS.includes(preset)) return false;
    this.rollPreset = preset;
    try { localStorage.setItem(ROLL_PRESET_STORAGE_KEY, String(preset)); } catch (_) {}
    WaifinderAudio.playPop();
    this.closeRollPresetMenu();
    this.updateRollPresetUI();
    this.showToast(`🎲 Roll x${preset} selecionado!`, '🎲');
    return true;
  },

  // Quantidade real do próximo batch: preset limitado ao saldo conhecido.
  getEffectiveRollCount() {
    const avail = this.rollsInfo ? Number(this.rollsInfo.availableRolls) : null;
    if (avail !== null && Number.isFinite(avail)) return Math.max(0, Math.min(this.rollPreset, avail));
    return this.rollPreset;
  },

  setupRollButton() {
    const btn = document.getElementById('btn-action-pass');
    if (!btn) return;
    const clearLongPress = () => {
      if (this._longPressTimer) { clearTimeout(this._longPressTimer); this._longPressTimer = null; }
    };
    const cancelPendingRoll = () => {
      if (this._pendingRollTimer) { clearTimeout(this._pendingRollTimer); this._pendingRollTimer = null; }
    };

    btn.addEventListener('click', (e) => {
      if (this._longPressFired) { this._longPressFired = false; return; }
      if (this.mode !== 'ROLLING') { this.swipeCard('left'); return; }
      if (this.isCoarsePointer()) {
        // Toque simples rola (com atraso para distinguir do duplo toque);
        // segundo toque dentro da janela abre o menu em vez de rolar.
        const now = Date.now();
        if (now - this._lastRollTapAt < ROLL_PRESET_DOUBLE_TAP_MS) {
          cancelPendingRoll();
          this._lastRollTapAt = 0;
          this.openRollPresetMenu();
          return;
        }
        this._lastRollTapAt = now;
        cancelPendingRoll();
        this._pendingRollTimer = setTimeout(() => {
          this._pendingRollTimer = null;
          this.performRollBatch('left');
        }, ROLL_PRESET_TAP_DELAY_MS);
        return;
      }
      this.performRollBatch('left');
    });

    // Segurar por 1 segundo (mobile) sobe o menu; soltar antes cancela.
    btn.addEventListener('pointerdown', () => {
      if (this.mode !== 'ROLLING' || !this.isCoarsePointer()) return;
      clearLongPress();
      this._longPressTimer = setTimeout(() => {
        this._longPressTimer = null;
        this._longPressFired = true;
        cancelPendingRoll();
        this.openRollPresetMenu();
      }, ROLL_PRESET_LONG_PRESS_MS);
    });
    btn.addEventListener('pointerup', clearLongPress);
    btn.addEventListener('pointerleave', clearLongPress);
    btn.addEventListener('pointercancel', clearLongPress);

    document.querySelectorAll('.roll-preset-option').forEach((opt) => {
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectRollPreset(opt.getAttribute('data-roll-preset'));
      });
    });
    document.addEventListener('click', (e) => {
      if (this._rollMenuOpen && !e.target.closest('#roll-button-wrap')) this.closeRollPresetMenu();
    });
  },

  async performRollBatch(direction = 'left') {
    if (this.mode !== 'ROLLING' || this.isRolling) return false;
    if (this._rollMenuOpen) this.closeRollPresetMenu();
    const target = this.getEffectiveRollCount();
    if (target <= 0) {
      // Sem saldo conhecido: deixa o roll único exibir o estado de sem rolls.
      return this.performRealRoll(direction);
    }
    let done = 0;
    const batchStartedAt = Date.now();
    for (let i = 0; i < target; i++) {
      const ok = await this.performRealRoll(direction);
      if (!ok || this.mode !== 'ROLLING') break;
      done++;
      if (this.rollsInfo && Number(this.rollsInfo.availableRolls) <= 0) break;
    }
    if (done > 0) {
      const batchTotalMs = Date.now() - batchStartedAt;
      this.lastBatchTiming = {
        count: done,
        totalMs: batchTotalMs,
        avgMs: Math.round(batchTotalMs / done),
        lastRoll: this.lastRollTiming || null,
      };
    }
    return done > 0;
  },

  toggleMode() {
    if (!this.isAuthenticated()) {
      this.showAuthPrompt('Para ativar o modo Rollando, gastar seus rolls e casar no Waifinder, conecte sua conta!');
      return;
    }

    WaifinderAudio.playPop();

    if (this.mode === 'LOOKING') {
      const warned = this.getCookie('waifinder_roll_mode_warned') === '1';
      if (!warned) {
        document.getElementById('modal-roll-mode-intro')?.classList.remove('hidden');
        return;
      }
      this.enterRollingMode();
    } else {
      this.enterLookingMode();
    }
  },

  confirmRollModeIntro() {
    this.setCookie('waifinder_roll_mode_warned', '1', 365 * 86400);
    this.closeModals();
    this.enterRollingMode();
  },

  cancelRollModeIntro() {
    this.closeModals();
  },

  getRollHistoryStorageKey() {
    return `waifinder_roll_history_${this.publicId || 'user'}`;
  },

  pruneExpiredRollHistory() {
    const now = Date.now();
    const activeChar = this.activeRoll;
    const beforeLen = this.rollHistory.length;

    // Só expira por _expiresAtMs: um teto fixo (ex.: 30) apagaria ocorrências
    // ainda casáveis em lotes rápidos (vários x9 dentro da janela de 5 min).
    this.rollHistory = this.rollHistory
      .filter((entry) => entry && entry.character && entry.character.id && Number(entry._expiresAtMs) > now);

    if (activeChar) {
      const idx = this.rollHistory.indexOf(activeChar);
      this.rollHistoryIndex = idx !== -1 ? idx : this.rollHistory.length;
    } else {
      this.rollHistoryIndex = this.rollHistory.length;
    }

    return this.rollHistory.length !== beforeLen;
  },

  loadRollHistory() {
    if (!this.token) {
      this.rollHistory = [];
      this.rollHistoryIndex = -1;
      return;
    }
    try {
      const raw = localStorage.getItem(this.getRollHistoryStorageKey());
      if (!raw) {
        this.rollHistory = [];
        this.rollHistoryIndex = 0;
        return;
      }
      const parsed = JSON.parse(raw);
      this.rollHistory = Array.isArray(parsed) ? parsed : [];
      if (this.pruneExpiredRollHistory()) {
        this.saveRollHistory();
      }
    } catch (_) {
      this.rollHistory = [];
      this.rollHistoryIndex = 0;
    }
  },

  saveRollHistory() {
    if (!this.token) return;
    this.pruneExpiredRollHistory();
    try {
      localStorage.setItem(this.getRollHistoryStorageKey(), JSON.stringify(this.rollHistory));
    } catch (_) {}
  },

  getHistoryFilterCookieName() {
    const safeId = String(this.publicId || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
    return `waifinder_history_hide_on_cd_${safeId}`;
  },

  /** Filtro persistido em cookie do histórico: ocultar categorias (raridades) em cooldown de casamento. */
  getHistoryHideOnCd() {
    try {
      return this.getCookie(this.getHistoryFilterCookieName()) === '1';
    } catch (_) {
      return false;
    }
  },

  setHistoryHideOnCd(on) {
    try {
      this.setCookie(this.getHistoryFilterCookieName(), on ? '1' : '0', 365 * 86400);
    } catch (_) {}
  },

  /** A raridade tem cooldown de casamento ativo agora? */
  isRarityClaimCdActive(rarityKey) {
    const endsAt = this.claimCooldownEndsAt[String(rarityKey || '').toUpperCase()];
    return endsAt !== undefined && endsAt > Date.now();
  },

  /** O roll do histórico pertence a uma raridade com cooldown de casamento ativo? */
  entryHasClaimCd(entry) {
    const ch = (entry && entry.character) || {};
    return this.isRarityClaimCdActive(ch.baseRarity || ch.rarity || 'COMMON');
  },

  /** Rolls ainda livres para casar: maior raridade primeiro, rank ascendente (menor = mais popular) dentro da mesma raridade e expiração crescente como último critério. */
  getMarriableHistory() {
    const now = Date.now();
    return this.rollHistory
      .filter((entry) => {
        if (!entry || !entry.character || !entry.available) return false;
        if (entry.isMythic || entry.character.isMythic) return false;
        if (entry.instantMarriage || entry.marriedJustNow) return false;
        return Number(entry._expiresAtMs) > now;
      })
      .sort((a, b) =>
        rarityWeightOf(b.character) - rarityWeightOf(a.character)
        || compareRankAsc(a.character, b.character)
        || Number(a._expiresAtMs) - Number(b._expiresAtMs));
  },

  /** Quantos rolls ainda livres para casar a pessoa perderia saindo da página agora. */
  pendingRollsCount() {
    if (!this.isAuthenticated()) return 0;
    return this.getMarriableHistory().length;
  },

  /**
   * Avisa antes de fechar/atualizar a página com rolls pendentes (ainda livres para casar).
   * Links da própria página pedem confirmação com mensagem própria; fechar/atualizar usa o
   * diálogo nativo do navegador (que não aceita texto personalizado).
   */
  setupLeaveGuard() {
    this._leaveConfirmed = false;

    window.addEventListener('beforeunload', (e) => {
      if (this._leaveConfirmed || this.pendingRollsCount() <= 0) return;
      e.preventDefault();
      e.returnValue = '';
      return '';
    });

    document.addEventListener('click', (e) => {
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!link || e.defaultPrevented) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (link.target && link.target !== '_self') return;
      if (link.hasAttribute('download')) return;
      const href = link.getAttribute('href') || '';
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;

      const count = this.pendingRollsCount();
      if (count <= 0) return;

      e.preventDefault();
      const msg = count === 1
        ? 'Você tem 1 roll pendente que ainda pode casar. Se sair da página, ele será perdido.'
        : `Você tem ${count} rolls pendentes que ainda pode casar. Se sair da página, eles serão perdidos.`;
      Api.showConfirm({
        icon: '⚠️',
        title: 'Sair do Waifinder?',
        message: msg,
        confirmText: 'Sair mesmo assim',
        cancelText: 'Ficar',
        confirmClass: 'btn-danger',
      }).then((ok) => {
        if (ok) {
          this._leaveConfirmed = true;
          window.location.href = href;
        }
      });
    }, true);

    // Voltando pelo cache do navegador (bfcache), o aviso precisa valer de novo
    window.addEventListener('pageshow', () => { this._leaveConfirmed = false; });
  },

  canOpenRollHistory() {
    if (this.mode !== 'ROLLING' || this.isRolling || this.isMarrying) return false;
    return this.isHistoryOpen || this.getMarriableHistory().length > 0;
  },

  updateHistoryButton() {
    const btn = document.getElementById('btn-action-wishlist');
    if (!btn || this.mode !== 'ROLLING') return;
    if (this.isItemsOpen) {
      const html = '<i class="fas fa-times"></i> Fechar';
      if (btn.innerHTML !== html) btn.innerHTML = html;
      btn.disabled = false;
      btn.title = 'Fechar os itens';
      return;
    }
    const count = this.getMarriableHistory().length;
    const label = this.isHistoryOpen ? 'Fechar' : 'Histórico';
    const html = `<i class="fas ${this.isHistoryOpen ? 'fa-times' : 'fa-history'}"></i> ${label}${!this.isHistoryOpen && count > 0 ? ` <span class="waifinder-history-count">${count}</span>` : ''}`;
    if (btn.innerHTML !== html) btn.innerHTML = html;
    btn.disabled = !this.canOpenRollHistory();
    btn.title = this.isHistoryOpen
      ? 'Fechar o histórico (Atalho: H)'
      : (count > 0
        ? `Ver os ${count} roll(s) que ainda dá para casar (Atalho: H)`
        : 'Nenhum roll livre para casar dentro do tempo');
  },

  toggleRollHistory() {
    if (this.mode !== 'ROLLING' || this.isRolling || this.isMarrying) return;
    if (this.isItemsOpen) {
      this.closeItemsPanel();
      return;
    }
    if (this.isHistoryOpen) {
      this.closeRollHistory();
      return;
    }
    const list = this.getMarriableHistory();
    if (list.length === 0) {
      WaifinderAudio.playError();
      this.showToast('Nenhum roll livre para casar dentro do tempo.', '⏳');
      this.saveRollHistory();
      this.updateModeUI();
      return;
    }
    WaifinderAudio.playPop();
    this.openRollHistory();
  },

  openRollHistory() {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;
    this.resetFloatingStamps();
    this.isHistoryOpen = true;

    const cardEl = deckEl.querySelector('.waifinder-card.card-layer-0');
    const show = () => {
      if (!this.isHistoryOpen) return;
      this.activePointerCard = null;
      this.renderRollHistoryList();
      this.updateModeUI();
    };
    if (cardEl) {
      // O card atual "vira" e do verso surge a lista
      cardEl.classList.add('is-flipping-out');
      setTimeout(show, 200);
    } else {
      show();
    }
  },

  closeRollHistory() {
    this.isHistoryOpen = false;
    WaifinderAudio.playPop();
    if (this.activeRoll) {
      this.renderRolledCard(this.activeRoll, { isFlipIn: true });
    } else {
      this.renderRollingReadyState();
    }
    this.updateModeUI();
  },

  updateHaremLinkButton() {
    const link = document.getElementById('waifinder-harem-link');
    if (link) {
      // Harém é sempre o link de navegação — nunca vira "Itens".
      if (this.userData?.publicId) {
        link.href = `/user/${this.userData.publicId}${this.token ? `?token=${encodeURIComponent(this.token)}` : ''}`;
      }
      link.innerHTML = '💍 Harém';
      link.title = 'Voltar ao Meu Harém';
      link.setAttribute('aria-label', 'Meu Harém');
      link.classList.toggle('hidden', !this.userData?.publicId);
    }
    const itensBtn = document.getElementById('btn-waifinder-itens');
    if (itensBtn) {
      // Itens só existe em Rollando, autenticado; oculto em Olhando.
      itensBtn.classList.toggle('hidden', !(this.mode === 'ROLLING' && this.isAuthenticated()));
    }
  },

  toggleItemsPanel() {
    if (this.mode !== 'ROLLING') return;
    if (this.isRolling || this.isMarrying) {
      this.showToast('Aguarde o roll/casamento terminar para abrir seus itens.', '⏳');
      return;
    }
    if (!this.isAuthenticated()) {
      this.showAuthPrompt('Conecte sua conta para usar seus consumíveis!');
      return;
    }
    if (this.isItemsOpen) {
      this.closeItemsPanel();
      return;
    }
    if (this.isHistoryOpen) this.closeRollHistory();
    WaifinderAudio.playPop();
    this.openItemsPanel();
  },

  openItemsPanel() {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;
    this.resetFloatingStamps();
    this.isItemsOpen = true;

    const cardEl = deckEl.querySelector('.waifinder-card.card-layer-0');
    const show = () => {
      if (!this.isItemsOpen) return;
      this.activePointerCard = null;
      this.renderItemsPanel();
      this.updateModeUI();
    };
    if (cardEl) {
      cardEl.classList.add('is-flipping-out');
      setTimeout(show, 200);
    } else {
      show();
    }
  },

  closeItemsPanel() {
    this.isItemsOpen = false;
    WaifinderAudio.playPop();
    if (this.activeRoll) {
      this.renderRolledCard(this.activeRoll, { isFlipIn: true });
    } else {
      this.renderRollingReadyState();
    }
    this.updateModeUI();
  },

  async renderItemsPanel() {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;
    const panelHtml = (inner) => `
      <div class="waifinder-history-panel waifinder-items-panel is-flipping-in">
        <div class="waifinder-history-header">
          <span><i class="fas fa-box-open"></i> Itens</span>
          <small>Consumíveis de rolagem</small>
        </div>
        <div class="waifinder-history-list">${inner}</div>
      </div>`;
    deckEl.innerHTML = panelHtml('<div class="waifinder-history-empty"><div class="waifinder-history-empty-icon">🎒</div><p>Carregando seus consumíveis...</p></div>');

    try {
      const res = await fetch(`/api/web/shop?token=${encodeURIComponent(this.token)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error?.message || 'Erro ao carregar itens.');
      if (!this.isItemsOpen) return;

      const wanted = ['dice_pack', 'sands_of_time'];
      const items = (json.data?.items || [])
        .filter((it) => it.category === 'CONSUMABLE' && wanted.includes(it.id))
        .sort((a, b) => wanted.indexOf(a.id) - wanted.indexOf(b.id));

      if (items.length === 0) {
        deckEl.innerHTML = panelHtml('<div class="waifinder-history-empty"><div class="waifinder-history-empty-icon">🎒</div><p>Nenhum consumível de rolagem disponível no momento.</p></div>');
        return;
      }

      const kakera = json.data?.userKakera;
      const rows = items.map((item) => {
        const owned = Number(item.ownedQuantity) || 0;
        const exhausted = item.remainingThisWeek !== null && item.remainingThisWeek !== undefined && item.remainingThisWeek <= 0;
        const inventoryFull = item.maxOwned !== null && item.maxOwned !== undefined && owned >= item.maxOwned;
        const inCooldown = Number(item.cooldownRemainingSeconds) > 0;
        const canAfford = kakera === null || kakera === undefined || kakera >= item.price;
        let action;
        if (owned > 0) {
          action = `<button type="button" class="waifinder-item-action" data-use-id="${Api.escapeHtml(item.id)}" ${inCooldown ? 'disabled' : ''}>${inCooldown ? `⏱️ ${item.cooldownRemainingSeconds}s` : '✨ Usar'}</button>`;
        } else {
          const disabled = exhausted || inventoryFull || !canAfford;
          const label = exhausted ? '⏳ Limite semanal' : inventoryFull ? '🎒 Inventário cheio' : !canAfford ? '💸 Saldo insuficiente' : `🛒 Comprar • ${Number(item.price).toLocaleString('pt-BR')} Z`;
          action = `<button type="button" class="waifinder-item-action" data-buy-id="${Api.escapeHtml(item.id)}" ${disabled ? 'disabled' : ''}>${label}</button>`;
        }
        return `
          <div class="waifinder-history-row waifinder-item-row" style="--rarity-color:#f59e0b;">
            <img class="waifinder-history-img" src="${Api.escapeHtml(item.imageUrl || '/assets/shop/dice_pack.png')}" alt="${Api.escapeHtml(item.name)}" loading="lazy" draggable="false" onerror="window.handleImgError(this)">
            <span class="waifinder-history-info">
              <span class="waifinder-history-name">${Api.escapeHtml(item.name)}</span>
              <span class="waifinder-history-meta">
                <span>🎒 ${owned}${item.maxOwned !== null && item.maxOwned !== undefined ? `/${item.maxOwned}` : ''}</span>
                ${item.weeklyLimit !== null && item.weeklyLimit !== undefined ? `<span>Semana: ${item.weeklyPurchased}/${item.weeklyLimit}</span>` : ''}
                ${owned === 0 ? `<span>${Number(item.price).toLocaleString('pt-BR')} Z</span>` : ''}
              </span>
            </span>
            ${action}
          </div>`;
      }).join('');

      deckEl.innerHTML = panelHtml(rows);
      deckEl.querySelectorAll('[data-use-id]').forEach((btn) => {
        btn.addEventListener('click', () => this.useConsumableItem(btn.getAttribute('data-use-id')));
      });
      deckEl.querySelectorAll('[data-buy-id]').forEach((btn) => {
        btn.addEventListener('click', () => this.buyConsumableItem(btn.getAttribute('data-buy-id')));
      });
    } catch (err) {
      console.error('Erro ao carregar painel de itens:', err);
      if (this.isItemsOpen) {
        deckEl.innerHTML = panelHtml(`<div class="waifinder-history-empty"><div class="waifinder-history-empty-icon">❌</div><p>${Api.escapeHtml(err.message || 'Erro ao carregar itens.')}</p></div>`);
      }
    }
  },

  async useConsumableItem(itemId) {
    if (this._isItemActionBusy) return;
    this._isItemActionBusy = true;
    const deckEl = document.getElementById('waifinder-deck');
    deckEl?.querySelectorAll('.waifinder-item-action').forEach((b) => { b.disabled = true; });
    try {
      const res = await fetch('/api/web/user/inventory/use', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: this.token, itemId }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error?.message || 'Não foi possível usar o item.');
      this.showToast(json.data?.message || 'Item utilizado com sucesso!', '✨');
      await Promise.all([
        this.isItemsOpen ? this.renderItemsPanel() : Promise.resolve(),
        this.fetchNextBatch(),
      ]);
    } catch (err) {
      this.showToast(err.message || 'Erro ao usar item.', '❌');
      if (this.isItemsOpen) await this.renderItemsPanel();
    } finally {
      this._isItemActionBusy = false;
    }
  },

  async buyConsumableItem(itemId) {
    if (this._isItemActionBusy) return;
    this._isItemActionBusy = true;
    const deckEl = document.getElementById('waifinder-deck');
    deckEl?.querySelectorAll('.waifinder-item-action').forEach((b) => { b.disabled = true; });
    try {
      const res = await fetch('/api/web/shop/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: this.token, itemId, quantity: 1 }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error?.message || 'Não foi possível concluir a compra.');
      this.showToast('✅ Compra concluída! Use o item aqui mesmo.', '🛒');
      if (this.isItemsOpen) await this.renderItemsPanel();
    } catch (err) {
      this.showToast(err.message || 'Erro ao comprar item.', '❌');
      if (this.isItemsOpen) await this.renderItemsPanel();
    } finally {
      this._isItemActionBusy = false;
    }
  },

  historyRemainingText(entry) {
    const remSecs = Math.max(0, Math.ceil((Number(entry._expiresAtMs) - Date.now()) / 1000));
    return `${Math.floor(remSecs / 60)}:${String(remSecs % 60).padStart(2, '0')}`;
  },

  // Âncora de rolagem da lista do histórico: primeira linha visível e seu
  // deslocamento em relação ao topo do container. Preservar só o scrollTop
  // numérico deslocaria a vista quando linhas acima são removidas (expiram);
  // a âncora mantém a mesma linha no mesmo lugar visual.
  captureHistoryScrollAnchor(listEl) {
    if (!listEl || !(listEl.scrollTop > 0)) return null;
    const anchor = { scrollTop: listEl.scrollTop, index: 0, offset: 0, hasRects: false, charId: null, occurrence: 0 };
    if (typeof listEl.querySelectorAll !== 'function' || typeof listEl.getBoundingClientRect !== 'function') return anchor;
    const rows = Array.from(listEl.querySelectorAll('.waifinder-history-row') || []);
    if (!rows.length || typeof rows[0].getBoundingClientRect !== 'function') return anchor;
    const listTop = listEl.getBoundingClientRect().top;
    for (let i = 0; i < rows.length; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (rect && rect.bottom > listTop) {
        anchor.hasRects = true;
        anchor.index = i;
        anchor.offset = rect.top - listTop;
        if (typeof rows[i].getAttribute === 'function') {
          anchor.charId = rows[i].getAttribute('data-char-id');
          anchor.occurrence = rows.slice(0, i).filter((r) => typeof r.getAttribute === 'function' && r.getAttribute('data-char-id') === anchor.charId).length;
        }
        break;
      }
    }
    return anchor;
  },

  applyHistoryScrollAnchor(listEl, anchor) {
    if (!listEl || !anchor) return;
    const maxScroll = typeof listEl.scrollHeight === 'number' && typeof listEl.clientHeight === 'number'
      ? Math.max(0, listEl.scrollHeight - listEl.clientHeight)
      : anchor.scrollTop;
    if (anchor.hasRects && typeof listEl.querySelectorAll === 'function' && typeof listEl.getBoundingClientRect === 'function') {
      const rows = Array.from(listEl.querySelectorAll('.waifinder-history-row') || []);
      let rowEl = null;
      if (anchor.charId != null) {
        const matches = rows.filter((r) => typeof r.getAttribute === 'function' && r.getAttribute('data-char-id') === anchor.charId);
        rowEl = matches[Math.min(anchor.occurrence, matches.length - 1)] || null;
      }
      if (!rowEl) rowEl = rows.length ? rows[Math.min(anchor.index, rows.length - 1)] : null;
      if (rowEl && typeof rowEl.getBoundingClientRect === 'function') {
        const delta = rowEl.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
        listEl.scrollTop = Math.min(maxScroll, Math.max(0, listEl.scrollTop + (delta - anchor.offset)));
        return;
      }
    }
    listEl.scrollTop = Math.min(anchor.scrollTop, maxScroll);
  },


  historyEntryRarityKey(entry) {
    const ch = (entry && entry.character) || {};
    return String(ch.baseRarity || ch.rarity || 'COMMON').toUpperCase();
  },

  /** Seleção de casamento em massa, filtrada a ocorrências ainda casáveis. */
  getBatchMarrySelection() {
    const marriable = this.getMarriableHistory();
    this.batchMarrySelection = (this.batchMarrySelection || []).filter((entry) => marriable.includes(entry));
    return this.batchMarrySelection;
  },

  clearBatchMarrySelection() {
    this.batchMarrySelection = [];
  },

  /** Raridades já com um personagem selecionado (invariante: 1 por raridade). */
  batchMarrySelectedRarities() {
    return new Set(this.getBatchMarrySelection().map((entry) => this.historyEntryRarityKey(entry)));
  },

  toggleBatchMarrySelection(entry, checked) {
    if (!entry || !entry.character) return false;
    const selection = this.getBatchMarrySelection();
    const idx = selection.indexOf(entry);
    if (checked) {
      if (idx !== -1) return true;
      const rarityKey = this.historyEntryRarityKey(entry);
      if ([...selection].some((e) => this.historyEntryRarityKey(e) === rarityKey)) return false;
      if (this.entryHasClaimCd(entry)) return false;
      this.batchMarrySelection = [...selection, entry];
    } else if (idx !== -1) {
      this.batchMarrySelection = selection.filter((e) => e !== entry);
    }
    this.renderRollHistoryList({ animate: false });
    return true;
  },

  /** Valida a seleção atual para execução: só casáveis, no máximo 1 por raridade. */
  validateBatchMarrySelection() {
    const selection = this.getBatchMarrySelection();
    const seenRarities = new Set();
    for (const entry of selection) {
      const rarityKey = this.historyEntryRarityKey(entry);
      if (seenRarities.has(rarityKey)) return null;
      seenRarities.add(rarityKey);
    }
    return selection.length ? selection : null;
  },

  openBatchMarryPreview() {
    const selection = this.validateBatchMarrySelection();
    if (!selection) {
      this.showToast('Selecione ao menos um personagem para casar.', 'ℹ️');
      return false;
    }
    const body = document.getElementById('waifinder-batch-marry-modal-body');
    const footer = document.getElementById('waifinder-batch-marry-modal-footer');
    const modal = document.getElementById('modal-waifinder-batch-marry');
    if (!body || !modal) return false;
    const rows = selection.map((entry) => {
      const ch = entry.character || {};
      const rarityKey = this.historyEntryRarityKey(entry);
      const rarity = RARITY_MAP[rarityKey] || RARITY_MAP.COMMON;
      const cd = this.claimCooldownText(rarityKey);
      return `<div class="waifinder-batch-preview-row">
        <span class="waifinder-batch-preview-name">${Api.escapeHtml(ch.name || 'Personagem')}</span>
        <span class="waifinder-batch-preview-meta"><span style="color:${rarity.color};font-weight:800;">${rarity.label}</span>${cd ? ` · 💍 ${Api.escapeHtml(cd)}` : ''} · ⏳ ${this.historyRemainingText(entry)}</span>
      </div>`;
    }).join('');
    body.innerHTML = `<p style="margin:0 0 10px;font-size:13px;">Confirme os <b>${selection.length}</b> casamento(s) abaixo (máximo 1 por raridade). O casamento é irreversível.</p>${rows}`;
    if (footer) {
      footer.innerHTML = `
        <button type="button" class="btn-retro btn-sm" id="waifinder-batch-marry-cancel">Cancelar</button>
        <button type="button" class="btn-retro btn-sm btn-gold" id="waifinder-batch-marry-confirm">💍 Confirmar casamentos</button>`;
      const cancelBtn = document.getElementById('waifinder-batch-marry-cancel');
      if (cancelBtn) cancelBtn.addEventListener('click', () => this.closeModals());
      const confirmBtn = document.getElementById('waifinder-batch-marry-confirm');
      if (confirmBtn) confirmBtn.addEventListener('click', () => this.executeBatchMarry());
    }
    modal.classList.remove('hidden');
    return true;
  },

  showBatchMarrySummary(results) {
    const body = document.getElementById('waifinder-batch-marry-modal-body');
    const footer = document.getElementById('waifinder-batch-marry-modal-footer');
    const modal = document.getElementById('modal-waifinder-batch-marry');
    if (!body || !modal) return;
    const ok = results.filter((r) => r.ok);
    const failed = results.filter((r) => !r.ok);
    const lines = results.map((r) => `<div class="waifinder-batch-preview-row">
      <span class="waifinder-batch-preview-name">${Api.escapeHtml(r.name || 'Personagem')}</span>
      <span class="waifinder-batch-preview-meta">${r.ok ? '✅ Casado' : `❌ ${Api.escapeHtml(r.error || 'Falha ao casar')}`}</span>
    </div>`).join('');
    body.innerHTML = `<p style="margin:0 0 10px;font-size:13px;"><b>${ok.length}</b> casado(s)${failed.length ? `, <b>${failed.length}</b> falha(s)` : ''}.</p>${lines}`;
    if (footer) {
      footer.innerHTML = `<button type="button" class="btn-retro btn-sm" id="waifinder-batch-marry-close">Fechar</button>`;
      const closeBtn = document.getElementById('waifinder-batch-marry-close');
      if (closeBtn) closeBtn.addEventListener('click', () => this.closeModals());
    }
    modal.classList.remove('hidden');
  },

  async executeBatchMarry() {
    if (this._batchMarrying || this.isMarrying) return false;
    const selection = this.validateBatchMarrySelection();
    if (!selection) {
      this.showToast('Selecione ao menos um personagem para casar.', 'ℹ️');
      return false;
    }
    this._batchMarrying = true;
    this.closeModals();
    const results = [];
    try {
      for (const entry of selection) {
        const ch = entry.character || {};
        try {
          const publicId = this.publicId || 'token-session';
          const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/waifinder/marry`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: this.token, characterId: ch.id }),
          });
          const data = await res.json();
          if (res.status === 401) {
            this.token = '';
            this.userData = null;
            results.push({ name: ch.name, ok: false, error: 'Sessão expirada' });
            for (const rest of selection.slice(selection.indexOf(entry) + 1)) {
              results.push({ name: rest.character?.name, ok: false, error: 'Sessão expirada' });
            }
            break;
          }
          if (!res.ok || !data.success) {
            const err = data.error || {};
            const targetCharId = String(ch.id ?? '');
            if (err.code === 'CHARACTER_ALREADY_CLAIMED') {
              for (const e of this.rollHistory) if (String(e?.character?.id ?? '') === targetCharId) e.available = false;
            } else if (err.code === 'LOCK_EXPIRED') {
              for (const e of this.rollHistory) if (String(e?.character?.id ?? '') === targetCharId) e._expiresAtMs = Date.now();
            } else if (err.code === 'CLAIM_COOLDOWN_ACTIVE') {
              this.setClaimCooldown(err.rarity, err.remainingSeconds);
            }
            results.push({ name: ch.name, ok: false, error: err.message || 'Não foi possível casar.' });
            continue;
          }
          const nextClaimCount = (Number(ch.claimCount) || 0) + 1;
          const ownerObj = { name: this.userData?.name || 'Você' };
          for (const e of this.rollHistory) {
            if (String(e?.character?.id ?? '') === String(ch.id ?? '')) {
              e.available = false; e.isOwner = true; e.marriedJustNow = true; e.owner = ownerObj;
              if (e.character) e.character.claimCount = nextClaimCount;
            }
          }
          if (this.activeRoll && String(this.activeRoll.character?.id ?? '') === String(ch.id ?? '')) {
            this.activeRoll.available = false;
            this.activeRoll.isOwner = true;
            this.activeRoll.marriedJustNow = true;
            this.activeRoll.owner = ownerObj;
            if (this.activeRoll.character) this.activeRoll.character.claimCount = nextClaimCount;
          }
          if (data.data?.rarityCooldown) this.setClaimCooldown(data.data.rarityCooldown.rarity, data.data.rarityCooldown.cooldownSeconds);
          results.push({ name: ch.name, ok: true });
        } catch (_) {
          results.push({ name: ch.name, ok: false, error: 'Erro de comunicação com o servidor.' });
        }
      }
    } finally {
      this._batchMarrying = false;
      this.clearBatchMarrySelection();
      this.saveRollHistory();
      if (this.isHistoryOpen) this.renderRollHistoryList({ animate: false });
      this.updateModeUI();
    }
    this.showBatchMarrySummary(results);
    return true;
  },

  renderRollHistoryList({ animate = true } = {}) {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;
    const all = this.getMarriableHistory();
    if (all.length === 0) {
      this.isHistoryOpen = false;
      if (this.activeRoll) this.renderRolledCard(this.activeRoll);
      else this.renderRollingReadyState();
      this.updateModeUI();
      return;
    }

    const hideOnCd = this.getHistoryHideOnCd();
    const list = hideOnCd ? all.filter((entry) => !this.entryHasClaimCd(entry)) : all;

    const selectedEntries = this.getBatchMarrySelection();
    const selectedRarities = new Set(selectedEntries.map((entry) => this.historyEntryRarityKey(entry)));
    const rows = list.map((entry) => {
      const ch = entry.character;
      const rarityKey = this.historyEntryRarityKey(entry);
      const rarity = RARITY_MAP[rarityKey] || RARITY_MAP.COMMON;
      const img = this.formatCardImg((ch.imageUrls && ch.imageUrls[0]) || ch.imageUrl || '', ch.id);
      const cd = this.claimCooldownText(rarityKey);
      const isCurrent = this.activeRoll && this.activeRoll.character?.id === ch.id;
      const isWishlist = Boolean(entry.isWishlist || ch.isWishlisted);
      const rank = rankOf(ch);
      const isSelected = selectedEntries.includes(entry);
      const inCd = this.entryHasClaimCd(entry);
      const blockedByRarity = !isSelected && selectedRarities.has(rarityKey);
      const isDisabled = inCd || blockedByRarity;
      const highlightClass = rarityKey === 'EPIC' ? ' is-epic' : rarityKey === 'LEGENDARY' ? ' is-legendary' : '';
      return `
        <div role="button" tabindex="0" class="waifinder-history-row ${isCurrent ? 'is-current' : ''}${highlightClass}${isWishlist ? ' is-wishlist' : ''}${isSelected ? ' is-selected' : ''}${isDisabled ? ' is-batch-disabled' : ''}" data-char-id="${Api.escapeHtml(String(ch.id))}" style="--rarity-color:${rarity.color};">
          <input type="checkbox" class="waifinder-history-batch-checkbox" ${isSelected ? 'checked' : ''} ${isDisabled ? 'disabled' : ''} aria-label="Selecionar ${Api.escapeHtml(ch.name)} para casar em massa" title="${inCd ? 'Esta raridade está em cooldown de casamento' : blockedByRarity ? 'Já há um personagem desta raridade selecionado' : 'Selecionar para casar em massa'}">
          <img class="waifinder-history-img" src="${Api.escapeHtml(img)}" alt="${Api.escapeHtml(ch.name)}" loading="lazy" draggable="false" onerror="window.handleImgError(this)">
          <span class="waifinder-history-info">
            <span class="waifinder-history-name">${Api.escapeHtml(ch.name)}</span>
            <span class="waifinder-history-meta">
              <span class="waifinder-history-rarity" style="color:${rarity.color};">${rarity.label}</span>
              ${cd ? `<span class="waifinder-history-cd" title="Cooldown de casamento desta raridade">💍 <span class="waifinder-rarity-cd" data-rarity="${rarityKey}">${cd}</span></span>` : ''}
            </span>
            ${(rank || isWishlist) ? `<span class="waifinder-history-badges">
              ${rank ? `<span class="waifinder-history-rank" title="Rank Mudae (menor é mais popular)">#${rank}</span>` : ''}
              ${isWishlist ? '<span class="waifinder-history-wishlist" title="Este personagem está na sua wishlist">🌟 wishlist</span>' : ''}
            </span>` : ''}
          </span>
          <span class="waifinder-history-timer" data-expires-at="${Number(entry._expiresAtMs)}" title="Tempo restante para casar">⏳ ${this.historyRemainingText(entry)}</span>
        </div>
      `;
    }).join('');

    const listHtml = list.length > 0
      ? `<div class="waifinder-history-list">${rows}</div>`
      : `<div class="waifinder-history-empty">
          <div class="waifinder-history-empty-icon">⏳</div>
          <p>Todas as categorias desta lista estão <b>em cooldown</b> de casamento no momento.</p>
          <small>Desmarque o filtro acima para vê-las mesmo assim.</small>
        </div>`;

    const scrollAnchor = typeof deckEl.querySelector === 'function'
      ? this.captureHistoryScrollAnchor(deckEl.querySelector('.waifinder-history-list'))
      : null;

    deckEl.innerHTML = `
      <div class="waifinder-history-panel${animate ? ' is-flipping-in' : ''}">
        <div class="waifinder-history-header">
          <span><i class="fas fa-history"></i> Rolls livres para casar</span>
          <small>Toque em um para abrir</small>
        </div>
        <label class="waifinder-history-filter" title="Esconde os rolls das categorias (raridades) em que você está em cooldown de casamento, mostrando apenas as que pode casar agora.">
          <input type="checkbox" id="waifinder-history-hide-on-cd" ${hideOnCd ? 'checked' : ''}>
          <span>Ocultar categorias em cooldown</span>
        </label>
        ${listHtml}
        ${selectedEntries.length ? `<div class="waifinder-history-batch-bar">
          <button type="button" class="btn-retro btn-sm btn-gold" id="waifinder-batch-marry-btn">💍 Casar c/ todos (${selectedEntries.length})</button>
        </div>` : ''}
      </div>
    `;

    deckEl.querySelectorAll('.waifinder-history-row').forEach((rowEl, rowIndex) => {
      rowEl.addEventListener('click', (e) => {
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('.waifinder-history-batch-checkbox')) return;
        this.openHistoryEntry(rowEl.getAttribute('data-char-id'));
      });
      rowEl.addEventListener('keydown', (e) => {
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('.waifinder-history-batch-checkbox')) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.openHistoryEntry(rowEl.getAttribute('data-char-id')); }
      });
      const entry = list[rowIndex];
      const cb = typeof rowEl.querySelector === 'function' ? rowEl.querySelector('.waifinder-history-batch-checkbox') : null;
      if (cb && entry) cb.addEventListener('change', () => this.toggleBatchMarrySelection(entry, Boolean(cb.checked)));
    });
    const batchBtn = document.getElementById('waifinder-batch-marry-btn');
    if (batchBtn) batchBtn.addEventListener('click', () => this.openBatchMarryPreview());
    const filterEl = document.getElementById('waifinder-history-hide-on-cd');
    if (filterEl) {
      filterEl.addEventListener('change', () => {
        this.setHistoryHideOnCd(filterEl.checked);
        WaifinderAudio.playPop();
        this.renderRollHistoryList({ animate: false });
      });
    }
    if (scrollAnchor && typeof deckEl.querySelector === 'function') {
      this.applyHistoryScrollAnchor(deckEl.querySelector('.waifinder-history-list'), scrollAnchor);
    }
  },

  openHistoryEntry(charId) {
    // Ocorrência válida MAIS RECENTE: com o mesmo personagem repetido no
    // lote, a primeira ocorrência pode já ter expirado enquanto a última
    // ainda está dentro da janela.
    let idx = -1;
    for (let i = this.rollHistory.length - 1; i >= 0; i--) {
      const entry = this.rollHistory[i];
      if (String(entry?.character?.id) === String(charId) && Number(entry._expiresAtMs) > Date.now()) {
        idx = i;
        break;
      }
    }
    const entry = idx !== -1 ? this.rollHistory[idx] : null;
    if (!entry) {
      WaifinderAudio.playError();
      this.showToast('O tempo para casar com este personagem acabou.', '⌛');
      this.renderRollHistoryList({ animate: false });
      return;
    }
    WaifinderAudio.playPop();
    this.isHistoryOpen = false;
    this.rollHistoryIndex = idx;
    this.activeRoll = entry;
    this.renderRolledCard(entry, { isFlipIn: true });
    this.updateModeUI();
  },

  /** Atualiza os timers da lista do histórico e re-renderiza se algum roll expirou ou saiu de cooldown. */
  tickRollHistoryList(historyChanged = false) {
    if (!this.isHistoryOpen) return;
    let needsRerender = Boolean(historyChanged);
    document.querySelectorAll('.waifinder-history-timer[data-expires-at]').forEach((el) => {
      const expMs = Number(el.getAttribute('data-expires-at')) || 0;
      if (expMs <= Date.now()) needsRerender = true;
      else el.textContent = `⏳ ${this.historyRemainingText({ _expiresAtMs: expMs })}`;
    });
    if (!needsRerender && this.getHistoryHideOnCd()) {
      const expectedCount = this.getMarriableHistory().filter((entry) => !this.entryHasClaimCd(entry)).length;
      const renderedCount = document.querySelectorAll('.waifinder-history-panel .waifinder-history-row').length;
      if (expectedCount !== renderedCount) {
        needsRerender = true;
      }
    }
    if (needsRerender) this.renderRollHistoryList({ animate: false });
  },

  startRollCountdownTimer() {
    this.stopRollCountdownTimer();
    this._rollCountdownTimer = setInterval(() => {
      if (this.mode !== 'ROLLING') {
        this.stopRollCountdownTimer();
        return;
      }

      const bannerEl = document.querySelector('.waifinder-roll-status-banner[data-roll-expires-at]');
      if (bannerEl) {
        const expMs = Number(bannerEl.getAttribute('data-roll-expires-at')) || 0;
        const remSecs = Math.max(0, Math.ceil((expMs - Date.now()) / 1000));
        if (remSecs > 0) {
          const mins = Math.floor(remSecs / 60);
          const secs = String(remSecs % 60).padStart(2, '0');
          bannerEl.className = 'waifinder-roll-status-banner is-timer';
          bannerEl.textContent = `⏳ Livre para casar • ${mins}:${secs}`;
        } else {
          bannerEl.className = 'waifinder-roll-status-banner is-expired';
          bannerEl.textContent = '⌛ Tempo para casar expirado';
        }
      }

      const btnLike = document.getElementById('btn-action-like');
      if (btnLike) btnLike.disabled = !this.canMarryCurrentRoll();

      document.querySelectorAll('.waifinder-rarity-cd[data-rarity]').forEach((el) => {
        el.textContent = this.claimCooldownText(el.getAttribute('data-rarity'));
      });

      const changed = this.pruneExpiredRollHistory();
      if (changed) {
        this.saveRollHistory();
      }
      this.tickRollHistoryList(changed);
      this.updateHistoryButton();
    }, 1000);
  },

  stopRollCountdownTimer() {
    if (this._rollCountdownTimer) {
      clearInterval(this._rollCountdownTimer);
      this._rollCountdownTimer = null;
    }
  },

  enterRollingMode() {
    this.mode = 'ROLLING';
    this.isHistoryOpen = false;
    this.isItemsOpen = false;
    this.activeRoll = null;
    this.activePointerCard = null;
    this.loadRollHistory();
    this.rollHistoryIndex = this.rollHistory.length;
    this.resetFloatingStamps();
    this.startRollCountdownTimer();
    this.updateModeUI();
    this.renderRollingReadyState();
    this.autoClaimDailyIfAvailable();
  },

  enterLookingMode() {
    this.mode = 'LOOKING';
    this.isHistoryOpen = false;
    this.isItemsOpen = false;
    this.stopRollCountdownTimer();
    this.activeRoll = null;
    this.activePointerCard = null;
    this.resetFloatingStamps();
    this.updateModeUI();

    if (this.cards.length - this.currentIndex <= 0) {
      this.fetchNextBatch();
    } else {
      this.renderDeck();
    }
  },

  updateModeUI() {
    const modeBtn = document.getElementById('btn-waifinder-mode');
    const btnWishlist = document.getElementById('btn-action-wishlist');
    const btnPass = document.getElementById('btn-action-pass');
    const btnLike = document.getElementById('btn-action-like');
    const hints = document.getElementById('waifinder-desktop-hints');

    if (this.mode === 'ROLLING') {
      if (modeBtn) {
        modeBtn.classList.remove('mode-olhando');
        modeBtn.classList.add('mode-rollando');
        modeBtn.innerHTML = '<span class="mode-icon">💖</span> <span class="mode-text">Rollando</span>';
        modeBtn.title = 'Modo Rollando ativo! Clique para voltar ao modo Olhando.';
      }
      if (btnWishlist) {
        btnWishlist.classList.add('is-go-back');
        this.updateHistoryButton();
      }
      if (btnPass) {
        btnPass.classList.add('is-roll-dice');
        btnPass.innerHTML = `<i class="fas fa-dice"></i><span class="roll-preset-badge">${this.rollPreset}x</span>`;
        this.updateRollPresetUI();
      }
      if (btnLike) {
        btnLike.classList.add('is-marry-ring');
        btnLike.innerHTML = '<i class="fas fa-ring"></i>';
        btnLike.title = 'Casar com o personagem (Atalho: C)';
        btnLike.disabled = !this.canMarryCurrentRoll();
      }
      this.updateHaremLinkButton();
      if (hints) {
        hints.innerHTML = '<kbd>R</kbd> Rolar &nbsp;•&nbsp; <kbd>C</kbd> Casar &nbsp;•&nbsp; <kbd>H</kbd> Histórico &nbsp;•&nbsp; <kbd>G / S</kbd> Gênero';
      }
    } else {
      this.updateHaremLinkButton();
      if (modeBtn) {
        modeBtn.classList.remove('mode-rollando');
        modeBtn.classList.add('mode-olhando');
        modeBtn.innerHTML = '<span class="mode-icon">👁️</span> <span class="mode-text">Olhando</span>';
        modeBtn.title = 'Modo Olhando ativo (não gasta rolls). Clique para alternar para Rollando.';
      }
      if (btnWishlist) {
        btnWishlist.classList.remove('is-go-back');
        btnWishlist.innerHTML = '<i class="fas fa-star"></i> + Wishlist';
        btnWishlist.title = 'Adicionar à Wishlist (Atalho: W)';
        btnWishlist.disabled = false;
      }
      if (btnPass) {
        btnPass.classList.remove('is-roll-dice');
        btnPass.innerHTML = '<i class="fas fa-times"></i>';
        btnPass.title = 'Passar para a próxima (Atalho: ← ou A)';
        btnPass.disabled = false;
        this._rollMenuOpen = false;
        this.updateRollPresetUI();
      }
      if (btnLike) {
        btnLike.classList.remove('is-marry-ring');
        btnLike.innerHTML = '<i class="fas fa-heart"></i>';
        btnLike.title = 'Curtir personagem (Atalho: → ou D)';
        btnLike.disabled = false;
      }
      if (hints) {
        hints.innerHTML = '<kbd>← / A</kbd> Passar &nbsp;•&nbsp; <kbd>→ / D</kbd> Curtir &nbsp;•&nbsp; <kbd>W</kbd> Wishlist &nbsp;•&nbsp; <kbd>G / S</kbd> Gênero';
      }
    }
  },

  canMarryCurrentRoll() {
    if (this.mode !== 'ROLLING' || !this.activeRoll || this.isHistoryOpen || this.isItemsOpen) return false;
    const ch = this.activeRoll.character;
    if (!ch) return false;
    if (this.activeRoll.isMythic || ch.isMythic) return false;
    if (this.activeRoll.instantMarriage || this.activeRoll.marriedJustNow) return false;
    if (!this.activeRoll.available) return false;
    if (this.activeRoll._expiresAtMs && Date.now() >= Number(this.activeRoll._expiresAtMs)) return false;
    return true;
  },

  getRollNumberColor(available, max) {
    const safeMax = Math.max(1, Number(max) || 9);
    const avail = Math.max(0, Number(available) || 0);
    if (avail === 0) return '#ef4444';
    const ratio = Math.min(1, avail / safeMax);
    const hue = Math.round(ratio * 138); // 0 = vermelho, 50 = amarelo, 138 = verde
    const isDark = document.body.classList.contains('dark-mode');
    return `hsl(${hue}, 82%, ${isDark ? 56 : 36}%)`;
  },

  updateRollsDisplay(rolls) {
    if (!rolls || !this.userData) return;
    this.rollsInfo = rolls;
    if (Number(rolls.claimLockSeconds) > 0) {
      this.claimLockSeconds = Number(rolls.claimLockSeconds);
    }
    if (rolls.claimCooldowns && typeof rolls.claimCooldowns === 'object') {
      const hadCooldowns = Object.keys(this.claimCooldownEndsAt).length > 0;
      Object.entries(rolls.claimCooldowns).forEach(([rarity, secs]) => this.setClaimCooldown(rarity, secs));
      // A tela de "pronto" pode ter sido desenhada antes do deck responder
      if (this.isHistoryOpen) {
        this.renderRollHistoryList({ animate: false });
      } else if (!hadCooldowns && this.mode === 'ROLLING' && !this.activeRoll
        && document.getElementById('waifinder-roll-ready-box')) {
        this.renderRollingReadyState();
      }
    }

    const userBar = document.getElementById('waifinder-user-bar');
    const userBadge = document.getElementById('waifinder-user-badge');
    if (!userBar || !userBadge) return;

    const avail = Number(rolls.availableRolls) || 0;
    const maxR = Number(rolls.maxRolls) || 9;
    const farmRolls = Number(rolls.farmRolls) || 0;
    const farmTickets = Number(rolls.farmTickets) || 0;
    const baseAvail = Number(rolls.baseAvailableRolls ?? avail) || 0;

    const color = this.getRollNumberColor(avail, maxR);
    let tooltip = `Saldo total disponível: ${avail}/${maxR} rolls`;
    if (farmRolls > 0 || farmTickets > 0) {
      tooltip += ` (${baseAvail} normais/donate + ${farmRolls} fazenda + ${farmTickets} tickets)`;
    }

    const pct = Math.min(100, Math.max(0, Math.round((avail / maxR) * 100)));
    userBadge.style.setProperty('--roll-progress', `${pct}%`);

    userBadge.innerHTML = `
      <div class="waifinder-user-progress-bar" style="width: ${pct}%;"></div>
      <span class="waifinder-user-name-wrap">
        <i class="fas fa-user-circle"></i>
        <span>${Api.escapeHtml(this.userData.name)}</span>
      </span>
      <span class="waifinder-rolls-indicator" title="${Api.escapeHtml(tooltip)}">
        (🎲 <span style="color:${color};">${avail}</span>/${maxR} rolls)
      </span>
    `;
    userBar.classList.remove('hidden');
  },

  updateGenderButton() {
    const btn = document.getElementById('btn-action-gender');
    const label = document.getElementById('label-gender-filter');
    const icon = document.getElementById('icon-gender-filter');
    if (!btn || !label || !icon) return;

    btn.classList.remove('filter-all', 'filter-waifus', 'filter-husbandos');

    if (this.genderFilter === 'FEMALE') {
      btn.classList.add('filter-waifus');
      label.textContent = 'Waifus';
      icon.className = 'fas fa-venus';
      btn.title = 'Filtro atual: Waifus (♀). Clique para alternar para Husbandos.';
    } else if (this.genderFilter === 'MALE') {
      btn.classList.add('filter-husbandos');
      label.textContent = 'Husbandos';
      icon.className = 'fas fa-mars';
      btn.title = 'Filtro atual: Husbandos (♂). Clique para alternar para Todos.';
    } else {
      btn.classList.add('filter-all');
      label.textContent = 'Todos';
      icon.className = 'fas fa-venus-mars';
      btn.title = 'Filtro atual: Todos os gêneros. Clique para alternar para Waifus.';
    }
  },

  toggleGenderFilter() {
    WaifinderAudio.playPop();

    if (this.genderFilter === 'ALL') {
      this.genderFilter = 'FEMALE';
      this.showToast('Filtrando: Apenas Waifus ♀', '🌸');
    } else if (this.genderFilter === 'FEMALE') {
      this.genderFilter = 'MALE';
      this.showToast('Filtrando: Apenas Husbandos ♂', '⚔️');
    } else {
      this.genderFilter = 'ALL';
      this.showToast('Filtrando: Todos os Gêneros ⚧', '✨');
    }

    localStorage.setItem('waifinder_gender', this.genderFilter);
    this.updateGenderButton();

    if (this.mode === 'ROLLING') {
      this.showToast('Filtro aplicado para o próximo roll!', '🎲');
      return;
    }

    this.cards = [];
    this.currentIndex = 0;
    const deckEl = document.getElementById('waifinder-deck');
    if (deckEl) {
      deckEl.innerHTML = `
        <div class="waifinder-empty-state">
          <div class="empty-icon">✨</div>
          <h3 style="font-weight:800;font-size:17px;margin-bottom:6px;">Buscando ${this.genderFilter === 'FEMALE' ? 'Waifus' : (this.genderFilter === 'MALE' ? 'Husbandos' : 'personagens')}...</h3>
          <p style="font-size:12px;color:var(--text-muted);">Embaralhando catálogo com nova seleção...</p>
        </div>
      `;
    }
    this.fetchNextBatch();
  },

  async fetchNextBatch() {
    if (this.isLoading) return;
    this.isLoading = true;

    try {
      const queryParams = new URLSearchParams();
      if (this.token) queryParams.set('token', this.token);
      if (this.publicId) queryParams.set('publicId', this.publicId);
      if (this.genderFilter) queryParams.set('gender', this.genderFilter);
      if (this.seenIds.length > 0) {
        queryParams.set('excludeIds', this.seenIds.slice(-40).join(','));
      }

      const res = await fetch(`/api/web/waifinder/deck?${queryParams.toString()}`);
      const data = await res.json();

      if (data.success && Array.isArray(data.data?.characters)) {
        const newChars = data.data.characters;
        this.cards.push(...newChars);

        if (data.data.authenticated && data.data.user) {
          this.userData = data.data.user;
          this.publicId = this.userData.publicId;
          if (this.token) {
            this.setCookie('waifu_session', this.token, 3 * 86400);
          }
          if (this.publicId) {
            this.setCookie('waifu_user_public_id', this.publicId, 3 * 86400);
          }

          if (data.data.user.rolls) {
            this.updateRollsDisplay(data.data.user.rolls);
          }
          if (typeof data.data.user.dailyAvailable === 'boolean') {
            this.dailyAvailable = data.data.user.dailyAvailable;
            if (this.mode === 'ROLLING' && this.dailyAvailable) {
              this.autoClaimDailyIfAvailable();
            }
          }
          if (this.mode === 'LOOKING') {
            this.loadRollHistory();
          }

          this.updateHaremLinkButton();
        }

        if (this.mode === 'LOOKING') {
          this.renderDeck();
        }
      } else if (this.cards.length === 0 && this.mode === 'LOOKING') {
        this.showEmptyState();
      }
    } catch (err) {
      console.error('Erro ao buscar lote do Waifinder:', err);
      if (this.cards.length === 0 && this.mode === 'LOOKING') this.showEmptyState();
    } finally {
      this.isLoading = false;
    }
  },

  renderRollingReadyState() {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;

    const avail = this.rollsInfo ? this.rollsInfo.availableRolls : null;
    const maxR = this.rollsInfo ? this.rollsInfo.maxRolls : 9;

    deckEl.innerHTML = `
      <div class="waifinder-empty-state" id="waifinder-roll-ready-box" style="cursor:pointer;">
        <div class="empty-icon">🎲</div>
        <h3 style="font-weight:800;font-size:18px;margin-bottom:8px;">Pronto para os rolls!</h3>
        <p style="font-size:13px;color:var(--text-muted);max-width:300px;line-height:1.45;margin-bottom:12px;">
          Clique no botão <b>🎲</b> abaixo, aperte <b>R</b> ou deslize aqui para fazer seu roll!<br>
          <span style="font-size:11.5px;">Cada personagem sorteado consome <b>1 roll</b>${avail !== null ? ` (${avail}/${maxR} disponíveis)` : ''}.</span>
        </p>
        ${this.renderDailyClaimBannerHtml()}
        ${this.renderClaimCooldownListHtml()}
        <button type="button" class="btn-retro btn-sm btn-gold" id="btn-start-first-roll">
          <i class="fas fa-dice"></i> Roll! Iniciar
        </button>
      </div>
    `;

    document.getElementById('btn-start-first-roll')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.performRollBatch('left');
    });

    // Permite swipe direto na área vazia inicial para iniciar o roll
    const readyBox = document.getElementById('waifinder-roll-ready-box');
    if (readyBox) {
      let sx = 0;
      readyBox.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        sx = e.clientX;
      });
      readyBox.addEventListener('pointerup', (e) => {
        if (e.target.closest('button')) return;
        if (Math.abs(e.clientX - sx) > 55) {
          this.performRealRoll(e.clientX > sx ? 'right' : 'left');
        }
      });
    }
  },

  /**
   * Sugestão #35: ao entrar no modo Rollando, resgata automaticamente o bônus
   * diário (!mu-diario) se ele ainda não foi coletado no ciclo atual.
   * Falha é silenciosa: o fluxo de roll não depende do resgate.
   */
  async autoClaimDailyIfAvailable() {
    if (!this.dailyAvailable || this.isAutoClaimingDaily) return;
    if (!this.isAuthenticated()) return;
    this.isAutoClaimingDaily = true;
    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/daily`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: this.token }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.success && data.data) {
        this.dailyAvailable = false;
        this.dailyClaimInfo = data.data;
        if (this.userData) this.userData.kakera = data.data.newBalance;
        // Atualiza a tela "Pronto para os rolls!" com o banner do resgate
        if (this.mode === 'ROLLING' && !this.activeRoll) this.renderRollingReadyState();
      } else if (data && data.error && data.error.code === 'DAILY_COOLDOWN_ACTIVE') {
        // Já resgatado em outra aba/comando: apenas sincroniza o estado
        this.dailyAvailable = false;
      }
    } catch (_) {
      // Silencioso de propósito
    } finally {
      this.isAutoClaimingDaily = false;
    }
  },

  /** Banner do bônus diário resgatado automaticamente ao entrar no modo Rollando (Sugestão #35). */
  renderDailyClaimBannerHtml() {
    if (!this.dailyClaimInfo) return '';
    const msg = this.dailyClaimInfo.message || 'Recompensa diária resgatada!';
    return `
      <div class="waifinder-daily-claim-banner" title="Resgate sua recompensa diária de Zinthos (reseta às 04:00 BRT)">
        <i class="fas fa-gift"></i>
        <div class="waifinder-daily-claim-text">
          <b>Bônus Diário resgatado!</b>
          <span>${Api.escapeHtml(msg)}</span>
        </div>
      </div>
    `;
  },

  /** Lista dos cooldowns de casamento por raridade (tela "Pronto para os rolls!"). */
  renderClaimCooldownListHtml() {
    const rarities = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];
    if (!rarities.some((r) => this.claimCooldownEndsAt[r] !== undefined)) return '';
    const items = rarities.map((r) => {
      const info = RARITY_MAP[r];
      const text = this.claimCooldownText(r) || 'Sem cd!';
      return `
        <li class="waifinder-ready-cd-item" style="--rarity-color:${info.color};">
          <span class="waifinder-ready-cd-label">${info.label}</span>
          <span class="waifinder-rarity-cd" data-rarity="${r}">${text}</span>
        </li>
      `;
    }).join('');
    return `
      <div class="waifinder-ready-cd-box" title="Tempo até poder casar de novo em cada raridade">
        <div class="waifinder-ready-cd-title">💍 Seus cooldowns de casamento</div>
        <ul class="waifinder-ready-cd-list">${items}</ul>
      </div>
    `;
  },

  renderNoRollsState(errData = {}) {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;

    const remSecs = Number(errData.remainingSeconds) || this.rollsInfo?.secondsToNext || 300;
    const fullSecs = Number(errData.fullRechargeSeconds) || this.rollsInfo?.fullRechargeSeconds || 0;
    const nextMin = Math.max(1, Math.ceil(remSecs / 60));
    const fullMin = Math.max(1, Math.ceil(fullSecs / 60));

    deckEl.innerHTML = `
      <div class="waifinder-empty-state">
        <div class="empty-icon">⏳</div>
        <h3 style="font-weight:800;font-size:18px;margin-bottom:6px;color:#ef4444;">Seus rolls acabaram!</h3>
        <p style="font-size:13px;color:var(--text-muted);max-width:300px;line-height:1.45;margin-bottom:14px;">
          Você está com <b>0 rolls</b> disponíveis no momento.<br>
          Próximo roll em <b>~${nextMin} min</b>${fullSecs > 0 ? ` • Recarga total em <b>~${fullMin} min</b>` : ''}.
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="btn-retro btn-sm" onclick="Waifinder.enterLookingMode()">
            👁️ Voltar para Olhando
          </button>
          <button type="button" class="btn-retro btn-sm btn-gold" onclick="Waifinder.performRollBatch('left')">
            <i class="fas fa-redo"></i> Tentar Novamente
          </button>
        </div>
      </div>
    `;
  },

  async performRealRoll(direction = 'left') {
    if (this.mode !== 'ROLLING' || this.isRolling) return false;
    if (this.isItemsOpen) { this.closeItemsPanel(); return false; }
    if (!this.isAuthenticated()) {
      this.showAuthPrompt('Conecte sua conta para rolar personagens!');
      return false;
    }

    if (this.rollsInfo && this.rollsInfo.availableRolls <= 0) {
      WaifinderAudio.playError();
      this.showToast('Você está sem rolls disponíveis! Aguarde a recarga.', '⏳');
      if (!this.activeRoll) {
        this.renderNoRollsState({});
      }
      return false;
    }

    this.isRolling = true;
    this.isHistoryOpen = false;
    this.isItemsOpen = false;
    this.resetFloatingStamps();

    const prevCard = this.activePointerCard;
    if (prevCard) {
      this.activePointerCard = null;
      const flyX = direction === 'right' ? window.innerWidth + 200 : -window.innerWidth - 200;
      const rotate = direction === 'right' ? 20 : -20;
      prevCard.style.transition = 'transform 0.25s ease-out, opacity 0.22s ease-out';
      prevCard.style.transform = `translate3d(${flyX}px, 0, 0) rotate(${rotate}deg)`;
      prevCard.style.opacity = '0';
      setTimeout(() => {
        if (prevCard.parentNode) prevCard.parentNode.removeChild(prevCard);
      }, 220);
    }

    WaifinderAudio.playSwipe();

    const deckEl = document.getElementById('waifinder-deck');
    if (deckEl && !prevCard) {
      deckEl.innerHTML = `
        <div class="waifinder-empty-state">
          <div class="empty-icon">🎲</div>
          <h3 style="font-weight:800;font-size:17px;margin-bottom:6px;">Rolando personagem...</h3>
          <p style="font-size:12px;color:var(--text-muted);">Sorteando no catálogo oficial...</p>
        </div>
      `;
    }

    try {
      const publicId = this.publicId || 'token-session';
      const recentExcludeIds = this.rollHistory
        .map((r) => r.character?.id)
        .filter(Boolean)
        .slice(-15);

      const rollBody = JSON.stringify({
        token: this.token,
        gender: this.genderFilter,
        ...(recentExcludeIds.length > 0 ? { excludeCharacterIds: recentExcludeIds } : {}),
      });

      let res;
      let data;
      // Só o 429 ROLL_IN_PROGRESS é transitório (lock residual do roll anterior,
      // sem consumo): espera o lock expirar e tenta de novo. Qualquer outro
      // erro cai no tratamento normal abaixo e encerra o batch.
      const rollStartedAt = Date.now();
      let fetchMs = 0;
      let retries = 0;
      for (let attempt = 0; ; attempt++) {
        const fetchStartedAt = Date.now();
        res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/waifinder/roll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: rollBody,
        });
        fetchMs += Date.now() - fetchStartedAt;
        data = await res.json();
        const isTransientLock =
          res.status === 429 && data?.error?.code === 'ROLL_IN_PROGRESS';
        if (!isTransientLock || attempt >= this.ROLL_IN_PROGRESS_MAX_RETRIES) break;
        retries++;
        await new Promise((resolve) => setTimeout(resolve, this.ROLL_IN_PROGRESS_RETRY_DELAY_MS));
      }
      // Instrumentação do lote: separa fetch (rede+servidor) de espera por
      // retry do lock, para medir o piso anti-spam sem adivinhar.
      this.lastRollTiming = {
        fetchMs: Math.round(fetchMs),
        retries,
        totalMs: Date.now() - rollStartedAt,
      };

      if (res.status === 401) {
        this.token = '';
        this.userData = null;
        this.enterLookingMode();
        this.showAuthPrompt('Sua sessão expirou! Gere um novo link com !waifinder ou !mu-adm.');
        return false;
      }

      if (!res.ok || !data.success) {
        const err = data.error || {};
        if (typeof err.availableRolls === 'number') {
          this.updateRollsDisplay({
            availableRolls: err.availableRolls,
            maxRolls: err.maxRolls ?? this.rollsInfo?.maxRolls ?? 9,
            farmRolls: err.farmRolls ?? 0,
            farmTickets: err.farmTickets ?? 0,
            secondsToNext: err.remainingSeconds ?? 0,
            fullRechargeSeconds: err.fullRechargeSeconds ?? 0,
          });
        }
        WaifinderAudio.playError();
        if (err.code === 'COOLDOWN_ACTIVE') {
          this.activeRoll = null;
          this.rollHistoryIndex = this.rollHistory.length;
          this.updateModeUI();
          this.renderNoRollsState(err);
          this.showToast('Seus rolls acabaram!', '⏳');
        } else {
          this.showToast(err.message || 'Não foi possível realizar o roll.', '⚠️');
          if (this.activeRoll) {
            this.renderRolledCard(this.activeRoll);
          } else {
            this.renderRollingReadyState();
          }
          this.updateModeUI();
        }
        return false;
      }

      const rollData = data.data;
      const lockSecs = Number(rollData.claimLockSeconds) || this.claimLockSeconds || 300;
      this.claimLockSeconds = lockSecs;

      const nowMs = Date.now();
      rollData._rolledAtMs = nowMs;
      rollData._claimLockSeconds = lockSecs;
      rollData._expiresAtMs = nowMs + lockSecs * 1000;

      // Mantém o histórico válido dentro do tempo real de casamento, trazendo o card que estava em tela para logo antes do novo
      const prevVisible = this.activeRoll;
      this.pruneExpiredRollHistory();
      if (prevVisible && prevVisible.character?.id !== rollData.character?.id) {
        this.rollHistory = this.rollHistory.filter((item) => item !== prevVisible);
        if (Number(prevVisible._expiresAtMs) > nowMs) {
          this.rollHistory.push(prevVisible);
        }
      }
      // Sem deduplicar por character.id: cada ocorrência do lote é um roll
      // consumido com sua própria janela até _expiresAtMs. Remover a
      // ocorrência anterior apagava um roll ainda casável do Histórico.
      this.rollHistory.push(rollData);
      this.rollHistoryIndex = this.rollHistory.length - 1;
      this.activeRoll = rollData;
      this.saveRollHistory();

      if (rollData.rolls) {
        this.updateRollsDisplay(rollData.rolls);
      }
      Object.entries(rollData.claimCooldowns || {}).forEach(([rarity, secs]) => this.setClaimCooldown(rarity, secs));

      this.renderRolledCard(rollData);
      this.updateModeUI();

      // Feedbacks contextuais leves
      if (rollData.isMythic) {
        WaifinderAudio.playWishlist();
        this.showToast('🔮 Personagem Mítico! Seu roll foi devolvido!', '✨');
      } else if (rollData.instantMarriage) {
        WaifinderAudio.playMarry();
        this.showToast(`📈 Casamento instantâneo por cota com ${rollData.character.name}!`, '💍');
      } else if (rollData.isWishlist) {
        WaifinderAudio.playWishlist();
        this.showToast(`🌟 ${rollData.character.name} está na sua Wishlist!`, '⭐');
      } else if (rollData.keyProgress) {
        this.showToast(`🔑 +1 Chave em ${rollData.character.name} (${rollData.keyProgress.currentKeys}/10)!`, '💎');
      }
      return true;
    } catch (err) {
      WaifinderAudio.playError();
      this.showToast('Erro de comunicação ao realizar roll.', '❌');
      if (this.activeRoll) {
        this.renderRolledCard(this.activeRoll);
      } else {
        this.renderRollingReadyState();
      }
      this.updateModeUI();
      return false;
    } finally {
      this.isRolling = false;
    }
  },

  renderRolledCard(rollData, options = {}) {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl || !rollData?.character) return;
    this.isHistoryOpen = false;

    const char = rollData.character;
    const cardData = {
      ...char,
      baseRarity: rollData.isMythic ? 'MYTHIC' : (char.baseRarity || char.rarity || 'COMMON'),
      isWishlisted: Boolean(rollData.isWishlist || char.isWishlisted),
      _rollMeta: rollData,
    };

    deckEl.innerHTML = '';
    const cardEl = this.createCardElement(cardData, 0);
    if (options.isGoBack) {
      cardEl.classList.add('is-goback-anim');
    }
    if (options.isFlipIn) {
      cardEl.classList.add('is-flipping-in');
    }
    deckEl.appendChild(cardEl);
    this.bindCardGestures(cardEl);
  },

  async performMarry() {
    if (this.mode !== 'ROLLING' || this.isMarrying || this.isRolling || !this.activeRoll) return;
    if (!this.canMarryCurrentRoll()) {
      this.showToast('Este personagem não está disponível para casamento.', 'ℹ️');
      return;
    }

    this.isMarrying = true;
    const btnLike = document.getElementById('btn-action-like');
    if (btnLike) btnLike.disabled = true;

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/waifinder/marry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: this.token,
          characterId: this.activeRoll.character.id,
        }),
      });

      const data = await res.json();

      if (res.status === 401) {
        this.token = '';
        this.userData = null;
        this.enterLookingMode();
        this.showAuthPrompt('Sua sessão expirou! Gere um novo link com !waifinder ou !mu-adm.');
        return;
      }

      if (!res.ok || !data.success) {
        WaifinderAudio.playError();
        const err = data.error || {};
        const targetCharId = String(this.activeRoll.character?.id ?? '');
        if (err.code === 'CHARACTER_ALREADY_CLAIMED') {
          const claimedOwner = err.owner || { name: 'Outro jogador' };
          for (const entry of this.rollHistory) {
            if (String(entry?.character?.id ?? '') === targetCharId) {
              entry.available = false;
              entry.owner = claimedOwner;
            }
          }
          this.activeRoll.available = false;
          this.activeRoll.owner = claimedOwner;
          this.saveRollHistory();
          this.renderRolledCard(this.activeRoll);
        } else if (err.code === 'LOCK_EXPIRED') {
          const expiredAt = Date.now();
          for (const entry of this.rollHistory) {
            if (String(entry?.character?.id ?? '') === targetCharId) {
              entry._expiresAtMs = expiredAt;
            }
          }
          this.activeRoll._expiresAtMs = expiredAt;
          this.saveRollHistory();
          this.renderRolledCard(this.activeRoll);
        } else if (err.code === 'CLAIM_COOLDOWN_ACTIVE') {
          this.setClaimCooldown(err.rarity, err.remainingSeconds);
          this.renderRolledCard(this.activeRoll);
        }
        this.updateModeUI();
        this.showToast(err.message || 'Não foi possível casar com este personagem.', '⚠️');
        return;
      }

      WaifinderAudio.playMarry();

      const marriedCharId = String(this.activeRoll.character?.id ?? '');
      const ownerObj = { name: this.userData?.name || 'Você' };
      const nextClaimCount = (Number(this.activeRoll.character.claimCount) || 0) + 1;
      for (const entry of this.rollHistory) {
        if (String(entry?.character?.id ?? '') === marriedCharId) {
          entry.available = false;
          entry.isOwner = true;
          entry.marriedJustNow = true;
          entry.owner = ownerObj;
          if (entry.character) entry.character.claimCount = nextClaimCount;
        }
      }
      this.activeRoll.available = false;
      this.activeRoll.isOwner = true;
      this.activeRoll.marriedJustNow = true;
      this.activeRoll.owner = ownerObj;
      this.activeRoll.character.claimCount = nextClaimCount;
      this.saveRollHistory();
      if (data.data?.rarityCooldown) {
        this.setClaimCooldown(data.data.rarityCooldown.rarity, data.data.rarityCooldown.cooldownSeconds);
      }

      this.renderRolledCard(this.activeRoll);
      this.updateModeUI();
      this.showMarrySuccessModal(data.data);
    } catch (err) {
      WaifinderAudio.playError();
      this.showToast('Erro ao comunicar com o servidor para casar.', '❌');
      if (btnLike) btnLike.disabled = !this.canMarryCurrentRoll();
    } finally {
      this.isMarrying = false;
    }
  },

  setClaimCooldown(rarity, seconds) {
    if (!rarity) return;
    this.claimCooldownEndsAt[String(rarity).toUpperCase()] = Date.now() + Math.max(0, Number(seconds) || 0) * 1000;
  },

  claimCooldownText(rarity) {
    const endsAt = this.claimCooldownEndsAt[rarity];
    if (endsAt === undefined) return '';
    const remSecs = Math.ceil((endsAt - Date.now()) / 1000);
    return remSecs > 0 ? this.formatDurationShort(remSecs).replace(' ', '') : 'Sem cd!';
  },

  formatDurationShort(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0 && m > 0) return `${h}h ${m}min`;
    if (h > 0) return `${h}h`;
    if (m > 0) return `${m}min`;
    return `${s}s`;
  },

  showMarrySuccessModal(marryData) {
    const body = document.getElementById('waifinder-marry-modal-body');
    const footer = document.getElementById('waifinder-marry-modal-footer');
    const modal = document.getElementById('modal-waifinder-marry');
    if (!body || !modal || !marryData) return;

    const ch = marryData.character || {};
    const rarityKey = String(ch.rarity || 'COMMON').toUpperCase();
    const rarityInfo = RARITY_MAP[rarityKey] || RARITY_MAP.COMMON;
    const imgUrl = this.activeRoll?.marriagePhotoUrl
      || this.formatCardImg(ch.imageUrl || (ch.imageUrls && ch.imageUrls[0]) || '', ch.id);
    const isMythic = Boolean(ch.isMythic || rarityKey === 'MYTHIC');

    const dm = marryData.dailyMarry;
    let remainingLine = '';
    if (rarityKey === 'LEGENDARY') {
      remainingLine = '∞ Sem limite diário para Lendários!';
    } else if (dm && dm.limit !== null && dm.limit !== undefined) {
      remainingLine = `<b>${dm.remaining}/${dm.limit}</b> casamentos de ${rarityInfo.plural} restantes hoje`;
    }

    const cooldownSecs = marryData.rarityCooldown?.cooldownSeconds || 0;
    const cooldownText = cooldownSecs > 0 ? this.formatDurationShort(cooldownSecs) : '';

    body.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;gap:10px;">
        <img id="waifinder-marry-modal-img" src="${Api.escapeHtml(imgUrl)}" alt="${Api.escapeHtml(ch.name)}" onerror="window.handleImgError(this)" style="width:130px;height:185px;object-fit:cover;object-position:top center;border-radius:8px;border:3px solid ${rarityInfo.color};box-shadow:3px 3px 0 #000;">
        <div>
          <div style="font-size:16px;font-weight:900;color:var(--text-main);">
            💍 Parabéns, ${Api.escapeHtml(this.userData?.name || 'Jogador')}!
          </div>
          <div style="font-size:13px;color:var(--text-muted);margin-top:2px;">
            Você se casou com <b>${Api.escapeHtml(ch.name)}</b>! 🎉
          </div>
          <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
            ${Api.escapeHtml(ch.series || '')} • <span style="color:${rarityInfo.color};font-weight:800;">${rarityInfo.label}</span>
          </div>
        </div>

        <div id="waifinder-marry-modal-photo-status" style="display:none;width:100%;max-width:100%;box-sizing:border-box;font-size:12px;font-weight:700;padding:7px 10px;border-radius:6px;background:rgba(236,72,153,0.12);border:1.5px dashed #ec4899;color:var(--text-main);"></div>

        <div style="width:100%;max-width:100%;box-sizing:border-box;background:var(--bg-card-subtle);border:var(--border-retro);border-radius:6px;padding:10px 12px;text-align:left;font-size:12.5px;display:flex;flex-direction:column;gap:5px;">
          <div>🔑 Chaves: <b>${marryData.keys || 1}/10</b></div>
          <div>💜 Saldo atual: <b>${Number(marryData.kakeraBalance || 0).toLocaleString('pt-BR')} Zinthos</b></div>
          ${remainingLine ? `<div>📅 Limite diário (${rarityInfo.label}): ${remainingLine}</div>` : ''}
          ${cooldownText ? `<div>⏳ Cooldown da raridade: <b>${cooldownText}</b></div>` : ''}
          ${marryData.isSoulmate ? `<div style="color:#ec4899;font-weight:800;">💖 ${Api.escapeHtml(ch.name)} é sua Soulmate definitiva!</div>` : ''}
        </div>
      </div>
    `;

    if (footer) {
      const isListed = Boolean(this.activeRoll?.character?.id === ch.id && this.activeRoll?.isListed);
      const isPhotoDone = Boolean(this.activeRoll?.character?.id === ch.id && this.activeRoll?.marriagePhotoGenerated);
      footer.innerHTML = `
        ${!isMythic ? `
          <button type="button" class="btn-retro btn-sm btn-gold" id="btn-marry-modal-announce">
            ${isListed ? '<i class="fas fa-check"></i> Anunciado!' : '📢 Anunciar'}
          </button>
          <button type="button" class="btn-retro btn-sm" id="btn-marry-modal-photo" style="border-color:#ec4899;color:#ec4899;font-weight:800;">
            ${isPhotoDone ? '<i class="fas fa-check"></i> Foto Gerada!' : '📸 Foto do Casamento'}
          </button>
        ` : ''}
        <button type="button" class="btn-retro btn-sm" onclick="Waifinder.closeModals()">
          <i class="fas fa-check"></i> Fechar
        </button>
      `;

      const btnModalAnnounce = document.getElementById('btn-marry-modal-announce');
      if (btnModalAnnounce) {
        btnModalAnnounce.addEventListener('click', () => {
          this.closeModals();
          const cardBtn = document.querySelector('.waifinder-card.card-layer-0 .btn-waifinder-announce');
          this.handleAnnounceCard(ch, cardBtn);
        });
      }

      const btnModalPhoto = document.getElementById('btn-marry-modal-photo');
      if (btnModalPhoto) {
        btnModalPhoto.addEventListener('click', () => {
          this.handleGenerateMarriagePhoto(ch, {
            triggerBtn: btnModalPhoto,
            imgEl: document.getElementById('waifinder-marry-modal-img'),
            statusEl: document.getElementById('waifinder-marry-modal-photo-status'),
          });
        });
      }
    }

    modal.classList.remove('hidden');
  },

  renderDeck() {
    if (this.mode !== 'LOOKING') return;
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;

    const remaining = this.cards.length - this.currentIndex;
    if (remaining <= 4 && !this.isLoading) {
      this.fetchNextBatch();
    }

    if (remaining <= 0) {
      this.showEmptyState();
      return;
    }

    deckEl.innerHTML = '';

    const visibleCount = Math.min(3, remaining);
    for (let i = visibleCount - 1; i >= 0; i--) {
      const cardIndex = this.currentIndex + i;
      const char = this.cards[cardIndex];
      const cardEl = this.createCardElement(char, i);
      deckEl.appendChild(cardEl);

      if (i === 0) {
        this.bindCardGestures(cardEl);
      }
    }
  },

  formatCardImg(url, charId) {
    if (!url) {
      return charId ? `/media/characters/${charId}/default.jpg` : '/media/characters/default.jpg';
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      try {
        const parsed = new URL(url);
        if (parsed.pathname.startsWith('/characters/')) {
          parsed.pathname = '/media' + parsed.pathname;
          return parsed.toString();
        }
      } catch (_) {}
      return url;
    }
    if (url.startsWith('/media/')) return url;
    if (url.startsWith('media/')) return `/${url}`;
    const clean = url.startsWith('/') ? url : `/${url}`;
    return `/media${clean}`;
  },

  createCardElement(char, layerIndex) {
    const isMythic = Boolean(char.isMythic || char.baseRarity === 'MYTHIC');
    const rarity = isMythic ? RARITY_MAP.MYTHIC : (RARITY_MAP[char.baseRarity] || RARITY_MAP.COMMON);
    const rawImg = (char.imageUrls && char.imageUrls[0]) || char.imageUrl || '';
    const rollMeta = char._rollMeta || null;
    const imgUrl = rollMeta?.marriagePhotoUrl || this.formatCardImg(rawImg, char.id);
    const profileId = char.numericId || char.id;
    const isMarried = Boolean(
      (rollMeta && (!rollMeta.available || rollMeta.owner || rollMeta.isOwner || rollMeta.marriedJustNow)) ||
      char.isClaimed ||
      char.owner
    );
    const showWishlistBadge = Boolean(char.isWishlisted && !isMarried);

    let rollBannerHtml = '';
    if (rollMeta) {
      if (rollMeta.isMythic) {
        rollBannerHtml = `<div class="waifinder-roll-status-banner is-mythic">🔮 Criação Mítica — Roll devolvido!</div>`;
      } else if (rollMeta.instantMarriage) {
        rollBannerHtml = `<div class="waifinder-roll-status-banner is-instant">📈 Casamento instantâneo por cota!</div>`;
      } else if (rollMeta.marriedJustNow) {
        rollBannerHtml = `<div class="waifinder-roll-status-banner is-owner">💍 Casada(o) com você agora!</div>`;
      } else if (!rollMeta.available && rollMeta.isOwner) {
        const keysInfo = rollMeta.keyProgress ? ` • 🔑 ${rollMeta.keyProgress.currentKeys}/10` : '';
        const soulmateBonusTag = (rollMeta.soulmateBonusRolls || 0) > 0 ? ` • 🎟️ +${rollMeta.soulmateBonusRolls} Rolls (Soulmate)!` : '';
        rollBannerHtml = `<div class="waifinder-roll-status-banner is-owner">💍 Sua waifu${keysInfo} • +${rollMeta.rollReward?.totalScrap || 0} 💎${soulmateBonusTag}</div>`;
      } else if (!rollMeta.available && rollMeta.owner) {
        const scrap = rollMeta.kakeraValue || rollMeta.rollReward?.totalScrap || 0;
        const refundTag = rollMeta.marriedRollRefunded ? ' • 🎟️ Roll devolvido!' : '';
        rollBannerHtml = `<div class="waifinder-roll-status-banner is-married">💍 De ${Api.escapeHtml(rollMeta.owner.name)} • +${scrap} 💎${refundTag}</div>`;
      } else if (rollMeta.available && rollMeta._expiresAtMs) {
        const remSecs = Math.max(0, Math.ceil((Number(rollMeta._expiresAtMs) - Date.now()) / 1000));
        if (remSecs > 0) {
          const mins = Math.floor(remSecs / 60);
          const secs = String(remSecs % 60).padStart(2, '0');
          rollBannerHtml = `<div class="waifinder-roll-status-banner is-timer" data-roll-expires-at="${Number(rollMeta._expiresAtMs)}">⏳ Livre para casar • ${mins}:${secs}</div>`;
        } else {
          rollBannerHtml = `<div class="waifinder-roll-status-banner is-expired" data-roll-expires-at="${Number(rollMeta._expiresAtMs)}">⌛ Tempo para casar expirado</div>`;
        }
      }
    }

    let marriageActionHtml = '';
    if (rollMeta && isMarried && !isMythic) {
      if (rollMeta.isOwner || rollMeta.marriedJustNow) {
        const isListed = Boolean(rollMeta.isListed);
        const isListBlocked = Boolean(rollMeta.isListBlocked);
        const isPhotoDone = Boolean(rollMeta.marriagePhotoGenerated);
        marriageActionHtml = `
          <div class="waifinder-marriage-action-wrap">
            <button type="button" class="btn-waifinder-sub-action btn-waifinder-announce ${isListed ? 'is-done' : (isListBlocked ? 'is-blocked' : '')}" title="${isListed ? 'Personagem já anunciado nos classificados' : (isListBlocked ? 'Personagem ou coleção bloqueada para anúncio' : 'Anunciar este personagem nos classificados')}">
              ${isListed ? '<i class="fas fa-check"></i> Anunciado!' : (isListBlocked ? '🔒 Bloqueado p/ Anúncio' : '📢 Anunciar')}
            </button>
            <button type="button" class="btn-waifinder-sub-action btn-waifinder-marriage-photo ${isPhotoDone ? 'is-done' : ''}" title="Gerar Foto do Casamento com a Ravena AI (pode demorar alguns segundos)">
              ${isPhotoDone ? '<i class="fas fa-check"></i> Foto Gerada!' : '📸 Foto do Casamento'}
            </button>
          </div>
        `;
      } else {
        const isCoveted = Boolean(rollMeta.isCoveted);
        marriageActionHtml = `
          <div class="waifinder-marriage-action-wrap">
            <button type="button" class="btn-waifinder-sub-action btn-waifinder-covet ${isCoveted ? 'is-done' : ''}" ${isCoveted ? 'disabled' : ''} title="${isCoveted ? 'Você já cobiçou este personagem' : 'Cobiçar personagem e avisar o dono'}">
              ${isCoveted ? '<i class="fas fa-check"></i> 👀 Cobiçado' : '👀 Cobiçar'}
            </button>
          </div>
        `;
      }
    }

    const showTopActions = this.mode === 'ROLLING' && layerIndex === 0;
    const claimCdText = showTopActions && rollMeta && !isMythic ? this.claimCooldownText(char.baseRarity) : '';
    const isInWishlist = Boolean(char.isWishlisted || rollMeta?.isWishlist);
    const isLiked = Boolean(char.isLikedToday);

    const card = document.createElement('div');
    card.className = `waifinder-card card-layer-${layerIndex} ${rarity.class}`;
    card.dataset.id = char.id;

    card.innerHTML = `
      <div class="waifinder-card-img-wrap">
        <img draggable="false" decoding="async" class="waifinder-card-img" src="${Api.escapeHtml(imgUrl)}" alt="${Api.escapeHtml(char.name)}" onerror="window.handleImgError(this)">
        <div class="waifinder-card-gradient"></div>

        <div class="waifinder-badges-top">
          <span class="waifinder-rarity-badge" style="background:${rarity.bg};">${rarity.label}${claimCdText ? ` - <span class="waifinder-rarity-cd" data-rarity="${char.baseRarity}">${claimCdText}</span>` : ''}</span>
          ${showTopActions ? `
            <div class="waifinder-badges-top-actions">
              ${!isMythic ? `
                <button type="button" class="btn-card-top-wishlist ${isInWishlist ? 'wishlisted' : ''}" aria-pressed="${isInWishlist}" title="${isInWishlist ? 'Já está na sua Wishlist!' : 'Adicionar à Wishlist'}">
                  <i class="fas fa-star"></i>
                </button>
              ` : ''}
              <button type="button" class="btn-card-top-like ${isLiked ? 'liked' : ''}" title="${isLiked ? 'Já curtido hoje!' : 'Curtir personagem'}">
                <i class="fas fa-heart"></i>
              </button>
            </div>
          ` : ''}
        </div>

        ${showWishlistBadge ? `
          <div class="waifinder-badges-bottom">
            <span class="waifinder-wishlist-photo-badge" title="Este personagem está na sua Wishlist!">
              🌟 Na sua wishlist! ✨
            </span>
          </div>
        ` : ''}
      </div>

      <div class="waifinder-card-info">
        <div class="waifinder-char-name">
          <span>${Api.escapeHtml(char.name)}</span>
        </div>
        <div class="waifinder-char-series">
          <i class="fas fa-tv"></i> <span>${Api.escapeHtml(char.series || 'Origem desconhecida')}</span>
        </div>
        ${rollBannerHtml}
        <div class="waifinder-char-stats">
          <span>⭐ ${char.wishlistCount || 0} wishlists</span>
          <span class="stat-likes-count">❤️ ${char.likeCount || 0} curtidas</span>
          <span>💍 ${char.claimCount || 0} casamentos</span>
          ${char.gender ? `<span>${char.gender === 'FEMALE' ? '♀' : char.gender === 'MALE' ? '♂' : '⚧'}</span>` : ''}
        </div>
        <div class="waifinder-char-desc">
          ${Api.escapeHtml(char.description || 'Nenhuma descrição cadastrada para este personagem.')}
        </div>

        <div class="waifinder-card-footer-actions">
          ${marriageActionHtml}

          <div class="waifinder-card-actions-wrap waifinder-rarity-action-wrap">
            ${isMythic ? `
              <div class="waifinder-action-group group-rarity" style="color: #facc15; font-size: 11px; font-weight: 800; padding: 5px 9px; background: rgba(168, 85, 247, 0.25); border-radius: 4px; border: 1px solid #a855f7;">
                🔮 Criação Mítica
              </div>
            ` : `
              <!-- Grupo: Mudar Raridade -->
              <div class="waifinder-action-group group-rarity">
                <button type="button" class="btn-waifinder-sub-action btn-waifinder-change-rarity" title="Sugerir alteração de raridade">
                  🔄 Raridade
                </button>
                <div class="waifinder-rarity-options hidden">
                  <button type="button" class="btn-rarity-opt opt-common ${char.baseRarity === 'COMMON' ? 'is-current' : ''}" data-rarity="COMMON" title="Comum">Comum</button>
                  <button type="button" class="btn-rarity-opt opt-uncommon ${char.baseRarity === 'UNCOMMON' ? 'is-current' : ''}" data-rarity="UNCOMMON" title="Incomum">Incomum</button>
                  <button type="button" class="btn-rarity-opt opt-rare ${char.baseRarity === 'RARE' ? 'is-current' : ''}" data-rarity="RARE" title="Raro">Raro</button>
                  <button type="button" class="btn-rarity-opt opt-epic ${char.baseRarity === 'EPIC' ? 'is-current' : ''}" data-rarity="EPIC" title="Épico">Épico</button>
                  <button type="button" class="btn-rarity-opt opt-legendary ${char.baseRarity === 'LEGENDARY' ? 'is-current' : ''}" data-rarity="LEGENDARY" title="Lendário">Lendário</button>
                  <button type="button" class="btn-rarity-opt opt-cancel" title="Fechar">✕</button>
                </div>
              </div>
            `}

            <!-- Grupo: Denunciar! -->
            <div class="waifinder-action-group group-report">
              <button type="button" class="btn-waifinder-sub-action btn-waifinder-report" title="Denunciar ou solicitar exclusão deste personagem">
                🚩 Denunciar!
              </button>
              <div class="waifinder-report-options hidden">
                <button type="button" class="btn-report-opt opt-confirm-report" title="Confirmar Denúncia">
                  <i class="fas fa-check"></i> Confirmar
                </button>
                <button type="button" class="btn-report-opt opt-cancel-report" title="Cancelar">
                  <i class="fas fa-times"></i> Cancelar
                </button>
              </div>
            </div>

            <!-- Botão Perfil (abre em nova aba) -->
            <a href="/c/${encodeURIComponent(profileId)}" target="_blank" rel="noopener noreferrer" draggable="false" class="btn-waifinder-sub-action btn-waifinder-profile" title="Abrir página do personagem em nova aba">
              👤 Perfil
            </a>
          </div>
        </div>
      </div>
    `;

    this.bindCardActionButtons(card, char);
    return card;
  },

  updateFloatingStamps(currentX, threshold) {
    const rightEl = document.getElementById('waifinder-floating-stamp-right');
    const leftEl = document.getElementById('waifinder-floating-stamp-left');
    if (!rightEl || !leftEl) return;

    const progress = Math.min(1, Math.abs(currentX) / Math.max(80, threshold * 0.85));

    if (this.mode === 'ROLLING') {
      const canMarry = this.canMarryCurrentRoll();
      if (canMarry) {
        rightEl.textContent = 'CASAR!';
        rightEl.className = 'waifinder-stamp stamp-like is-marry';
      } else {
        rightEl.textContent = 'PRÓXIMO!';
        rightEl.className = 'waifinder-stamp stamp-nope is-next';
      }
      leftEl.textContent = 'PRÓXIMO!';
      leftEl.className = 'waifinder-stamp stamp-nope is-next';
    } else {
      rightEl.textContent = 'CURTIR';
      rightEl.className = 'waifinder-stamp stamp-like';
      leftEl.textContent = 'PASSAR';
      leftEl.className = 'waifinder-stamp stamp-nope';
    }

    if (currentX > 8) {
      rightEl.style.opacity = String(progress);
      rightEl.style.transform = `translateX(-50%) scale(${0.92 + progress * 0.12})`;
      leftEl.style.opacity = '0';
    } else if (currentX < -8) {
      leftEl.style.opacity = String(progress);
      leftEl.style.transform = `translateX(-50%) scale(${0.92 + progress * 0.12})`;
      rightEl.style.opacity = '0';
    } else {
      rightEl.style.opacity = '0';
      leftEl.style.opacity = '0';
    }
  },

  resetFloatingStamps() {
    const rightEl = document.getElementById('waifinder-floating-stamp-right');
    const leftEl = document.getElementById('waifinder-floating-stamp-left');
    if (rightEl) rightEl.style.opacity = '0';
    if (leftEl) leftEl.style.opacity = '0';
  },

  bindCardGestures(cardEl) {
    this.activePointerCard = cardEl;

    const onPointerDown = (e) => {
      if (e.target.closest('.waifinder-char-desc')) {
        if (e.target.scrollHeight > e.target.clientHeight) return;
      }
      if (
        e.target.closest('.waifinder-card-actions-wrap') ||
        e.target.closest('.waifinder-rarity-action-wrap') ||
        e.target.closest('.waifinder-marriage-action-wrap') ||
        e.target.closest('.btn-card-top-wishlist') ||
        e.target.closest('.btn-card-top-like')
      ) {
        return;
      }

      this.isDragging = true;
      this.startX = e.clientX;
      this.startY = e.clientY;
      this.currentX = 0;
      this.currentY = 0;

      cardEl.style.transition = 'none';
      try {
        cardEl.setPointerCapture(e.pointerId);
      } catch (_) {}
    };

    const onPointerMove = (e) => {
      if (!this.isDragging) return;

      this.currentX = e.clientX - this.startX;
      this.currentY = e.clientY - this.startY;

      const threshold = Math.max(115, Math.round((cardEl.offsetWidth || 360) * 0.34));
      const rotate = Math.max(-14, Math.min(14, this.currentX * 0.05));
      const dampY = this.currentY * 0.35;

      cardEl.style.transform = `translate3d(${this.currentX}px, ${dampY}px, 0) rotate(${rotate}deg)`;

      // Anima suavemente o card de baixo subindo durante o arraste
      if (this.mode === 'LOOKING') {
        const nextCard = cardEl.parentElement?.querySelector('.card-layer-1');
        if (nextCard) {
          const prog = Math.min(1, Math.abs(this.currentX) / threshold);
          const scale = 0.96 + prog * 0.04;
          const ty = 10 - prog * 10;
          nextCard.style.setProperty('transform', `translateY(${ty.toFixed(1)}px) scale(${scale.toFixed(4)})`, 'important');
        }
      }

      this.updateFloatingStamps(this.currentX, threshold);
    };

    const onPointerUp = (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;

      try {
        cardEl.releasePointerCapture(e.pointerId);
      } catch (_) {}

      const threshold = Math.max(115, Math.round((cardEl.offsetWidth || 360) * 0.34));
      this.resetFloatingStamps();

      if (this.currentX >= threshold) {
        if (this.mode === 'ROLLING') {
          if (this.canMarryCurrentRoll()) {
            // Volta card suavemente ao centro e dispara casamento com popup
            cardEl.style.transition = 'transform 0.32s cubic-bezier(0.22, 1.25, 0.36, 1)';
            cardEl.style.transform = 'translate3d(0, 0, 0) rotate(0deg)';
            this.performMarry();
          } else {
            this.performRealRoll('right');
          }
        } else {
          this.animateCardExit('right');
        }
      } else if (this.currentX <= -threshold) {
        if (this.mode === 'ROLLING') {
          this.performRealRoll('left');
        } else {
          this.animateCardExit('left');
        }
      } else {
        // Desistiu no meio: restaura suavemente ao centro estilo Tinder
        cardEl.style.transition = 'transform 0.36s cubic-bezier(0.22, 1.25, 0.36, 1)';
        cardEl.style.transform = 'translate3d(0, 0, 0) rotate(0deg)';

        if (this.mode === 'LOOKING') {
          const nextCard = cardEl.parentElement?.querySelector('.card-layer-1');
          if (nextCard) {
            nextCard.style.removeProperty('transform');
          }
        }
      }
    };

    cardEl.addEventListener('pointerdown', onPointerDown);
    cardEl.addEventListener('pointermove', onPointerMove);
    cardEl.addEventListener('pointerup', onPointerUp);
    cardEl.addEventListener('pointercancel', onPointerUp);
  },

  swipeCard(direction) {
    if (!this.activePointerCard) return;
    this.animateCardExit(direction);
  },

  recordUnauthSwipeAndMaybePrompt() {
    if (this.token) return;
    const stage = parseInt(localStorage.getItem('waifinder_unauth_prompt_stage') || '0', 10) || 0;
    if (stage >= 3) return;

    const count = (parseInt(localStorage.getItem('waifinder_unauth_swipe_count') || '0', 10) || 0) + 1;
    localStorage.setItem('waifinder_unauth_swipe_count', String(count));

    // 1x -> +10x (11) -> +30x (41) -> nunca mais
    let shouldPrompt = false;
    let nextStage = stage;
    if (stage === 0 && count >= 1) {
      shouldPrompt = true;
      nextStage = 1;
    } else if (stage === 1 && count >= 11) {
      shouldPrompt = true;
      nextStage = 2;
    } else if (stage === 2 && count >= 41) {
      shouldPrompt = true;
      nextStage = 3;
    }

    if (shouldPrompt) {
      localStorage.setItem('waifinder_unauth_prompt_stage', String(nextStage));
      this.showAuthPrompt('Para curtir personagens, adicioná-los à Wishlist e rolar/casar no site, conecte sua conta!');
    }
  },

  animateCardExit(direction) {
    const cardEl = this.activePointerCard;
    if (!cardEl) return;

    this.activePointerCard = null;
    this.resetFloatingStamps();

    const currentChar = this.cards[this.currentIndex];
    if (currentChar) {
      this.seenIds.push(currentChar.id);
    }

    const flyX = direction === 'right' ? window.innerWidth + 200 : -window.innerWidth - 200;
    const rotate = direction === 'right' ? 22 : -22;

    cardEl.style.transition = 'transform 0.3s ease-out, opacity 0.26s ease-out';
    cardEl.style.transform = `translate3d(${flyX}px, 0, 0) rotate(${rotate}deg)`;
    cardEl.style.opacity = '0';

    if (!this.token) {
      if (direction === 'right') WaifinderAudio.playLike();
      else WaifinderAudio.playSwipe();
      this.recordUnauthSwipeAndMaybePrompt();
    } else if (direction === 'right' && currentChar) {
      WaifinderAudio.playLike();
      this.submitLike(currentChar.id, false);
    } else {
      WaifinderAudio.playSwipe();
    }

    setTimeout(() => {
      if (cardEl.parentNode) cardEl.parentNode.removeChild(cardEl);
      this.currentIndex++;
      this.renderDeck();
    }, 260);
  },

  async submitLike(charId, updateActiveCard = false) {
    if (!this.token) {
      this.showAuthPrompt('Para curtir personagens e registrá-los na sua conta, entre com seu link do WhatsApp!');
      return;
    }

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/characters/${encodeURIComponent(charId)}/like`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: this.token })
      });
      const data = await res.json();
      if (!data.success && data.error?.code === 'LIKE_ALREADY_GIVEN_TODAY') {
        this.showToast(data.error.message, '⏳');
      } else if (data.success) {
        WaifinderAudio.playLike();
        this.showToast('Curtida registrada! ❤️', '✨');
        if (updateActiveCard && this.activeRoll?.character?.id === charId) {
          this.activeRoll.character.isLikedToday = true;
          if (typeof data.data?.likeCount === 'number') {
            this.activeRoll.character.likeCount = data.data.likeCount;
          } else {
            this.activeRoll.character.likeCount = (Number(this.activeRoll.character.likeCount) || 0) + 1;
          }
          const topLikeBtn = document.querySelector('.btn-card-top-like');
          if (topLikeBtn) topLikeBtn.classList.add('liked');
          const likesStat = document.querySelector('.stat-likes-count');
          if (likesStat) likesStat.textContent = `❤️ ${this.activeRoll.character.likeCount} curtidas`;
          this.saveRollHistory();
        }
      }
    } catch (_) {}
  },

  getCurrentCharacter() {
    if (this.mode === 'ROLLING') {
      return this.activeRoll?.character || null;
    }
    return this.cards[this.currentIndex] || null;
  },

  async handleWishlist(targetChar = null, opts = {}) {
    const currentChar = targetChar || this.getCurrentCharacter();
    if (!currentChar) return;

    if (!this.token) {
      this.showAuthPrompt('Para adicionar waifus à sua Wishlist, entre com seu link do WhatsApp!');
      return;
    }

    if (currentChar.isMythic || currentChar.baseRarity === 'MYTHIC') {
      this.showToast('Personagens Míticos não podem ser adicionados à Wishlist.', '⚠️');
      return;
    }

    const activeRollMatches = this.mode === 'ROLLING' && this.activeRoll?.character?.id === currentChar.id;
    const alreadyInWishlist = Boolean(currentChar.isWishlisted || (activeRollMatches && this.activeRoll?.isWishlist));

    if (alreadyInWishlist) {
      this.showToast(`${currentChar.name} já está na sua Wishlist!`, '⭐');
      return;
    }

    if (opts.showStamp !== false && this.mode !== 'ROLLING') {
      const stamp = document.getElementById('waifinder-floating-stamp-wish');
      if (stamp) {
        stamp.style.opacity = '1';
        setTimeout(() => { stamp.style.opacity = '0'; }, 600);
      }
    }

    const triggerBtn = opts.triggerBtn || null;
    if (triggerBtn) triggerBtn.disabled = true;

    WaifinderAudio.playWishlist();

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/wishlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: this.token, characterId: currentChar.id })
      });
      const data = await res.json();

      if (data.success) {
        currentChar.isWishlisted = true;
        if (activeRollMatches && this.activeRoll) {
          this.activeRoll.isWishlist = true;
          this.activeRoll.character.isWishlisted = true;
        }
        // Propaga para todas as entradas do histórico (mesmo personagem em
        // vários rolls pendentes) — a linha só mostra o chip se o flag
        // persistido no roll estiver marcado.
        let historyMarked = false;
        for (const histEntry of this.rollHistory || []) {
          if (histEntry?.character?.id === currentChar.id) {
            histEntry.isWishlist = true;
            histEntry.character.isWishlisted = true;
            historyMarked = true;
          }
        }
        if (activeRollMatches || historyMarked) this.saveRollHistory();

        const topWishBtn = triggerBtn || document.querySelector('.waifinder-card.card-layer-0 .btn-card-top-wishlist');
        if (topWishBtn) {
          topWishBtn.disabled = false;
          topWishBtn.classList.add('wishlisted');
          topWishBtn.setAttribute('aria-pressed', 'true');
          topWishBtn.title = 'Já está na sua Wishlist!';
        }

        const activeImgWrap = document.querySelector('.waifinder-card.card-layer-0 .waifinder-card-img-wrap');
        const activeRollMeta = this.mode === 'ROLLING' ? this.activeRoll : null;
        const activeIsMarried = Boolean(
          (activeRollMeta && (!activeRollMeta.available || activeRollMeta.owner || activeRollMeta.isOwner || activeRollMeta.marriedJustNow)) ||
          currentChar.isClaimed ||
          currentChar.owner
        );
        if (activeImgWrap && !activeIsMarried && !activeImgWrap.querySelector('.waifinder-badges-bottom')) {
          const bottomBadgeWrap = document.createElement('div');
          bottomBadgeWrap.className = 'waifinder-badges-bottom';
          bottomBadgeWrap.innerHTML = `
            <span class="waifinder-wishlist-photo-badge" title="Este personagem está na sua Wishlist!">
              🌟 Na sua wishlist! ✨
            </span>
          `;
          activeImgWrap.appendChild(bottomBadgeWrap);
        }
        this.showToast(`${currentChar.name} adicionada à sua Wishlist!`, '⭐');
      } else {
        if (triggerBtn) triggerBtn.disabled = false;
        this.showToast(data.error?.message || 'Não foi possível adicionar à wishlist.', '⚠️');
      }
    } catch (err) {
      if (triggerBtn) triggerBtn.disabled = false;
      this.showToast('Erro ao comunicar com o servidor.', '❌');
    }
  },

  bindCardActionButtons(cardEl, char) {
    const topWishBtn = cardEl.querySelector('.btn-card-top-wishlist');
    if (topWishBtn) {
      const stop = (e) => e.stopPropagation();
      topWishBtn.addEventListener('pointerdown', stop);
      topWishBtn.addEventListener('pointerup', stop);
      topWishBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        this.handleWishlist(char, { showStamp: false, triggerBtn: topWishBtn });
      });
    }

    const topLikeBtn = cardEl.querySelector('.btn-card-top-like');
    if (topLikeBtn) {
      const stop = (e) => e.stopPropagation();
      topLikeBtn.addEventListener('pointerdown', stop);
      topLikeBtn.addEventListener('pointerup', stop);
      topLikeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        this.submitLike(char.id, true);
      });
    }

    const marriageWrap = cardEl.querySelector('.waifinder-marriage-action-wrap');
    if (marriageWrap) {
      const stopMarriageProp = (e) => e.stopPropagation();
      marriageWrap.addEventListener('pointerdown', stopMarriageProp);
      marriageWrap.addEventListener('pointermove', stopMarriageProp);
      marriageWrap.addEventListener('pointerup', stopMarriageProp);
      marriageWrap.addEventListener('touchstart', stopMarriageProp, { passive: true });
      marriageWrap.addEventListener('mousedown', stopMarriageProp);
      marriageWrap.addEventListener('click', stopMarriageProp);

      const btnCovet = marriageWrap.querySelector('.btn-waifinder-covet');
      if (btnCovet) {
        btnCovet.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.handleCovetCard(char, btnCovet);
        });
      }

      const btnAnnounce = marriageWrap.querySelector('.btn-waifinder-announce');
      if (btnAnnounce) {
        btnAnnounce.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.handleAnnounceCard(char, btnAnnounce);
        });
      }

      const btnPhoto = marriageWrap.querySelector('.btn-waifinder-marriage-photo');
      if (btnPhoto) {
        btnPhoto.addEventListener('click', (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.handleGenerateMarriagePhoto(char, {
            triggerBtn: btnPhoto,
            imgEl: cardEl.querySelector('.waifinder-card-img'),
          });
        });
      }
    }

    const wrap = cardEl.querySelector('.waifinder-card-actions-wrap');
    if (!wrap) return;

    const stopProp = (e) => e.stopPropagation();
    wrap.addEventListener('pointerdown', stopProp);
    wrap.addEventListener('pointermove', stopProp);
    wrap.addEventListener('pointerup', stopProp);
    wrap.addEventListener('touchstart', stopProp, { passive: true });
    wrap.addEventListener('mousedown', stopProp);
    wrap.addEventListener('click', stopProp);

    const groupRarity = wrap.querySelector('.group-rarity');
    const btnChangeRarity = wrap.querySelector('.btn-waifinder-change-rarity');
    const optionsRarity = wrap.querySelector('.waifinder-rarity-options');
    const btnCancelRarity = wrap.querySelector('.opt-cancel');

    const groupReport = wrap.querySelector('.group-report');
    const btnReport = wrap.querySelector('.btn-waifinder-report');
    const optionsReport = wrap.querySelector('.waifinder-report-options');
    const btnConfirmReport = wrap.querySelector('.opt-confirm-report');
    const btnCancelReport = wrap.querySelector('.opt-cancel-report');
    const btnProfile = wrap.querySelector('.btn-waifinder-profile');

    const toggleOtherGroups = (hide) => {
      if (btnProfile) btnProfile.classList.toggle('hidden', hide);
      if (marriageWrap) marriageWrap.classList.toggle('hidden', hide);
    };

    if (btnChangeRarity && optionsRarity) {
      btnChangeRarity.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        btnChangeRarity.classList.add('hidden');
        if (groupReport) groupReport.classList.add('hidden');
        toggleOtherGroups(true);
        optionsRarity.classList.remove('hidden');
        WaifinderAudio.playPop();
      });
    }

    if (btnCancelRarity && optionsRarity && btnChangeRarity) {
      btnCancelRarity.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        optionsRarity.classList.add('hidden');
        btnChangeRarity.classList.remove('hidden');
        if (groupReport) groupReport.classList.remove('hidden');
        toggleOtherGroups(false);
      });
    }

    wrap.querySelectorAll('.btn-rarity-opt[data-rarity]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        e.preventDefault();
        await this.handleRaritySuggestion(char, btn.dataset.rarity, wrap);
      });
    });

    if (btnReport && optionsReport) {
      btnReport.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        btnReport.classList.add('hidden');
        if (groupRarity) groupRarity.classList.add('hidden');
        toggleOtherGroups(true);
        optionsReport.classList.remove('hidden');
        WaifinderAudio.playPop();
      });
    }

    if (btnCancelReport && optionsReport && btnReport) {
      btnCancelReport.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        optionsReport.classList.add('hidden');
        btnReport.classList.remove('hidden');
        if (groupRarity) groupRarity.classList.remove('hidden');
        toggleOtherGroups(false);
      });
    }

    if (btnConfirmReport) {
      btnConfirmReport.addEventListener('click', async (e) => {
        e.stopPropagation();
        e.preventDefault();
        await this.handleReportSuggestion(char, wrap);
      });
    }
  },

  async handleRaritySuggestion(char, targetRarity, wrapEl) {
    const targetInfo = RARITY_MAP[targetRarity] || { label: targetRarity };

    if (char.baseRarity === targetRarity) {
      this.showToast(`${char.name} já é da raridade ${targetInfo.label}!`, 'ℹ️');
      return;
    }

    if (!this.token) {
      this.showAuthPrompt('Para sugerir alterações de raridade, conecte-se com seu link da Ravena no WhatsApp!');
      return;
    }

    const groupReport = wrapEl.querySelector('.group-report');
    const btnProfile = wrapEl.querySelector('.btn-waifinder-profile');
    const btnChange = wrapEl.querySelector('.btn-waifinder-change-rarity');
    const optionsWrap = wrapEl.querySelector('.waifinder-rarity-options');
    const marriageWrap = wrapEl.closest('.waifinder-card-footer-actions')?.querySelector('.waifinder-marriage-action-wrap');

    const btns = wrapEl.querySelectorAll('button');
    btns.forEach((b) => (b.disabled = true));

    this.showToast(`Enviando sugestão para ${targetInfo.label}...`, '⏳');

    const restoreActions = () => {
      if (optionsWrap) optionsWrap.classList.add('hidden');
      if (groupReport) groupReport.classList.remove('hidden');
      if (btnProfile) btnProfile.classList.remove('hidden');
      if (marriageWrap) marriageWrap.classList.remove('hidden');
      if (btnChange) btnChange.classList.remove('hidden');
    };

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/suggestions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: this.token,
          type: 'RARITY',
          characterId: char.id,
          characterName: char.name,
          series: char.series,
          suggestedRarity: targetRarity,
          reason: 'Sugerido via Waifinder',
        }),
      });

      const data = await res.json();

      if (data.success) {
        WaifinderAudio.playPop();
        this.showToast(`Sugestão enviada com sucesso! (${targetInfo.label}) ✨`, '💎');
        restoreActions();
        if (btnChange) {
          btnChange.innerHTML = `<i class="fas fa-check" style="color:#22c55e;"></i> ${targetInfo.label}`;
          setTimeout(() => {
            btnChange.innerHTML = '🔄 Raridade';
          }, 3500);
        }
      } else {
        this.showToast(data.error?.message || 'Falha ao enviar sugestão de raridade.', '⚠️');
        restoreActions();
      }
    } catch (err) {
      this.showToast('Erro ao comunicar com o servidor.', '❌');
      restoreActions();
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  },

  async handleReportSuggestion(char, wrapEl) {
    if (!this.token) {
      this.showAuthPrompt('Para denunciar personagens, conecte-se com seu link da Ravena no WhatsApp!');
      return;
    }

    const groupRarity = wrapEl.querySelector('.group-rarity');
    const btnProfile = wrapEl.querySelector('.btn-waifinder-profile');
    const btnReport = wrapEl.querySelector('.btn-waifinder-report');
    const optionsReport = wrapEl.querySelector('.waifinder-report-options');
    const marriageWrap = wrapEl.closest('.waifinder-card-footer-actions')?.querySelector('.waifinder-marriage-action-wrap');

    const btns = wrapEl.querySelectorAll('button');
    btns.forEach((b) => (b.disabled = true));

    this.showToast('Enviando denúncia...', '⏳');

    const restoreActions = () => {
      if (optionsReport) optionsReport.classList.add('hidden');
      if (groupRarity) groupRarity.classList.remove('hidden');
      if (btnProfile) btnProfile.classList.remove('hidden');
      if (marriageWrap) marriageWrap.classList.remove('hidden');
      if (btnReport) btnReport.classList.remove('hidden');
    };

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/suggestions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: this.token,
          type: 'DELETE_CHARACTER',
          characterId: char.id,
          reason: 'Denunciado via Waifinder',
        }),
      });

      const data = await res.json();

      if (data.success) {
        WaifinderAudio.playPop();
        this.showToast('Denúncia enviada com sucesso para a moderação! 🚩', '⚠️');
        restoreActions();
        if (btnReport) {
          btnReport.innerHTML = '<i class="fas fa-check" style="color:#22c55e;"></i> Denunciado';
          setTimeout(() => {
            btnReport.innerHTML = '🚩 Denunciar!';
          }, 3500);
        }
      } else {
        this.showToast(data.error?.message || 'Falha ao enviar denúncia.', '⚠️');
        restoreActions();
      }
    } catch (err) {
      this.showToast('Erro ao comunicar com o servidor.', '❌');
      restoreActions();
    } finally {
      btns.forEach((b) => (b.disabled = false));
    }
  },

  async handleCovetCard(char, btnEl) {
    if (!char?.id) return;
    if (!this.token) {
      this.showAuthPrompt('Para cobiçar personagens, conecte sua conta com a Ravena AI!');
      return;
    }
    if (btnEl?.disabled) return;

    const origHtml = btnEl ? btnEl.innerHTML : '👀 Cobiçar';
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Enviando...';
    }

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(`/api/web/user/${encodeURIComponent(publicId)}/covet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: this.token,
          characterId: char.id,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data.success) {
        WaifinderAudio.playPop();
        if (this.activeRoll && this.activeRoll.character?.id === char.id) {
          this.activeRoll.isCoveted = true;
          this.activeRoll.character.isWishlisted = true;
          this.saveRollHistory();
        }
        if (btnEl) {
          btnEl.classList.add('is-done');
          btnEl.disabled = true;
          btnEl.innerHTML = '<i class="fas fa-check"></i> 👀 Cobiçado';
          btnEl.title = 'Você já cobiçou este personagem';
        }
        this.showToast(`Você cobiçou ${char.name}! O dono será notificado.`, '👀');
      } else {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = origHtml;
        }
        this.showToast(data.error?.message || 'Não foi possível cobiçar este personagem.', '⚠️');
      }
    } catch (_) {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerHTML = origHtml;
      }
      this.showToast('Erro ao comunicar com o servidor.', '❌');
    }
  },

  handleAnnounceCard(char, btnEl) {
    if (!char?.id) return;
    if (!this.token) {
      this.showAuthPrompt('Para anunciar personagens nos classificados, conecte sua conta!');
      return;
    }

    if (this.activeRoll?.character?.id === char.id) {
      if (this.activeRoll.isListed) {
        this.showToast(`${char.name} já possui um anúncio ativo nos classificados!`, 'ℹ️');
        return;
      }
      if (this.activeRoll.isListBlocked) {
        this.showToast('Personagens bloqueados (ou em coleções bloqueadas) não podem ser anunciados nos classificados.', '🔒');
        return;
      }
    }

    if (!window.MarketSellModal) {
      this.showToast('Modal de anúncio não carregado.', '❌');
      return;
    }

    const markAnnounced = () => {
      if (this.activeRoll && this.activeRoll.character?.id === char.id) {
        this.activeRoll.isListed = true;
        this.saveRollHistory();
      }
      if (btnEl) {
        btnEl.classList.add('is-done');
        btnEl.innerHTML = '<i class="fas fa-check"></i> Anunciado!';
        btnEl.title = 'Personagem já anunciado nos classificados';
      }
    };

    window.MarketSellModal.open({
      character: char,
      token: this.token,
      publicId: this.publicId || 'token-session',
      onSuccess: () => markAnnounced(),
      onAlreadyListed: () => markAnnounced(),
    });
  },

  async handleGenerateMarriagePhoto(char, opts = {}) {
    if (!char?.id) return;
    if (!this.token) {
      this.showAuthPrompt('Para gerar a Foto do Casamento, conecte sua conta!');
      return;
    }

    this._generatingPhotoIds = this._generatingPhotoIds || new Set();
    if (this._generatingPhotoIds.has(char.id)) {
      this.showToast('⏳ A foto já está sendo gerada! Aguarde alguns segundos...', '📸');
      return;
    }

    this._generatingPhotoIds.add(char.id);
    const triggerBtn = opts.triggerBtn || null;
    const statusEl = opts.statusEl || null;
    const origHtml = triggerBtn ? triggerBtn.innerHTML : '📸 Foto do Casamento';

    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Gerando...';
    }
    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.textContent = '⏳ Solicitando Foto do Casamento à Ravena AI... Isso pode demorar alguns segundos!';
    }
    this.showToast('⏳ Gerando Foto do Casamento com a Ravena AI! Pode demorar alguns segundos...', '📸');

    try {
      const publicId = this.publicId || 'token-session';
      const res = await fetch(
        `/api/web/user/${encodeURIComponent(publicId)}/harem/${encodeURIComponent(char.id)}/marriage-photo/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ token: this.token }),
        }
      );
      const data = await res.json().catch(() => ({}));

      if (res.ok && data?.success && data.data?.photoUrl) {
        const photoUrl = data.data.photoUrl;
        WaifinderAudio.playPop();

        if (this.activeRoll && this.activeRoll.character?.id === char.id) {
          this.activeRoll.marriagePhotoUrl = photoUrl;
          this.activeRoll.marriagePhotoGenerated = true;
          this.saveRollHistory();
        }

        if (opts.imgEl) {
          opts.imgEl.src = photoUrl;
        }
        const modalImg = document.getElementById('waifinder-marry-modal-img');
        if (modalImg && this.activeRoll?.character?.id === char.id) {
          modalImg.src = photoUrl;
        }
        const activeCardImg = document.querySelector(`.waifinder-card[data-id="${CSS.escape(char.id)}"] .waifinder-card-img`);
        if (activeCardImg) {
          activeCardImg.src = photoUrl;
        }

        const doneHtml = '<i class="fas fa-check"></i> Foto Gerada!';
        [triggerBtn, document.getElementById('btn-marry-modal-photo'), document.querySelector(`.waifinder-card[data-id="${CSS.escape(char.id)}"] .btn-waifinder-marriage-photo`)].forEach((b) => {
          if (b) {
            b.disabled = false;
            b.classList.add('is-done');
            b.innerHTML = doneHtml;
          }
        });

        if (statusEl) {
          statusEl.style.display = 'block';
          statusEl.textContent = '✨ Foto oficial do casamento gerada e salva no seu álbum!';
        }
        this.showToast('💍 Foto do casamento gerada com sucesso!', '📸');
      } else {
        if (triggerBtn) {
          triggerBtn.disabled = false;
          triggerBtn.innerHTML = origHtml;
        }
        if (statusEl) {
          statusEl.style.display = 'none';
        }
        this.showToast(data?.error?.message || 'Não foi possível gerar a foto do casamento agora.', '⚠️');
      }
    } catch (_) {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = origHtml;
      }
      if (statusEl) {
        statusEl.style.display = 'none';
      }
      this.showToast('Erro de comunicação ao gerar foto do casamento.', '❌');
    } finally {
      this._generatingPhotoIds.delete(char.id);
    }
  },

  showAuthPrompt(customMsg) {
    WaifinderAudio.playPop();
    const msgEl = document.getElementById('auth-prompt-msg');
    if (msgEl && customMsg) msgEl.textContent = customMsg;
    document.getElementById('modal-waifinder-auth')?.classList.remove('hidden');
  },

  closeModals() {
    document.querySelectorAll('.modal-overlay').forEach((m) => m.classList.add('hidden'));
  },

  showEmptyState() {
    const deckEl = document.getElementById('waifinder-deck');
    if (!deckEl) return;
    deckEl.innerHTML = `
      <div class="waifinder-empty-state">
        <div class="empty-icon">✨</div>
        <h3 style="font-weight:800;font-size:18px;margin-bottom:6px;">Todos os cards foram vistos!</h3>
        <p style="font-size:13px;color:var(--text-muted);margin-bottom:14px;">Buscando mais waifus no catálogo...</p>
        <button type="button" class="waifinder-header-btn" onclick="Waifinder.seenIds = []; Waifinder.fetchNextBatch();">
          <i class="fas fa-redo"></i> Recarregar Baralho
        </button>
      </div>
    `;
  },

  showToast(message, icon = '✨') {
    let toast = document.getElementById('retro-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'retro-toast';
      toast.className = 'retro-toast hidden';
      document.body.appendChild(toast);
    }
    const iconEl = document.createElement('span');
    iconEl.style.fontSize = '18px';
    iconEl.textContent = icon == null ? '' : String(icon);
    const msgEl = document.createElement('span');
    msgEl.textContent = message == null ? '' : String(message);
    toast.replaceChildren(iconEl, document.createTextNode(' '), msgEl);
    toast.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 3200);
  }
};

window.addEventListener('DOMContentLoaded', () => {
  Waifinder.init();
});
