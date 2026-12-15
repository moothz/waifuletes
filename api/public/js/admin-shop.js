/* ========================================================
   WAIFULETES ADMIN - GESTÃO DA ABA LOJA
   ======================================================== */
(function () {
  const state = {
    items: [],
    page: 1,
    pageSize: 30,
    sortKey: null,
    sortDir: 'desc',
  };

  function getAdminHeaders() {
    const token = typeof adminToken !== 'undefined' && adminToken
      ? adminToken
      : (localStorage.getItem('waifu_admin_token') || '');
    return {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function bindControls() {
    const search = document.getElementById('admin-shop-search');
    const cat = document.getElementById('admin-shop-filter-category');
    const active = document.getElementById('admin-shop-filter-active');
    const refresh = document.getElementById('btn-admin-shop-refresh');
    const btnNew = document.getElementById('btn-admin-shop-new');
    const btnSave = document.getElementById('btn-admin-shop-save');
    const prev = document.getElementById('admin-shop-btn-prev');
    const next = document.getElementById('admin-shop-btn-next');

    if (search && !search.dataset.bound) {
      search.dataset.bound = '1';
      let t = null;
      search.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(() => { state.page = 1; loadAdminShopItems(); }, 250);
      });
    }
    if (cat && !cat.dataset.bound) {
      cat.dataset.bound = '1';
      cat.addEventListener('change', () => { state.page = 1; loadAdminShopItems(); });
    }
    if (active && !active.dataset.bound) {
      active.dataset.bound = '1';
      active.addEventListener('change', () => { state.page = 1; loadAdminShopItems(); });
    }
    if (refresh && !refresh.dataset.bound) {
      refresh.dataset.bound = '1';
      refresh.addEventListener('click', () => loadAdminShopItems());
    }
    if (btnNew && !btnNew.dataset.bound) {
      btnNew.dataset.bound = '1';
      btnNew.addEventListener('click', () => openShopItemModal(null));
    }
    if (btnSave && !btnSave.dataset.bound) {
      btnSave.dataset.bound = '1';
      btnSave.addEventListener('click', () => saveShopItem());
    }
    if (prev && !prev.dataset.bound) {
      prev.dataset.bound = '1';
      prev.addEventListener('click', () => { if (state.page > 1) { state.page--; renderTable(); } });
    }
    if (next && !next.dataset.bound) {
      next.dataset.bound = '1';
      next.addEventListener('click', () => { state.page++; renderTable(); });
    }

    document.querySelectorAll('#admin-shop-table th[data-shop-sort]').forEach((th) => {
      if (th.dataset.bound) return;
      th.dataset.bound = '1';
      th.addEventListener('click', () => {
        const key = th.dataset.shopSort;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.sortKey = key;
          state.sortDir = 'desc';
        }
        state.page = 1;
        renderTable();
      });
    });
  }

  function getSortedItems() {
    if (!state.sortKey) return state.items;
    const key = state.sortKey;
    const dir = state.sortDir === 'asc' ? 1 : -1;
    return [...state.items].sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      const aNull = av === null || av === undefined;
      const bNull = bv === null || bv === undefined;
      if (aNull && bNull) return String(a.name || '').localeCompare(String(b.name || ''));
      if (aNull) return 1;
      if (bNull) return -1;
      if (Number(av) !== Number(bv)) return (Number(av) - Number(bv)) * dir;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }

  function updateSortIndicators() {
    document.querySelectorAll('#admin-shop-table th[data-shop-sort]').forEach((th) => {
      const ind = th.querySelector('.sort-ind');
      if (!ind) return;
      if (th.dataset.shopSort === state.sortKey) {
        ind.textContent = state.sortDir === 'asc' ? '▲' : '▼';
        th.classList.add('sort-active');
      } else {
        ind.textContent = '⇅';
        th.classList.remove('sort-active');
      }
    });
  }

  async function loadAdminShopItems() {
    bindControls();
    const tbody = document.getElementById('admin-shop-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:20px;">Carregando itens da Loja...</td></tr>';

    const params = new URLSearchParams();
    const q = document.getElementById('admin-shop-search')?.value?.trim();
    const cat = document.getElementById('admin-shop-filter-category')?.value;
    const isActive = document.getElementById('admin-shop-filter-active')?.value;
    if (q) params.set('search', q);
    if (cat) params.set('category', cat);
    if (isActive && isActive !== 'all') params.set('isActive', isActive);

    try {
      const res = await fetch(`/api/admin/shop/items?${params.toString()}`, {
        headers: getAdminHeaders(),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao carregar itens.');
      }
      state.items = json.data.items || [];
      renderTable();
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:#ef4444;padding:20px;">❌ ${esc(err.message)}</td></tr>`;
    }
  }

  function renderTable() {
    const tbody = document.getElementById('admin-shop-tbody');
    const totalEl = document.getElementById('admin-shop-total-count');
    const indEl = document.getElementById('admin-shop-page-indicator');
    const prev = document.getElementById('admin-shop-btn-prev');
    const next = document.getElementById('admin-shop-btn-next');
    if (!tbody) return;

    const sortedItems = getSortedItems();
    updateSortIndicators();

    const totalPages = Math.max(1, Math.ceil(sortedItems.length / state.pageSize));
    if (state.page > totalPages) state.page = totalPages;
    const start = (state.page - 1) * state.pageSize;
    const slice = sortedItems.slice(start, start + state.pageSize);

    if (totalEl) totalEl.textContent = `${sortedItems.length} item(ns)`;
    if (indEl) indEl.textContent = `${state.page} / ${totalPages}`;
    if (prev) prev.disabled = state.page <= 1;
    if (next) next.disabled = state.page >= totalPages;

    if (slice.length === 0) {
      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:20px;color:var(--text-muted);">Nenhum item encontrado.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    slice.forEach((item) => {
      const tr = document.createElement('tr');
      const catBadge = item.category === 'CONSUMABLE' ? '🧪 Consumível' : item.category === 'BACKGROUND' ? '🖼️ Background' : '✨ Borda';
      const donationBadge = item.config && item.config.donationOnly === true ? ' <span style="font-weight:800;color:#e11d48;" title="Exclusivo de doação: não à venda, não negociável nos classificados">🎁 Doação</span>' : '';
      const shortId = item.id && item.id.length > 5 ? `${item.id.slice(0, 5)}...` : (item.id || '');
      const totalPurchased = Number(item.totalPurchased || 0);
      tr.innerHTML = `
        <td style="width:74px;max-width:74px;font-family:monospace;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:help;" title="${esc(item.id)}">${esc(shortId)}</td>
        <td style="font-weight:700;">${esc(item.name)}</td>
        <td>${catBadge}${donationBadge}</td>
        <td style="font-weight:800;color:#7c3aed;">${Number(item.price || 0).toLocaleString('pt-BR')}</td>
        <td style="text-align:center;">${item.weeklyLimit ?? '—'}</td>
        <td style="text-align:center;">${item.maxOwned ?? '∞'}</td>
        <td style="text-align:center;font-weight:800;color:${totalPurchased > 0 ? '#0ea5e9' : 'var(--text-muted)'};">${totalPurchased.toLocaleString('pt-BR')}</td>
        <td style="text-align:center;">${item.cooldownSeconds ?? '—'}</td>
        <td><span style="font-weight:800;color:${item.isActive ? '#10b981' : '#ef4444'};">${item.isActive ? 'Ativo' : 'Inativo'}</span></td>
        <td style="white-space:nowrap;">
          <button type="button" class="btn-retro btn-sm btn-gold" data-edit="${esc(item.id)}"><i class="fas fa-edit"></i> Editar</button>
          <button type="button" class="btn-retro btn-sm" data-toggle="${esc(item.id)}">${item.isActive ? 'Desativar' : 'Ativar'}</button>
        </td>
      `;
      tr.querySelector('[data-edit]')?.addEventListener('click', () => openShopItemModal(item));
      tr.querySelector('[data-toggle]')?.addEventListener('click', () => toggleShopItemActive(item));
      tbody.appendChild(tr);
    });
  }

  function openShopItemModal(item) {
    const isNew = !item;
    document.getElementById('admin-shop-mode').value = isNew ? 'create' : 'edit';
    document.getElementById('admin-shop-modal-title').textContent = isNew ? '➕ Novo Item na Loja' : `🏪 Editar: ${item.name}`;

    const idEl = document.getElementById('admin-shop-id');
    const catEl = document.getElementById('admin-shop-category');
    idEl.value = isNew ? '' : item.id;
    idEl.disabled = !isNew;
    catEl.value = isNew ? 'BORDER' : item.category;
    catEl.disabled = !isNew;

    document.getElementById('admin-shop-name').value = isNew ? '' : (item.name || '');
    document.getElementById('admin-shop-desc').value = isNew ? '' : (item.description || '');
    document.getElementById('admin-shop-price').value = isNew ? 100000 : item.price;
    document.getElementById('admin-shop-weekly').value = isNew ? '' : (item.weeklyLimit ?? '');
    document.getElementById('admin-shop-maxowned').value = isNew ? '' : (item.maxOwned ?? '');
    document.getElementById('admin-shop-cooldown').value = isNew ? '' : (item.cooldownSeconds ?? '');
    document.getElementById('admin-shop-image').value = isNew ? '' : (item.imageUrl || '');
    document.getElementById('admin-shop-sort').value = isNew ? 500 : (item.sortOrder ?? 0);
    document.getElementById('admin-shop-active').checked = isNew ? true : Boolean(item.isActive);
    document.getElementById('admin-shop-config').value = JSON.stringify(
      isNew ? { palette: 'gold', borderStyle: 'solid', colorMode: 'solid', borderColor: '#eab308', borderColor2: '#f97316', glowMode: 'none', glowColor: '#facc15' } : (item.config || {}),
      null,
      2
    );

    if (typeof openModal === 'function') openModal('modal-admin-shop-item');
  }

  async function saveShopItem() {
    const mode = document.getElementById('admin-shop-mode').value;
    const id = document.getElementById('admin-shop-id').value.trim();
    const category = document.getElementById('admin-shop-category').value;
    const name = document.getElementById('admin-shop-name').value.trim();
    const description = document.getElementById('admin-shop-desc').value.trim() || null;
    const price = Number(document.getElementById('admin-shop-price').value);
    const weeklyRaw = document.getElementById('admin-shop-weekly').value.trim();
    const maxOwnedRaw = document.getElementById('admin-shop-maxowned').value.trim();
    const cooldownRaw = document.getElementById('admin-shop-cooldown').value.trim();
    const imageUrl = document.getElementById('admin-shop-image').value.trim() || null;
    const sortOrder = Number(document.getElementById('admin-shop-sort').value || 0);
    const isActive = Boolean(document.getElementById('admin-shop-active').checked);

    let configObj;
    try {
      configObj = JSON.parse(document.getElementById('admin-shop-config').value || '{}');
    } catch {
      Api.showToast('JSON de configuração inválido.', '❌');
      return;
    }

    const payload = {
      name,
      description,
      price,
      weeklyLimit: weeklyRaw ? Number(weeklyRaw) : null,
      maxOwned: maxOwnedRaw ? Number(maxOwnedRaw) : null,
      cooldownSeconds: cooldownRaw ? Number(cooldownRaw) : null,
      imageUrl,
      sortOrder,
      isActive,
      config: configObj,
    };

    try {
      const url = mode === 'create' ? '/api/admin/shop/items' : `/api/admin/shop/items/${encodeURIComponent(id)}`;
      const method = mode === 'create' ? 'POST' : 'PATCH';
      if (mode === 'create') {
        payload.id = id;
        payload.category = category;
      }

      const res = await fetch(url, {
        method,
        headers: getAdminHeaders(),
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message || 'Erro ao salvar item.');
      }

      Api.showToast('✅ Item salvo com sucesso!', '🏪');
      if (typeof closeModal === 'function') closeModal('modal-admin-shop-item');
      loadAdminShopItems();
    } catch (err) {
      Api.showToast(err.message || 'Erro ao salvar.', '❌');
    }
  }

  async function toggleShopItemActive(item) {
    try {
      const res = await fetch(`/api/admin/shop/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: getAdminHeaders(),
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error?.message || 'Falha ao atualizar status.');
      Api.showToast(`Item ${!item.isActive ? 'ativado' : 'desativado'}.`, '🏪');
      loadAdminShopItems();
    } catch (err) {
      Api.showToast(err.message, '❌');
    }
  }

  window.loadAdminShopItems = loadAdminShopItems;
})();
