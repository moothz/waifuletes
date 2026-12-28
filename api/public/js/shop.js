/* ========================================================
   WAIFULETES - LOJINHA, INVENTÁRIO, BORDAS & BACKGROUNDS
   ======================================================== */
(function () {
  const shopState = {
    loaded: false,
    items: [],
    nextWeeklyResetAt: null,
    userKakera: null,
    equippedBackgroundId: null,
    borderFilters: {
      palette: '',
      borderStyle: '',
      colorMode: '',
      glowMode: '',
      page: 1,
      pageSize: 25,
    },
    // '' = primeiro personagem não-mítico do harém; id explícito = modelo escolhido no seletor
    borderPreviewCharacterId: '',
  };

  const inventoryState = {
    loaded: false,
    equippedBackgroundId: null,
    equippedBackground: null,
    items: [],
  };

  let activeChooseBorderCharId = null;
  let activeUpgradeItem = null;
  let activeApplyBorderEntry = null;
  const applyBorderSelected = new Set();
  let bulkBordersMode = 'auto';
  let bulkBordersPhase = 'preview';

  const BG_TYPE_META = {
    solid: { label: 'Cor Sólida', badge: '🎨 Sólido' },
    gradient: { label: 'Gradiente', badge: '🌈 Gradiente' },
    textured: { label: 'Texturizado', badge: '🧱 Textura CSS' },
    animated: { label: 'Animado', badge: '✨ Animado' },
  };

  const BORDER_PALETTE_SWATCHES = [
    { key: '', label: 'Todas', color: 'transparent' },
    { key: 'gold', label: 'Ouro Solar', color: '#eab308' },
    { key: 'sakura', label: 'Rosa Sakura', color: '#ec4899' },
    { key: 'amethyst', label: 'Ametista', color: '#a855f7' },
    { key: 'cyan', label: 'Ciano Astral', color: '#06b6d4' },
    { key: 'crimson', label: 'Rubi Carmesim', color: '#ef4444' },
    { key: 'don_gold', label: '🎁 Ouro Lingote', color: '#f59e0b' },
    { key: 'don_diamond', label: '🎁 Diamante Gelo', color: '#38bdf8' },
    { key: 'don_jewel', label: '🎁 Cofre de Joias', color: '#e11d48' },
    { key: 'don_money', label: '🎁 Verde Cédula', color: '#16a34a' },
  ];

  const DONOR_TIER_LABELS = {
    1: '🎁 Nv. 1 — Simples',
    2: '🎁 Nv. 2 — Elaborada',
    3: '🎁 Nv. 3 — Joia Rara',
  };

  const RARITY_LABELS = {
    COMMON: '⚪ Comum',
    UNCOMMON: '🟢 Incomum',
    RARE: '🔵 Raro',
    EPIC: '🟣 Épico',
    LEGENDARY: '⭐ Lendário',
  };

  function getToken() {
    if (typeof userSessionToken !== 'undefined' && userSessionToken) return userSessionToken;
    if (typeof getActiveAuthUser === 'function') {
      const auth = getActiveAuthUser();
      if (auth && auth.token) return auth.token;
    }
    return '';
  }

  function esc(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtZinthos(val) {
    return `${Number(val || 0).toLocaleString('pt-BR')} 💜`;
  }

  // Texto de expiração do inventário: "Expira em 23d e 5horas" (relativo).
  function formatExpiryRemaining(isoStr) {
    const diffMs = new Date(isoStr).getTime() - Date.now();
    if (diffMs <= 0) return 'Expirado';
    const days = Math.floor(diffMs / 86400000);
    const hours = Math.floor((diffMs % 86400000) / 3600000);
    if (days > 0) return `Expira em ${days}d e ${hours}horas`;
    if (hours > 0) return `Expira em ${hours}horas`;
    return `Expira em ${Math.max(1, Math.floor(diffMs / 60000))}min`;
  }

  function formatResetCountdown(isoStr) {
    if (!isoStr) return 'Segunda 04:00 BRT';
    const diffMs = new Date(isoStr).getTime() - Date.now();
    if (diffMs <= 0) return 'Renova em breve';
    const totalHours = Math.floor(diffMs / 3600000);
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    if (days > 0) return `Renova em ${days}d ${hours}h`;
    const mins = Math.floor((diffMs % 3600000) / 60000);
    return `Renova em ${hours}h ${mins}m`;
  }

  /**
   * Aplica o estilo CSS de borda da loja em um elemento .waifu-card.
   * Funciona tanto para personagens comuns quanto para Soulmates (substituindo a borda padrão
   * sem remover a badge 💖 Soulmate). Míticos são ignorados.
   */
  function applyCardShopBorder(card, entryOrBorder) {
    if (!card) return;
    const isEntry = entryOrBorder && typeof entryOrBorder === 'object' && 'character' in entryOrBorder;
    if (isEntry && entryOrBorder.character && entryOrBorder.character.isMythic) return;

    const borderObj = isEntry ? entryOrBorder.equippedBorder : entryOrBorder;
    // Limpa classes antigas se houver re-aplicação
    card.classList.remove(
      'equipped-border-card',
      'border-style-solid',
      'border-style-dashed',
      'border-style-dotted',
      'border-style-double',
      'border-style-groove',
      'border-color-solid',
      'border-color-gradient',
      'border-color-animated_gradient',
      'border-glow-none',
      'border-glow-static',
      'border-glow-pulse',
      'shop-border-donor',
      'shop-donor-tier-1',
      'shop-donor-tier-2',
      'shop-donor-tier-3',
      'shop-orn-studs',
      'shop-orn-gems',
      'shop-orn-sparkles',
      'shop-orn-coins',
      'shop-orn-filigree'
    );
    ['--shop-border-style-top', '--shop-border-style-right', '--shop-border-style-bottom', '--shop-border-style-left',
      '--shop-border-color-top', '--shop-border-color-right', '--shop-border-color-bottom', '--shop-border-color-left']
      .forEach((v) => card.style.removeProperty(v));

    if (!borderObj || !borderObj.config) return;
    const cfg = borderObj.config;
    const style = cfg.borderStyle || 'solid';
    const colorMode = cfg.colorMode || 'solid';
    const glowMode = cfg.glowMode || 'none';

    card.classList.add(
      'equipped-border-card',
      `border-style-${style}`,
      `border-color-${colorMode}`,
      `border-glow-${glowMode}`
    );
    card.style.setProperty('--shop-border-style', style);
    card.style.setProperty('--shop-border-color', cfg.borderColor || '#eab308');
    card.style.setProperty('--shop-border-color2', cfg.borderColor2 || cfg.borderColor || '#f97316');
    card.style.setProperty('--shop-glow-color', cfg.glowColor || cfg.borderColor || '#facc15');

    // Itens de doação: lados com estilos/cores próprios + enfeite + espessura por nível
    if (cfg.donationOnly === true) {
      card.classList.add('shop-border-donor');
      if (cfg.tier) card.classList.add(`shop-donor-tier-${cfg.tier}`);
      if (cfg.ornament && cfg.ornament !== 'none' && !(isEntry && entryOrBorder.borderOrnamentOff)) card.classList.add(`shop-orn-${cfg.ornament}`);
      const sides = cfg.sides || { top: style, right: style, bottom: style, left: style };
      card.style.setProperty('--shop-border-style-top', sides.top || style);
      card.style.setProperty('--shop-border-style-right', sides.right || style);
      card.style.setProperty('--shop-border-style-bottom', sides.bottom || style);
      card.style.setProperty('--shop-border-style-left', sides.left || style);
      if (cfg.sideColors) {
        if (cfg.sideColors.top) card.style.setProperty('--shop-border-color-top', cfg.sideColors.top);
        if (cfg.sideColors.right) card.style.setProperty('--shop-border-color-right', cfg.sideColors.right);
        if (cfg.sideColors.bottom) card.style.setProperty('--shop-border-color-bottom', cfg.sideColors.bottom);
        if (cfg.sideColors.left) card.style.setProperty('--shop-border-color-left', cfg.sideColors.left);
      }
    }
  }

  /**
   * Aplica (ou remove) as classes de plano de fundo em qualquer container alvo.
   */
  function applyBackgroundClasses(el, bgObj) {
    if (!el) return;
    Array.from(el.classList).forEach((cls) => {
      if (cls.startsWith('harem-bg-')) el.classList.remove(cls);
    });
    el.classList.remove('has-custom-bg');

    const cssClass = bgObj?.config?.cssClass;
    if (cssClass && typeof cssClass === 'string' && cssClass.startsWith('harem-bg-')) {
      el.classList.add('has-custom-bg', cssClass);
    }
  }

  /**
   * Aplica o plano de fundo equipado do harém tanto no público (#public-tab-harem)
   * quanto no privado (#subtab-harem-married) para o dono visualizar sem aba anônima.
   */
  function applyPublicHaremBackground(bgObj) {
    applyBackgroundClasses(document.getElementById('public-tab-harem'), bgObj);
    applyBackgroundClasses(document.getElementById('subtab-harem-married'), bgObj);
  }

  function applyCollectionBackground(el, bgObj) {
    applyBackgroundClasses(el, bgObj);
  }

  function updateNavbarBalance(newKakera) {
    if (typeof newKakera !== 'number') return;
    if (typeof userSessionData !== 'undefined' && userSessionData) {
      userSessionData.kakera = newKakera;
    }
    const ids = ['user-kakera-balance', 'summary-kakera-balance', 'shop-user-balance'];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = Number(newKakera).toLocaleString('pt-BR');
    });
  }

  // ==================== LOJINHA (SUB-ABA EM SHOPPING) ====================

  async function loadShopTab() {
    const loadingEl = document.getElementById('shop-loading-state');
    const contentEl = document.getElementById('shop-sections-wrapper');
    if (loadingEl) loadingEl.classList.remove('hidden');

    try {
      const token = getToken();
      const qs = token ? `?token=${encodeURIComponent(token)}` : '';
      const res = await fetch(`/api/web/shop${qs}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao carregar a Lojinha.');
      }
      const data = json.data;
      shopState.loaded = true;
      shopState.items = data.items || [];
      shopState.nextWeeklyResetAt = data.nextWeeklyResetAt || null;
      shopState.userKakera = data.userKakera;
      shopState.equippedBackgroundId = data.equippedBackgroundId || null;

      if (loadingEl) loadingEl.classList.add('hidden');
      if (contentEl) contentEl.classList.remove('hidden');

      renderShopHeader();
      renderShopConsumables();
      renderShopBackgrounds();
      renderBorderFiltersBar();
      renderShopBorders();
    } catch (err) {
      console.error('Erro ao carregar Lojinha:', err);
      if (loadingEl) {
        loadingEl.innerHTML = `<div style="color:#ef4444;font-weight:700;">❌ ${esc(err.message)}</div>`;
      }
    }
  }

  function renderShopHeader() {
    const balEl = document.getElementById('shop-user-balance');
    const resetEl = document.getElementById('shop-weekly-reset-label');
    if (balEl && shopState.userKakera !== null) {
      balEl.textContent = Number(shopState.userKakera).toLocaleString('pt-BR');
    }
    if (resetEl) {
      resetEl.textContent = formatResetCountdown(shopState.nextWeeklyResetAt);
    }
  }

  function renderShopConsumables() {
    const grid = document.getElementById('shop-consumables-grid');
    if (!grid) return;
    const consumables = shopState.items.filter((it) => it.category === 'CONSUMABLE');
    if (consumables.length === 0) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:20px;">Nenhum consumível disponível no momento.</div>';
      return;
    }

    grid.innerHTML = '';
    const isLoggedIn = Boolean(getToken());

    consumables.forEach((item) => {
      const exhausted = item.remainingThisWeek !== null && item.remainingThisWeek <= 0;
      const inventoryFull = item.maxOwned !== null && item.maxOwned !== undefined && item.ownedQuantity >= item.maxOwned;
      const inCooldown = item.cooldownRemainingSeconds > 0;
      const canAfford = shopState.userKakera === null || shopState.userKakera >= item.price;
      const disabled = !isLoggedIn || exhausted || inventoryFull || inCooldown || !canAfford;

      const card = document.createElement('div');
      card.className = 'waifu-card shop-card';
      const ownedBadgeText = item.maxOwned !== null && item.maxOwned !== undefined
        ? `🎒 ${item.ownedQuantity}/${item.maxOwned}`
        : (item.ownedQuantity > 0 ? `🎒 ${item.ownedQuantity}x` : '');
      card.innerHTML = `
        <div class="shop-visual-box">
          <span class="shop-badge-top-left">🧪 Consumível</span>
          ${ownedBadgeText ? `<span class="shop-badge-top-right">${ownedBadgeText}</span>` : ''}
          <img class="shop-consumable-img" src="${esc(item.imageUrl || '/assets/shop/dice_pack.png')}" alt="${esc(item.name)}" loading="lazy">
        </div>
        <div class="card-info">
          <div class="card-name" title="${esc(item.name)}">${esc(item.name)}</div>
          <div class="card-series" style="white-space:normal;min-height:34px;line-height:1.3;">${esc(item.description || '')}</div>
          <div class="shop-price-pill">${fmtZinthos(item.price)}</div>
          ${item.weeklyLimit !== null
            ? `<div class="shop-meta-pill ${exhausted ? 'is-exhausted' : ''}">Semana: ${item.weeklyPurchased}/${item.weeklyLimit}</div>`
            : ''}
          ${item.maxOwned !== null && item.maxOwned !== undefined
            ? `<div class="shop-meta-pill ${inventoryFull ? 'is-exhausted' : ''}">Inventário: ${item.ownedQuantity}/${item.maxOwned}</div>`
            : ''}
          <div class="card-actions" style="margin-top:6px;">
            <button type="button" class="btn-retro btn-sm btn-gold" style="width:100%;font-weight:800;" ${disabled ? 'disabled' : ''} data-buy-id="${esc(item.id)}">
              ${!isLoggedIn ? '🔒 Faça login' : inventoryFull ? '🎒 Inventário Cheio' : exhausted ? '⏳ Limite Semanal' : inCooldown ? `⏱️ ${item.cooldownRemainingSeconds}s` : !canAfford ? '💸 Saldo Insuf.' : '🛒 Comprar'}
            </button>
          </div>
        </div>
      `;

      const btn = card.querySelector('[data-buy-id]');
      if (btn && !disabled) {
        btn.addEventListener('click', () => buyShopItem(item));
      }
      grid.appendChild(card);
    });
  }

  function renderShopBackgrounds() {
    const grid = document.getElementById('shop-backgrounds-grid');
    if (!grid) return;
    const bgs = shopState.items.filter((it) => it.category === 'BACKGROUND');
    if (bgs.length === 0) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:20px;">Nenhum plano de fundo disponível.</div>';
      return;
    }

    grid.innerHTML = '';
    const isLoggedIn = Boolean(getToken());

    bgs.forEach((item) => {
      const cfg = item.config || {};
      const isDonation = cfg.donationOnly === true;
      const typeMeta = isDonation
        ? { badge: '🎁 Doação' }
        : BG_TYPE_META[cfg.bgType] || { badge: '🖼️ Fundo' };
      const owned = item.ownedQuantity >= 1;
      const equipped = item.isEquippedBackground;
      const canAfford = shopState.userKakera === null || shopState.userKakera >= item.price;
      const tierLabel = isDonation && cfg.tier ? (DONOR_TIER_LABELS[cfg.tier] || `🎁 Nv. ${cfg.tier}`) : '';

      const card = document.createElement('div');
      card.className = 'waifu-card shop-card';
      card.innerHTML = `
        <div class="shop-visual-box">
          <span class="shop-badge-top-left ${isDonation ? 'shop-badge-donation' : ''}">${typeMeta.badge}</span>
          ${equipped ? '<span class="shop-badge-top-right" style="background:#10b981;">✅ Equipado</span>' : owned ? '<span class="shop-badge-top-right">🎒 Adquirido</span>' : ''}
          <div class="shop-bg-preview ${esc(cfg.cssClass || '')}">
            <div class="shop-bg-preview-mini-cards">
              <div class="shop-bg-preview-mini-card"></div>
              <div class="shop-bg-preview-mini-card"></div>
              <div class="shop-bg-preview-mini-card"></div>
            </div>
          </div>
        </div>
        <div class="card-info">
          <div class="card-name" title="${esc(item.name)}">${esc(item.name)}</div>
          <div class="card-series" style="white-space:normal;min-height:34px;line-height:1.3;">${esc(item.description || '')}</div>
          ${tierLabel ? `<div class="shop-meta-pill is-donation">${tierLabel}</div>` : ''}
          ${isDonation
            ? '<div class="shop-donation-pill">🎁 Exclusivo de Doação</div>'
            : `<div class="shop-price-pill">${fmtZinthos(item.price)}</div>`}
          <div class="card-actions" style="margin-top:6px;">
            ${owned
              ? `<button type="button" class="btn-retro btn-sm ${equipped ? '' : 'btn-emerald'}" style="width:100%;font-weight:800;" data-equip-bg="${esc(item.id)}" data-equipped="${equipped ? '1' : '0'}">
                  ${equipped ? '❌ Desequipar' : '🖼️ Equipar Fundo'}
                </button>`
              : isDonation
                ? `<button type="button" class="btn-retro btn-sm btn-donation" style="width:100%;font-weight:800;" disabled data-donation-id="${esc(item.id)}">
                    🎁 Recompensa Doação
                  </button>`
                : `<button type="button" class="btn-retro btn-sm btn-gold" style="width:100%;font-weight:800;" ${(!isLoggedIn || !canAfford) ? 'disabled' : ''} data-buy-id="${esc(item.id)}">
                    ${!isLoggedIn ? '🔒 Faça login' : !canAfford ? '💸 Saldo Insuf.' : '🛒 Comprar'}
                  </button>`
            }
          </div>
        </div>
      `;

      const buyBtn = card.querySelector('[data-buy-id]');
      if (buyBtn && !buyBtn.disabled) {
        buyBtn.addEventListener('click', () => buyShopItem(item));
      }
      const eqBtn = card.querySelector('[data-equip-bg]');
      if (eqBtn) {
        eqBtn.addEventListener('click', () => equipBackgroundItem(equipped ? null : item.id));
      }
      grid.appendChild(card);
    });
  }

  function renderBorderFiltersBar() {
    const swatchContainer = document.getElementById('shop-border-color-picker');
    if (swatchContainer && !swatchContainer.dataset.bound) {
      swatchContainer.dataset.bound = '1';
      swatchContainer.innerHTML = '';
      BORDER_PALETTE_SWATCHES.forEach((sw) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `shop-color-swatch${shopState.borderFilters.palette === sw.key ? ' active' : ''}`;
        btn.title = sw.label;
        btn.dataset.palette = sw.key;
        if (sw.key === '') {
          btn.textContent = '★';
        } else {
          btn.style.background = sw.color;
        }
        btn.addEventListener('click', () => {
          shopState.borderFilters.palette = sw.key;
          shopState.borderFilters.page = 1;
          swatchContainer.querySelectorAll('.shop-color-swatch').forEach((b) => b.classList.toggle('active', b.dataset.palette === sw.key));
          renderShopBorders();
        });
        swatchContainer.appendChild(btn);
      });

      const styleSel = document.getElementById('shop-border-filter-style');
      const colorSel = document.getElementById('shop-border-filter-colormode');
      const glowSel = document.getElementById('shop-border-filter-glow');
      const prevBtn = document.getElementById('shop-borders-btn-prev');
      const nextBtn = document.getElementById('shop-borders-btn-next');

      if (styleSel) {
        styleSel.addEventListener('change', () => {
          shopState.borderFilters.borderStyle = styleSel.value;
          shopState.borderFilters.page = 1;
          renderShopBorders();
        });
      }
      if (colorSel) {
        colorSel.addEventListener('change', () => {
          shopState.borderFilters.colorMode = colorSel.value;
          shopState.borderFilters.page = 1;
          renderShopBorders();
        });
      }
      if (glowSel) {
        glowSel.addEventListener('change', () => {
          shopState.borderFilters.glowMode = glowSel.value;
          shopState.borderFilters.page = 1;
          renderShopBorders();
        });
      }
      if (prevBtn) {
        prevBtn.addEventListener('click', () => {
          if (shopState.borderFilters.page > 1) {
            shopState.borderFilters.page--;
            renderShopBorders();
          }
        });
      }
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          shopState.borderFilters.page++;
          renderShopBorders();
        });
      }
    }
  }

  // ==================== PRÉVIA DE BORDAS COM PERSONAGEM ====================

  // Modelos elegíveis: personagens não-míticos do próprio harém (deduplicados por id).
  function borderPreviewCandidates() {
    const seen = new Set();
    return haremEntriesForBorders()
      .map((e) => e?.character)
      .filter((c) => c && !c.isMythic && c.id && !seen.has(c.id) && seen.add(c.id))
      .map((c) => ({ id: c.id, name: c.name || 'Personagem', series: c.series || '', imageUrl: c.imageUrl || '' }));
  }

  function resolveBorderPreviewModel() {
    const candidates = borderPreviewCandidates();
    return candidates.find((c) => c.id === shopState.borderPreviewCharacterId) || candidates[0] || null;
  }

  function renderBorderPreviewModelSelect() {
    const sel = document.getElementById('shop-border-preview-model');
    if (!sel) return;
    if (!sel.dataset.bound) {
      sel.dataset.bound = '1';
      sel.addEventListener('change', () => {
        shopState.borderPreviewCharacterId = sel.value || '';
        renderShopBorders();
      });
    }
    const candidates = borderPreviewCandidates();
    if (!candidates.some((c) => c.id === shopState.borderPreviewCharacterId)) {
      shopState.borderPreviewCharacterId = '';
    }
    sel.innerHTML = candidates.length
      ? candidates.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.series ? ` — ${esc(c.series)}` : ''}</option>`).join('')
      : '<option value="">Prévia genérica (sem harém)</option>';
    sel.value = shopState.borderPreviewCharacterId || candidates[0]?.id || '';
  }

  // Conteúdo da área visual de um card de borda: foto do modelo (ou genérica) + nome.
  function borderPreviewInnerHTML(model) {
    if (model && model.imageUrl) {
      return `<img class="shop-border-preview-img" src="${esc(model.imageUrl)}" alt="${esc(model.name)}" loading="lazy">`
        + `<div class="shop-border-preview-name">${esc(model.name)}</div>`;
    }
    if (model) {
      return `<img class="shop-border-preview-img" src="/media/characters/default.jpg" alt="${esc(model.name)}" loading="lazy">`
        + `<div class="shop-border-preview-name">${esc(model.name)}</div>`;
    }
    return `<img class="shop-border-preview-img" src="/media/characters/default.jpg" alt="Prévia genérica" loading="lazy">`
      + `<div class="shop-border-preview-name">Prévia genérica</div>`;
  }

  function renderShopBorders() {
    const grid = document.getElementById('shop-borders-grid');
    const countEl = document.getElementById('shop-borders-total-count');
    const pageInd = document.getElementById('shop-borders-page-indicator');
    const prevBtn = document.getElementById('shop-borders-btn-prev');
    const nextBtn = document.getElementById('shop-borders-btn-next');
    if (!grid) return;

    const f = shopState.borderFilters;
    const allBorders = shopState.items.filter((it) => {
      if (it.category !== 'BORDER') return false;
      const cfg = it.config || {};
      if (f.palette && cfg.palette !== f.palette) return false;
      if (f.borderStyle && cfg.borderStyle !== f.borderStyle) return false;
      if (f.colorMode && cfg.colorMode !== f.colorMode) return false;
      if (f.glowMode && cfg.glowMode !== f.glowMode) return false;
      return true;
    });

    const totalPages = Math.max(1, Math.ceil(allBorders.length / f.pageSize));
    if (f.page > totalPages) f.page = totalPages;
    const start = (f.page - 1) * f.pageSize;
    const pageItems = allBorders.slice(start, start + f.pageSize);

    if (countEl) countEl.textContent = `${allBorders.length} borda(s)`;
    if (pageInd) pageInd.textContent = `${f.page} / ${totalPages}`;
    if (prevBtn) prevBtn.disabled = f.page <= 1;
    if (nextBtn) nextBtn.disabled = f.page >= totalPages;

    if (pageItems.length === 0) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:20px;">Nenhuma borda encontrada com esses filtros.</div>';
      return;
    }

    grid.innerHTML = '';
    const isLoggedIn = Boolean(getToken());
    renderBorderPreviewModelSelect();
    const previewModel = resolveBorderPreviewModel();

    pageItems.forEach((item) => {
      const cfg = item.config || {};
      const isDonation = cfg.donationOnly === true;
      const canAfford = shopState.userKakera === null || shopState.userKakera >= item.price;
      const disabled = !isLoggedIn || !canAfford;
      const tierLabel = isDonation && cfg.tier ? (DONOR_TIER_LABELS[cfg.tier] || `🎁 Nv. ${cfg.tier}`) : '';

      const card = document.createElement('div');
      card.className = 'waifu-card shop-card';
      applyCardShopBorder(card, item);

      card.innerHTML = `
        <div class="shop-visual-box">
          ${isDonation ? '<span class="shop-badge-top-left shop-badge-donation">🎁 Doação</span>' : ''}
          ${item.ownedQuantity > 0 ? `<span class="shop-badge-top-right">🎒 ${item.ownedQuantity}x (${item.equippedCount} eq.)</span>` : ''}
          <div class="shop-border-demo-inner">
            ${borderPreviewInnerHTML(previewModel)}
          </div>
        </div>
        <div class="card-info">
          <div class="card-name" title="${esc(item.name)}">${esc(item.name)}</div>
          <div class="card-series" style="white-space:normal;min-height:34px;line-height:1.25;">${esc(item.description || '')}</div>
          ${tierLabel ? `<div class="shop-meta-pill is-donation">${tierLabel}</div>` : ''}
          ${isDonation
            ? '<div class="shop-donation-pill">🎁 Exclusivo de Doação</div>'
            : `<div class="shop-price-pill">${fmtZinthos(item.price)}</div>`}
          <div class="card-actions" style="margin-top:6px;">
            ${isDonation
              ? `<button type="button" class="btn-retro btn-sm btn-donation" style="width:100%;font-weight:800;" disabled data-donation-id="${esc(item.id)}">
                  🎁 Recompensa Doação
                </button>`
              : `<button type="button" class="btn-retro btn-sm btn-gold" style="width:100%;font-weight:800;" ${disabled ? 'disabled' : ''} data-buy-id="${esc(item.id)}">
                  ${!isLoggedIn ? '🔒 Faça login' : !canAfford ? '💸 Saldo Insuf.' : '🛒 Comprar'}
                </button>`}
          </div>
        </div>
      `;

      const buyBtn = card.querySelector('[data-buy-id]');
      if (buyBtn && !disabled) {
        buyBtn.addEventListener('click', () => buyShopItem(item));
      }
      grid.appendChild(card);
    });
  }

  async function buyShopItem(item) {
    const token = getToken();
    if (!token) {
      Api.showToast('Faça login para comprar itens na Lojinha.', '🔒');
      return;
    }

    if (item.price >= 1000000) {
      const ok = await Api.showConfirm({
        icon: '🛒',
        title: 'Confirmar Compra',
        message: `Confirmar compra de "${item.name}" por ${Number(item.price).toLocaleString('pt-BR')} Zinthos?`,
        confirmText: 'Comprar',
        cancelText: 'Cancelar',
        confirmClass: 'btn-gold',
      });
      if (!ok) return;
    }

    try {
      const res = await fetch('/api/web/shop/buy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, itemId: item.id, quantity: 1 }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Não foi possível concluir a compra.');
      }

      updateNavbarBalance(json.data.newKakera);
      Api.showToast(`✅ Você comprou ${item.name}! Confira no seu Inventário.`, '🛒');
      await loadShopTab();
      if (inventoryState.loaded) loadInventoryTab();
    } catch (err) {
      Api.showToast(err.message || 'Erro ao comprar item.', '❌');
    }
  }

  // ==================== INVENTÁRIO (SUB-ABA EM HARÉM) ====================

  async function loadInventoryTab() {
    const token = getToken();
    const loadingEl = document.getElementById('inventory-loading-state');
    const contentEl = document.getElementById('inventory-sections-wrapper');
    if (!token) {
      if (loadingEl) loadingEl.innerHTML = '<div style="padding:24px;text-align:center;">Faça login para ver seu inventário.</div>';
      return;
    }
    if (loadingEl) loadingEl.classList.remove('hidden');

    try {
      const res = await fetch(`/api/web/user/inventory?token=${encodeURIComponent(token)}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao carregar inventário.');
      }
      inventoryState.loaded = true;
      inventoryState.equippedBackgroundId = json.data.equippedBackgroundId || null;
      inventoryState.equippedBackground = json.data.equippedBackground || null;
      inventoryState.items = json.data.items || [];

      const countBadge = document.getElementById('inventory-count');
      if (countBadge) {
        const totalUnits = inventoryState.items.reduce((acc, it) => acc + (it.quantity || 0), 0);
        countBadge.textContent = String(totalUnits);
      }

      if (loadingEl) loadingEl.classList.add('hidden');
      if (contentEl) contentEl.classList.remove('hidden');

      renderInventorySections();
    } catch (err) {
      console.error('Erro ao carregar inventário:', err);
      if (loadingEl) loadingEl.innerHTML = `<div style="color:#ef4444;">❌ ${esc(err.message)}</div>`;
    }
  }

  function renderInventorySections() {
    const consGrid = document.getElementById('inventory-consumables-grid');
    const bgGrid = document.getElementById('inventory-backgrounds-grid');
    const borderGrid = document.getElementById('inventory-borders-grid');

    const consumables = inventoryState.items.filter((it) => it.item.category === 'CONSUMABLE');
    const backgrounds = inventoryState.items.filter((it) => it.item.category === 'BACKGROUND');
    const borders = inventoryState.items.filter((it) => it.item.category === 'BORDER');

    if (consGrid) {
      if (consumables.length === 0) {
        consGrid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:16px;">Você não possui consumíveis no inventário. Visite a Lojinha!</div>';
      } else {
        consGrid.innerHTML = '';
        consumables.forEach((entry) => {
          const item = entry.item;
          const card = document.createElement('div');
          card.className = 'waifu-card shop-card';
          card.innerHTML = `
            <div class="shop-visual-box">
              ${entry.expiresAt ? '<span style="position:absolute;top:8px;left:8px;z-index:3;background:rgba(239,68,68,0.92);color:#fff;font-size:11px;font-weight:800;padding:3px 7px;border-radius:4px;">⏳</span>' : ''}
              <span class="shop-badge-top-right">🎒 ${entry.quantity}x</span>
              <img class="shop-consumable-img" src="${esc(item.imageUrl || '/assets/shop/dice_pack.png')}" alt="${esc(item.name)}" loading="lazy">
            </div>
            <div class="card-info">
              <div class="card-name">${esc(item.name)}</div>
              <div class="card-series" style="white-space:normal;min-height:34px;line-height:1.3;">${esc(item.description || '')}</div>
              <div class="card-actions" style="margin-top:8px;">
                ${entry.expiresAt ? `<div style="font-size:12px;font-weight:800;color:#ef4444;margin-bottom:6px;text-align:center;">${esc(formatExpiryRemaining(entry.expiresAt))}</div>` : ''}
                <button type="button" class="btn-retro btn-sm btn-emerald" style="width:100%;font-weight:800;" data-use-id="${esc(item.id)}" ${entry.isExpired ? 'disabled' : ''}>
                  ${entry.isExpired ? '⛔ Expirado' : '✨ Usar Item'}
                </button>
              </div>
            </div>
          `;
          card.querySelector('[data-use-id]')?.addEventListener('click', () => handleUseConsumableClick(item));
          consGrid.appendChild(card);
        });
      }
    }

    if (bgGrid) {
      if (backgrounds.length === 0) {
        bgGrid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:16px;">Nenhum plano de fundo adquirido ainda.</div>';
      } else {
        bgGrid.innerHTML = '';
        backgrounds.forEach((entry) => {
          const item = entry.item;
          const cfg = item.config || {};
          const equipped = entry.isEquippedBackground;
          const card = document.createElement('div');
          card.className = 'waifu-card shop-card';
          card.innerHTML = `
            <div class="shop-visual-box">
              ${equipped ? '<span class="shop-badge-top-right" style="background:#10b981;">✅ Equipado</span>' : ''}
              <div class="shop-bg-preview ${esc(cfg.cssClass || '')}">
                <div class="shop-bg-preview-mini-cards">
                  <div class="shop-bg-preview-mini-card"></div>
                  <div class="shop-bg-preview-mini-card"></div>
                </div>
              </div>
            </div>
            <div class="card-info">
              <div class="card-name">${esc(item.name)}</div>
              <div class="card-actions" style="margin-top:8px;">
                <button type="button" class="btn-retro btn-sm ${equipped ? '' : 'btn-gold'}" style="width:100%;font-weight:800;" data-inv-bg="${esc(item.id)}">
                  ${equipped ? '❌ Remover do Harém' : '🖼️ Equipar no Harém'}
                </button>
              </div>
            </div>
          `;
          card.querySelector('[data-inv-bg]')?.addEventListener('click', () => equipBackgroundItem(equipped ? null : item.id));
          bgGrid.appendChild(card);
        });
      }
    }

    if (borderGrid) {
      if (borders.length === 0) {
        borderGrid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:16px;">Nenhuma borda adquirida ainda. Compre na Lojinha e equipe em ⚙️ Opções → Escolher Borda!</div>';
      } else {
        borderGrid.innerHTML = '';
        borders.forEach((entry) => {
          const item = entry.item;
          const card = document.createElement('div');
          card.className = 'waifu-card shop-card';
          applyCardShopBorder(card, item);

          const eqNames = (entry.equippedCharacters || [])
            .map((c) => `<span style="display:inline-flex;align-items:center;gap:4px;background:rgba(0,0,0,0.08);padding:2px 6px;border-radius:4px;font-size:10px;margin:2px;">
              ${esc(c.name)}
              <button type="button" style="border:none;background:none;color:#ef4444;cursor:pointer;font-weight:900;padding:0;" title="Desequipar" data-unequip-char="${esc(c.id)}">&times;</button>
            </span>`)
            .join('');

          card.innerHTML = `
            <div class="shop-visual-box" style="height:120px;">
              <span class="shop-badge-top-right">🎒 ${entry.availableCount} livre(s) / ${entry.quantity}</span>
              <div class="shop-border-demo-inner">
                <div style="font-size:26px;">🖼️</div>
              </div>
            </div>
            <div class="card-info">
              <div class="card-name">${esc(item.name)}</div>
              <div class="card-series" style="white-space:normal;font-size:11px;">${esc(item.description || '')}</div>
              ${eqNames ? `<div style="margin-top:6px;">${eqNames}</div>` : '<div style="font-size:11px;color:var(--text-muted);margin-top:6px;">Nenhuma personagem equipada</div>'}
              <div class="card-actions" style="margin-top:8px;">
                <button type="button" class="btn-retro btn-sm btn-gold" style="width:100%;font-weight:800;" data-apply-border="1">🎯 Aplicar em...</button>
              </div>
            </div>
          `;
          card.querySelectorAll('[data-unequip-char]').forEach((btn) => {
            btn.addEventListener('click', () => equipBorderOnCharacter(btn.dataset.unequipChar, null));
          });
          card.querySelector('[data-apply-border]')?.addEventListener('click', () => openApplyBorderModal(entry));
          borderGrid.appendChild(card);
        });
      }
    }
  }

  const btnBulkBordersAuto = document.getElementById('btn-bulk-borders-auto');
  if (btnBulkBordersAuto) btnBulkBordersAuto.onclick = () => openBulkBordersModal('auto');
  const btnBulkBordersClear = document.getElementById('btn-bulk-borders-clear');
  if (btnBulkBordersClear) btnBulkBordersClear.onclick = () => openBulkBordersModal('clear');

  async function equipBackgroundItem(itemId) {
    const token = getToken();
    if (!token) return;
    try {
      const res = await fetch('/api/web/user/shop/equip-background', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, itemId }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao equipar fundo.');
      }
      applyPublicHaremBackground(json.data.equippedBackground);
      Api.showToast(itemId ? '🖼️ Plano de fundo equipado no seu Harém Público!' : 'Plano de fundo removido.', '✨');
      if (shopState.loaded) loadShopTab();
      if (inventoryState.loaded) loadInventoryTab();
    } catch (err) {
      Api.showToast(err.message || 'Erro ao atualizar fundo.', '❌');
    }
  }

  // ==================== CONSUMÍVEIS ====================

  async function handleUseConsumableClick(item) {
    const cfg = item.config || {};
    if (cfg.effect === 'UPGRADE_RARITY' || cfg.effect === 'ADD_KEY') {
      openPickCharacterModal(item);
      return;
    }

    const msg = cfg.effect === 'ADD_ROLLS'
      ? `Usar "${item.name}" para receber +${cfg.rollsAmount || 9} rolls agora?`
      : `Usar "${item.name}" para resetar todos os seus cooldowns de casamento agora?`;
    const ok = await Api.showConfirm({
      icon: cfg.effect === 'ADD_ROLLS' ? '🎲' : '⏳',
      title: `Usar ${item.name}`,
      message: msg,
      confirmText: 'Usar agora',
      cancelText: 'Cancelar',
      confirmClass: 'btn-gold',
    });
    if (!ok) return;

    await executeUseConsumable(item.id, null);
  }

  async function executeUseConsumable(itemId, characterId) {
    const token = getToken();
    if (!token) return;
    try {
      const payload = { token, itemId };
      if (characterId) payload.characterId = characterId;

      const res = await fetch('/api/web/user/inventory/use', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Não foi possível usar o item.');
      }

      Api.showToast(json.data.message || 'Item utilizado com sucesso!', '✨');
      if (typeof closeModal === 'function') closeModal('modal-use-upgrade-item');
      await loadInventoryTab();
      if (shopState.loaded) loadShopTab();
      if (characterId && typeof loadUserHarem === 'function') {
        loadUserHarem(true);
      }
    } catch (err) {
      Api.showToast(err.message || 'Erro ao usar item.', '❌');
    }
  }

  function openPickCharacterModal(item) {
    activeUpgradeItem = item;
    const cfg = item.config || {};
    const titleEl = document.getElementById('upgrade-item-modal-title');
    const descEl = document.getElementById('upgrade-item-modal-desc');
    const searchEl = document.getElementById('upgrade-item-search');

    if (cfg.effect === 'ADD_KEY') {
      if (titleEl) titleEl.textContent = `🔑 Usar ${item.name}`;
      if (descEl) {
        descEl.textContent = 'Selecione 1 personagem do seu harém (exceto soulmates e míticos) para ganhar instantaneamente +1 chave:';
      }
    } else {
      if (titleEl) titleEl.textContent = `🏆 Usar ${item.name}`;
      if (descEl) {
        descEl.textContent = `Selecione 1 personagem ${RARITY_LABELS[cfg.fromRarity] || cfg.fromRarity} do seu harém para promover permanentemente para ${RARITY_LABELS[cfg.toRarity] || cfg.toRarity}:`;
      }
    }
    if (searchEl) {
      searchEl.value = '';
      searchEl.oninput = () => renderUpgradeCandidateList(searchEl.value);
    }

    renderUpgradeCandidateList('');
    if (typeof openModal === 'function') openModal('modal-use-upgrade-item');
  }

  function renderUpgradeCandidateList(query) {
    const listEl = document.getElementById('upgrade-item-candidates-list');
    if (!listEl || !activeUpgradeItem) return;
    const fromRarity = activeUpgradeItem.config?.fromRarity;
    const q = String(query || '').trim().toLowerCase();

    const haremList = (typeof userSessionData !== 'undefined' && Array.isArray(userSessionData?.harem))
      ? userSessionData.harem
      : [];

    const candidates = haremList.filter((entry) => {
      const c = entry.character;
      if (!c || c.isMythic) return false;
      if (activeUpgradeItem.config?.effect === 'ADD_KEY') {
        if (entry.isSoulmate || c.isSoulmate || (entry.keys || 0) >= 10) return false;
      } else if (c.baseRarity !== fromRarity) {
        return false;
      }
      if (q && !c.name.toLowerCase().includes(q) && !(c.series || '').toLowerCase().includes(q)) return false;
      return true;
    });

    if (candidates.length === 0) {
      const emptyLabel = activeUpgradeItem.config?.effect === 'ADD_KEY'
        ? 'não-soulmate'
        : (RARITY_LABELS[fromRarity] || fromRarity);
      listEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-muted);">Nenhum personagem elegível (${emptyLabel}) encontrado no seu harém.</div>`;
      return;
    }

    listEl.innerHTML = '';
    candidates.slice(0, 60).forEach((entry) => {
      const c = entry.character;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid var(--border-color,#2d241e);border-radius:6px;background:var(--bg-card-subtle,rgba(0,0,0,0.03));';
      row.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          <img src="${esc(c.imageUrl || '/media/characters/default.jpg')}" alt="" style="width:42px;height:56px;object-fit:cover;border-radius:4px;border:1px solid #000;">
          <div style="min-width:0;">
            <div style="font-weight:800;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(c.name)}</div>
            <div style="font-size:11px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(c.series || '')}${activeUpgradeItem.config?.effect === 'ADD_KEY' ? ` • 🔑 ${entry.keys || 1}/10` : ''}</div>
          </div>
        </div>
        <button type="button" class="btn-retro btn-sm btn-gold" style="font-weight:800;flex-shrink:0;">${activeUpgradeItem.config?.effect === 'ADD_KEY' ? 'Dar chave' : 'Promover'}</button>
      `;
      row.querySelector('button').addEventListener('click', async () => {
        if (activeUpgradeItem.config?.effect === 'ADD_KEY') {
          const ok = await Api.showConfirm({
            icon: '🔑',
            title: 'Conceder Chave',
            message: `Deseja consumir "${activeUpgradeItem.name}" para dar +1 chave a "${c.name}" (atual: ${entry.keys || 1}/10)?`,
            notice: 'Esta ação é permanente e o item será consumido.',
            noticeTone: 'warning',
            confirmText: 'Dar chave',
            cancelText: 'Cancelar',
            confirmClass: 'btn-gold',
          });
          if (ok) executeUseConsumable(activeUpgradeItem.id, c.id);
          return;
        }
        const ok = await Api.showConfirm({
          icon: '🏆',
          title: 'Promover Personagem',
          message: `Deseja consumir "${activeUpgradeItem.name}" para promover "${c.name}" permanentemente para ${RARITY_LABELS[activeUpgradeItem.config?.toRarity]}?`,
          notice: 'Esta ação é permanente e o item será consumido.',
          noticeTone: 'warning',
          confirmText: 'Promover',
          cancelText: 'Cancelar',
          confirmClass: 'btn-gold',
        });
        if (ok) executeUseConsumable(activeUpgradeItem.id, c.id);
      });
      listEl.appendChild(row);
    });
  }

  // ==================== BORDAS EM MASSA (auto / assign / clear) ====================

  const BULK_RARITY_ORDER = { LEGENDARY: 4, EPIC: 3, RARE: 2, UNCOMMON: 1, COMMON: 0 };

  async function bulkBordersRequest(payload) {
    const token = getToken();
    if (!token) throw new Error('Sessão expirada.');
    const res = await fetch('/api/web/user/shop/equip-borders-bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, ...payload }),
    });
    const json = await res.json();
    if (!res.ok || !json.success) throw new Error(json.error?.message || 'Erro ao aplicar bordas em massa.');
    return json.data;
  }

  function borderBulkCollections() {
    return typeof userSessionData !== 'undefined' && Array.isArray(userSessionData?.collections)
      ? userSessionData.collections
      : [];
  }

  function haremEntriesForBorders() {
    if (typeof haremEntryCache !== 'undefined' && haremEntryCache.size > 0) {
      return Array.from(haremEntryCache.values());
    }
    return typeof userSessionData !== 'undefined' && Array.isArray(userSessionData?.harem) ? userSessionData.harem : [];
  }

  function sortedBorderCandidates(entries) {
    return entries
      .map((e) => ({
        characterId: e.character?.id || e.characterId,
        keys: e.keys || 1,
        collectionId: e.collectionId || null,
        equippedBorderId: e.equippedBorderId || null,
        character: e.character,
      }))
      .filter((e) => e.character && e.characterId)
      .sort((a, b) => {
        const byRarity = (BULK_RARITY_ORDER[b.character.baseRarity] ?? 0) - (BULK_RARITY_ORDER[a.character.baseRarity] ?? 0);
        if (byRarity !== 0) return byRarity;
        return (b.keys || 1) - (a.keys || 1);
      });
  }

  function refreshAfterBulkBorders() {
    if (typeof closeModal === 'function') {
      closeModal('modal-apply-border');
      closeModal('modal-bulk-borders');
    }
    if (typeof loadUserHarem === 'function') loadUserHarem(true);
    if (inventoryState.loaded) loadInventoryTab();
    if (shopState.loaded) loadShopTab();
  }

  // --- "Aplicar em..." no card da borda do inventário ---

  function openApplyBorderModal(entry) {
    activeApplyBorderEntry = entry;
    applyBorderSelected.clear();
    (entry.equippedCharacters || []).forEach((c) => applyBorderSelected.add(c.id));
    const titleEl = document.getElementById('apply-border-modal-title');
    if (titleEl) titleEl.textContent = `🎯 Aplicar ${entry.item.name}`;
    const scopeEl = document.getElementById('apply-border-scope');
    if (scopeEl) {
      scopeEl.innerHTML = '<option value="all">Todas as coleções</option><option value="__none__">Sem coleção</option>'
        + borderBulkCollections().map((c) => `<option value="${esc(c.id)}">${esc(c.name || 'Coleção')}</option>`).join('');
      scopeEl.onchange = () => renderApplyBorderList();
    }
    const searchEl = document.getElementById('apply-border-search');
    if (searchEl) {
      searchEl.value = '';
      searchEl.oninput = () => renderApplyBorderList();
    }
    document.getElementById('btn-apply-border-select-visible').onclick = () => {
      applyBorderVisibleEntries().forEach((e) => { if (!e.character.isMythic) applyBorderSelected.add(e.characterId); });
      renderApplyBorderList();
    };
    document.getElementById('btn-apply-border-clear-selection').onclick = () => {
      applyBorderSelected.clear();
      renderApplyBorderList();
    };
    document.getElementById('btn-apply-border-confirm').onclick = confirmApplyBorder;
    if (typeof openModal === 'function') openModal('modal-apply-border');
    renderApplyBorderList();
  }

  function applyBorderVisibleEntries() {
    const scope = document.getElementById('apply-border-scope')?.value || 'all';
    const q = (document.getElementById('apply-border-search')?.value || '').trim().toLowerCase();
    return sortedBorderCandidates(haremEntriesForBorders()).filter((e) => {
      if (scope !== 'all' && (scope === '__none__' ? e.collectionId : e.collectionId !== scope)) return false;
      if (q && !e.character.name.toLowerCase().includes(q) && !(e.character.series || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderApplyBorderList() {
    const listEl = document.getElementById('apply-border-list');
    const summaryEl = document.getElementById('apply-border-summary');
    if (!listEl || !activeApplyBorderEntry) return;
    const visible = applyBorderVisibleEntries();
    const entry = activeApplyBorderEntry;
    const free = entry.availableCount ?? 0;
    const already = (entry.equippedCharacters || []).length;
    if (summaryEl) {
      summaryEl.textContent = `${applyBorderSelected.size} selecionado(s) • ${free} livre(s) / ${entry.quantity} (já equipada em ${already})`;
    }
    if (visible.length === 0) {
      listEl.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);">Nenhum personagem neste filtro.</div>';
      return;
    }
    listEl.innerHTML = '';
    visible.forEach((e) => {
      const isMythic = Boolean(e.character.isMythic);
      const checked = applyBorderSelected.has(e.characterId);
      const row = document.createElement('label');
      row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--border-color,#2d241e);border-radius:6px;background:var(--bg-card-subtle,rgba(0,0,0,0.03));';
      row.innerHTML = `
        <input type="checkbox" ${checked ? 'checked' : ''} ${isMythic ? 'disabled' : ''} style="width:18px;height:18px;flex-shrink:0;">
        <img src="${esc(e.character.imageUrl || '/media/characters/default.jpg')}" alt="" style="width:34px;height:44px;object-fit:cover;border-radius:4px;border:1px solid #000;flex-shrink:0;">
        <span style="min-width:0;flex:1;">
          <span style="display:block;font-weight:800;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(e.character.name)} ${e.equippedBorderId === entry.item.id ? '✅' : ''}</span>
          <span style="display:block;font-size:11px;color:var(--text-muted);">${RARITY_LABELS[e.character.baseRarity] || e.character.baseRarity} • 🔑 ${e.keys || 1}/10${isMythic ? ' • mítico (sem borda comum)' : ''}</span>
        </span>`;
      const checkbox = row.querySelector('input');
      if (checkbox && !isMythic) {
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) applyBorderSelected.add(e.characterId);
          else applyBorderSelected.delete(e.characterId);
          renderApplyBorderList();
        });
      }
      listEl.appendChild(row);
    });
  }

  async function confirmApplyBorder() {
    if (!activeApplyBorderEntry || applyBorderSelected.size === 0) {
      Api.showToast('Selecione ao menos um personagem.', '❌');
      return;
    }
    const characterIds = [...applyBorderSelected];
    try {
      const preview = await bulkBordersRequest({
        mode: 'assign', itemId: activeApplyBorderEntry.item.id, characterIds, dryRun: true,
      });
      if (preview.applied === 0) {
        Api.showToast('Nada a equipar: todos os selecionados já têm esta borda ou foram pulados.', '❌');
        return;
      }
      const ok = await Api.showConfirm({
        icon: '🎯',
        title: `Aplicar ${activeApplyBorderEntry.item.name}`,
        message: `Equipar em ${preview.applied} personagem(ns)?${preview.skippedMythic.length ? ` ${preview.skippedMythic.length} mítico(s) serão pulados.` : ''}${preview.skippedNotFound.length ? ` ${preview.skippedNotFound.length} não encontrado(s) no harém.` : ''}`,
        confirmText: 'Aplicar agora',
        cancelText: 'Cancelar',
        confirmClass: 'btn-gold',
      });
      if (!ok) return;
      const data = await bulkBordersRequest({
        mode: 'assign', itemId: activeApplyBorderEntry.item.id, characterIds,
      });
      Api.showToast(`🖼️ Borda equipada em ${data.applied} personagem(ns)!`, '✨');
      refreshAfterBulkBorders();
    } catch (err) {
      Api.showToast(err.message || 'Erro ao aplicar borda em massa.', '❌');
    }
  }

  // --- Aplicar em massa (automático) / Remover todas (inventário) ---

  function openBulkBordersModal(mode) {
    bulkBordersMode = mode;
    bulkBordersPhase = 'preview';
    const titleEl = document.getElementById('bulk-borders-modal-title');
    const descEl = document.getElementById('bulk-borders-desc');
    const previewEl = document.getElementById('bulk-borders-preview');
    const confirmBtn = document.getElementById('btn-bulk-borders-confirm');
    const scopeEl = document.getElementById('bulk-borders-scope');
    if (titleEl) titleEl.textContent = mode === 'auto' ? '✨ Aplicar em massa (automático)' : '🧹 Remover todas as bordas';
    if (descEl) {
      descEl.textContent = mode === 'auto'
        ? 'Distribui todas as suas bordas: os melhores personagens (raridade e chaves) recebem as melhores bordas (tier e preço), respeitando as cópias. As bordas atuais do escopo são substituídas.'
        : 'Remove as bordas de todos os personagens do escopo. Míticos não usam borda comum e já estão de fora.';
    }
    if (previewEl) previewEl.innerHTML = '';
    if (confirmBtn) {
      confirmBtn.textContent = '👀 Ver prévia';
      confirmBtn.onclick = confirmBulkBorders;
    }
    if (scopeEl) {
      scopeEl.innerHTML = '<option value="harem">Harém inteiro</option>'
        + borderBulkCollections().map((c) => `<option value="${esc(c.id)}">Coleção: ${esc(c.name || 'Coleção')}</option>`).join('');
      scopeEl.onchange = () => { if (previewEl) previewEl.innerHTML = ''; bulkBordersPhase = 'preview'; if (confirmBtn) confirmBtn.textContent = '👀 Ver prévia'; };
    }
    if (typeof openModal === 'function') openModal('modal-bulk-borders');
  }

  function bulkBordersScopePayload() {
    const value = document.getElementById('bulk-borders-scope')?.value || 'harem';
    return value === 'harem' ? { scope: 'harem' } : { scope: 'collection', collectionId: value };
  }

  async function confirmBulkBorders() {
    const previewEl = document.getElementById('bulk-borders-preview');
    const confirmBtn = document.getElementById('btn-bulk-borders-confirm');
    try {
      if (bulkBordersPhase === 'preview') {
        const preview = await bulkBordersRequest({ mode: bulkBordersMode, ...bulkBordersScopePayload(), dryRun: true });
        if (bulkBordersMode === 'clear') {
          if (preview.cleared === 0) {
            if (previewEl) previewEl.innerHTML = '<p>Nenhuma borda equipada neste escopo.</p>';
            return;
          }
          if (previewEl) previewEl.innerHTML = `<p>Serão removidas <strong>${preview.cleared}</strong> borda(s) do escopo.</p>`;
        } else {
          const first = preview.assignments.slice(0, 8)
            .map((a) => `${esc(a.characterName || a.characterId)} → ${esc(a.itemName || a.itemId)}`).join('<br>');
          if (previewEl) previewEl.innerHTML = `
            <p>Serão equipadas <strong>${preview.applied}</strong> borda(s)${preview.cleared ? ` (substituindo ${preview.cleared} atual(is))` : ''}.</p>
            ${first ? `<div style="margin-bottom:8px;">${first}${preview.assignments.length > 8 ? '<br>…' : ''}</div>` : ''}
            ${preview.skippedMythic.length ? `<p>Míticos pulados: ${preview.skippedMythic.length}</p>` : ''}
            ${preview.unassigned.length ? `<p>Sem cópia livre: ${preview.unassigned.length} personagem(ns) ficarão sem borda.</p>` : ''}`;
        }
        bulkBordersPhase = 'apply';
        if (confirmBtn) confirmBtn.textContent = bulkBordersMode === 'auto' ? '✨ Aplicar distribuição' : '🧹 Remover agora';
        return;
      }
      const data = await bulkBordersRequest({ mode: bulkBordersMode, ...bulkBordersScopePayload() });
      Api.showToast(
        bulkBordersMode === 'auto'
          ? `🖼️ Distribuição aplicada: ${data.applied} borda(s) equipada(s)!`
          : `🧹 ${data.cleared} borda(s) removida(s).`,
        '✨'
      );
      refreshAfterBulkBorders();
    } catch (err) {
      Api.showToast(err.message || 'Erro nas bordas em massa.', '❌');
    }
  }

  // ==================== MODAL ESCOLHER BORDA (OPÇÕES DO CARD) ====================

  async function openChooseBorderModal(characterId) {
    activeChooseBorderCharId = characterId;
    const entry = typeof haremEntryCache !== 'undefined' ? haremEntryCache.get(characterId) : null;
    const titleEl = document.getElementById('choose-border-modal-title');
    if (titleEl && entry?.character) {
      titleEl.textContent = `🖼️ Escolher Borda • ${entry.character.name}`;
    }

    if (typeof openModal === 'function') openModal('modal-choose-border');
    await loadInventoryTab();
    renderChooseBorderList(entry);
  }

  function renderChooseBorderList(entry) {
    const grid = document.getElementById('choose-border-grid');
    const removeBtn = document.getElementById('btn-remove-equipped-border');
    const ornamentBtn = document.getElementById('btn-toggle-border-ornament');
    if (!grid) return;

    const currentBorderId = entry?.equippedBorderId || null;
    if (removeBtn) {
      removeBtn.classList.toggle('hidden', !currentBorderId);
      removeBtn.onclick = () => equipBorderOnCharacter(activeChooseBorderCharId, null);
    }
    // Enfeite (bolinhas) só existe nas bordas de doação com ornamento; o toggle some nas demais.
    const isDonorBorder = entry?.equippedBorder?.config?.donationOnly === true;
    const orn = entry?.equippedBorder?.config?.ornament;
    const hasDonorOrnament = isDonorBorder && Boolean(orn) && orn !== 'none';
    if (ornamentBtn) {
      ornamentBtn.classList.toggle('hidden', !currentBorderId || !hasDonorOrnament);
      ornamentBtn.textContent = entry?.borderOrnamentOff
        ? '✨ Mostrar enfeite da borda'
        : '🚫 Ocultar enfeite da borda (bolinhas)';
      ornamentBtn.onclick = () => toggleBorderOrnament(activeChooseBorderCharId, entry);
    }

    const borders = inventoryState.items.filter((it) => it.item.category === 'BORDER');
    if (borders.length === 0) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-muted);padding:24px;">Você ainda não possui bordas. Compre na aba <strong>Shopping → Lojinha</strong>!</div>';
      return;
    }

    grid.innerHTML = '';
    const targetChar = entry?.character
      || (typeof haremEntryCache !== 'undefined' ? haremEntryCache.get(activeChooseBorderCharId)?.character : null);
    // Míticos não usam borda comum: caem no fallback genérico.
    const previewModel = targetChar && !targetChar.isMythic
      ? { id: targetChar.id, name: targetChar.name || 'Personagem', series: targetChar.series || '', imageUrl: targetChar.imageUrl || '' }
      : null;
    borders.forEach((inv) => {
      const item = inv.item;
      const isCurrent = currentBorderId === item.id;
      const canEquip = isCurrent || inv.availableCount > 0;

      const card = document.createElement('div');
      card.className = 'waifu-card shop-card';
      applyCardShopBorder(card, item);

      card.innerHTML = `
        <div class="shop-visual-box" style="height:105px;">
          <span class="shop-badge-top-right">${isCurrent ? '✅ Em uso aqui' : `${inv.availableCount}/${inv.quantity} livre(s)`}</span>
          <div class="shop-border-demo-inner">${borderPreviewInnerHTML(previewModel)}</div>
        </div>
        <div class="card-info">
          <div class="card-name" style="font-size:12px;">${esc(item.name)}</div>
          <div class="card-series" style="font-size:10px;white-space:normal;">${esc(item.description || '')}</div>
          <div class="card-actions" style="margin-top:6px;">
            <button type="button" class="btn-retro btn-sm ${isCurrent ? '' : 'btn-gold'}" style="width:100%;font-weight:800;" ${!canEquip ? 'disabled' : ''}>
              ${isCurrent ? '❌ Desequipar' : canEquip ? '✨ Equipar' : '🔒 Todas em uso'}
            </button>
          </div>
        </div>
      `;

      const btn = card.querySelector('button');
      if (btn && canEquip) {
        btn.addEventListener('click', () => equipBorderOnCharacter(activeChooseBorderCharId, isCurrent ? null : item.id));
      }
      grid.appendChild(card);
    });
  }

  async function toggleBorderOrnament(characterId, entry) {
    const token = getToken();
    if (!token || !characterId) return;
    const ornamentBtn = document.getElementById('btn-toggle-border-ornament');
    if (ornamentBtn) ornamentBtn.disabled = true;
    const hide = !(entry?.borderOrnamentOff === true);
    try {
      const res = await fetch('/api/web/user/shop/border-ornament', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, characterId, hide }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao ajustar o enfeite da borda.');
      }
      if (entry) entry.borderOrnamentOff = json.data.borderOrnamentOff;
      if (typeof haremEntryCache !== 'undefined' && haremEntryCache.has(characterId)) {
        const cached = haremEntryCache.get(characterId);
        cached.borderOrnamentOff = json.data.borderOrnamentOff;
        const cardEl = document.getElementById(`harem-card-${characterId}`);
        if (cardEl) applyCardShopBorder(cardEl, cached);
      }
      Api.showToast(hide ? '🚫 Enfeite da borda oculto.' : '✨ Enfeite da borda restaurado.', '✨');
      renderChooseBorderList(entry);
    } catch (err) {
      Api.showToast(err.message || 'Erro ao ajustar o enfeite da borda.', '❌');
    } finally {
      if (ornamentBtn) ornamentBtn.disabled = false;
    }
  }

  async function equipBorderOnCharacter(characterId, itemId) {
    const token = getToken();
    if (!token || !characterId) return;
    try {
      const res = await fetch('/api/web/user/shop/equip-border', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, characterId, itemId }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao atualizar borda.');
      }

      // Atualiza cache e card ao vivo sem recarregar a página inteira
      if (typeof haremEntryCache !== 'undefined' && haremEntryCache.has(characterId)) {
        const entry = haremEntryCache.get(characterId);
        entry.equippedBorderId = json.data.equippedBorderId;
        entry.equippedBorder = json.data.equippedBorder;
        entry.borderOrnamentOff = false;
        const cardEl = document.getElementById(`harem-card-${characterId}`);
        if (cardEl) applyCardShopBorder(cardEl, entry);
      }

      Api.showToast(itemId ? '🖼️ Borda equipada com sucesso!' : 'Borda removida do personagem.', '✨');
      if (typeof closeModal === 'function') closeModal('modal-choose-border');
      if (inventoryState.loaded) loadInventoryTab();
      if (shopState.loaded) loadShopTab();
    } catch (err) {
      Api.showToast(err.message || 'Erro ao equipar borda.', '❌');
    }
  }

  // ==================== MODAL EDITAR FUNDO DA COLEÇÃO ====================

  let activeCollectionBgTarget = null;

  async function openCollectionBackgroundModal(col) {
    if (!col || !col.id) return;
    activeCollectionBgTarget = col;
    const titleEl = document.getElementById('collection-bg-modal-title');
    const grid = document.getElementById('collection-bg-grid');
    const removeBtn = document.getElementById('btn-remove-collection-bg');

    if (titleEl) titleEl.textContent = `🎨 Editar Fundo — ${col.name || 'Coleção'}`;
    if (removeBtn) {
      removeBtn.classList.toggle('hidden', !col.equippedBackgroundId);
      removeBtn.onclick = () => equipBackgroundOnCollection(col.id, null);
    }
    if (grid) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:20px;"><i class="fas fa-spinner fa-spin"></i> Carregando seus planos de fundo...</div>';
    }
    if (typeof openModal === 'function') openModal('modal-collection-bg');

    const token = getToken();
    if (!token) return;
    try {
      const res = await fetch(`/api/web/user/inventory?token=${encodeURIComponent(token)}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao carregar inventário.');
      }
      const ownedBgs = (json.data.items || []).filter((e) => e.item?.category === 'BACKGROUND' && e.quantity > 0);
      renderCollectionBgGrid(ownedBgs, col.equippedBackgroundId || null);
    } catch (err) {
      if (grid) grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:#ef4444;padding:20px;">❌ ${esc(err.message)}</div>`;
    }
  }

  function renderCollectionBgGrid(ownedBgs, currentBgId) {
    const grid = document.getElementById('collection-bg-grid');
    if (!grid) return;
    if (!ownedBgs || ownedBgs.length === 0) {
      grid.innerHTML = `
        <div style="grid-column:1/-1;text-align:center;padding:24px;color:var(--text-muted);">
          <div style="font-size:32px;margin-bottom:8px;">🎨</div>
          <div style="font-weight:700;margin-bottom:8px;">Você ainda não possui planos de fundo no inventário.</div>
          <div style="font-size:12px;">Visite <strong>Shopping → Lojinha</strong> para adquirir backgrounds exclusivos!</div>
        </div>
      `;
      return;
    }

    grid.innerHTML = '';
    ownedBgs.forEach((entry) => {
      const item = entry.item;
      const cfg = item.config || {};
      const isCurrent = currentBgId === item.id;
      const bgType = cfg.bgType || 'solid';
      const tierLabel = bgType === 'solid' ? 'Sólido' : bgType === 'gradient' ? 'Gradiente' : bgType === 'textured' ? 'Texturizado' : 'Animado';

      const card = document.createElement('div');
      card.className = 'waifu-card shop-card';
      card.innerHTML = `
        <div class="shop-visual-box">
          <span class="shop-badge-top-left">${tierLabel}</span>
          ${isCurrent ? '<span class="shop-badge-top-right is-owned">✅ Equipado</span>' : ''}
          <div class="shop-bg-preview ${esc(cfg.cssClass || '')}"></div>
        </div>
        <div class="card-info">
          <div class="card-name" title="${esc(item.name)}">${esc(item.name)}</div>
          <div class="card-actions" style="margin-top:6px;">
            <button type="button" class="btn-retro btn-sm ${isCurrent ? 'btn-danger' : 'btn-gold'}" style="width:100%;font-weight:800;">
              ${isCurrent ? '❌ Remover desta Coleção' : '✅ Usar nesta Coleção'}
            </button>
          </div>
        </div>
      `;
      card.querySelector('button')?.addEventListener('click', () => {
        if (!activeCollectionBgTarget) return;
        equipBackgroundOnCollection(activeCollectionBgTarget.id, isCurrent ? null : item.id);
      });
      grid.appendChild(card);
    });
  }

  async function equipBackgroundOnCollection(collectionId, itemId) {
    const token = getToken();
    if (!token || !collectionId) return;
    try {
      const res = await fetch(`/api/web/user/collections/${encodeURIComponent(collectionId)}/background`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, itemId }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao atualizar fundo da coleção.');
      }

      // Atualiza estado da coleção em memória + aplica ao vivo no DOM
      if (typeof userSessionData !== 'undefined' && Array.isArray(userSessionData?.collections)) {
        const target = userSessionData.collections.find((c) => c.id === collectionId);
        if (target) {
          target.equippedBackgroundId = json.data.equippedBackgroundId;
          target.equippedBackground = json.data.equippedBackground;
        }
      }

      const colDom = document.getElementById(`private-col-${collectionId}`);
      if (colDom) {
        const bodyEl = colDom.querySelector('.harem-collection-body');
        if (bodyEl) applyCollectionBackground(bodyEl, json.data.equippedBackground);
      }

      Api.showToast(
        itemId ? '🎨 Fundo da coleção atualizado com sucesso!' : 'Fundo específico removido da coleção.',
        '✨'
      );
      if (typeof closeModal === 'function') closeModal('modal-collection-bg');
      if (typeof renderPrivateHarem === 'function' && typeof userSessionData !== 'undefined') {
        renderPrivateHarem(userSessionData?.harem || []);
      }
    } catch (err) {
      Api.showToast(err.message || 'Erro ao atualizar fundo da coleção.', '❌');
    }
  }

  // Exporta helpers globais consumidos pelo user.js
  window.loadShopTab = loadShopTab;
  window.loadInventoryTab = loadInventoryTab;
  window.openApplyBorderModal = openApplyBorderModal;
  window.openBulkBordersModal = openBulkBordersModal;
  window.openChooseBorderModal = openChooseBorderModal;
  window.openCollectionBackgroundModal = openCollectionBackgroundModal;
  window.applyCardShopBorder = applyCardShopBorder;
  window.applyPublicHaremBackground = applyPublicHaremBackground;
  window.applyCollectionBackground = applyCollectionBackground;
})();
