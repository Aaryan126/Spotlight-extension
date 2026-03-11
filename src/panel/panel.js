/**
 * Spotlight Panel
 * Builds and manages the floating overlay UI inside a Shadow DOM.
 */

const SpotlightPanel = {
  root: null,       // Shadow root
  container: null,  // Host element
  panel: null,      // Main panel element
  fab: null,        // Floating action button (collapsed state)
  requestList: null, // Request list container
  requests: [],     // All captured requests
  maxRequests: 500,
  expanded: new Set(), // Set of expanded request IDs
  activeTab: {},    // Map of request ID -> active detail tab
  starred: new Set(),       // Set of starred request IDs (in-session)
  starredKeys: new Set(),   // Set of starred "METHOD|url" keys (for persistence across reload)
  consoleEntries: [],    // All captured console entries
  maxConsoleEntries: 500,
  expandedConsole: new Set(), // Set of expanded console entry IDs
  activeView: 'network', // 'network' | 'console'
  isPaused: false,
  isVisible: true,
  isCollapsed: false,
  isPinned: false,

  _badgeCached: null,

  // Drag state
  _drag: { active: false, startX: 0, startY: 0, startLeft: 0, startTop: 0 },
  // Resize state
  _resize: { active: false, edge: null, startX: 0, startY: 0, startW: 0, startH: 0 },

  /**
   * Initialize the panel inside the given shadow root.
   */
  init(shadowRoot, cssText) {
    this.root = shadowRoot;
    this._cssText = cssText;
    this._buildPanel();
    this._bindEvents();
    this._restoreState();
    this._restoreTheme();
  },

  // ─── Persistence ──────────────────────────────────────────────

  _saveState() {
    try {
      const rect = this.panel.getBoundingClientRect();
      const state = {
        width: this.panel.style.width || null,
        maxHeight: this.panel.style.maxHeight || null,
        left: this.panel.style.left || null,
        top: this.panel.style.top || null,
        // Only save positioned values if user has moved/resized (not defaults)
        hasCustomPosition: this.panel.style.left !== '' && this.panel.style.left !== 'auto',
        isPinned: this.isPinned,
        isCollapsed: this.isCollapsed,
        isPaused: this.isPaused
      };
      chrome.storage?.local?.set({ spotlightPanelState: state });
    } catch { /* ignore */ }
  },

  _restoreState() {
    try {
      chrome.storage?.local?.get(['spotlightPanelState'], (data) => {
        const state = data?.spotlightPanelState;
        if (!state) return;

        // Restore size
        if (state.width) this.panel.style.width = state.width;
        if (state.maxHeight) this.panel.style.maxHeight = state.maxHeight;

        // Restore position
        if (state.hasCustomPosition && state.left && state.top) {
          this.panel.style.left = state.left;
          this.panel.style.top = state.top;
          this.panel.style.right = 'auto';
          this.panel.style.bottom = 'auto';
        }

        // Restore pinned
        if (state.isPinned) {
          this.isPinned = true;
          this._btnPin.classList.add('active');
          this._btnPin.title = 'Unpin position';
          this._titlebar.style.cursor = 'default';
        }

        // Restore collapsed
        if (state.isCollapsed) {
          this.isCollapsed = true;
          this.panel.classList.add('hidden');
          this.fab.classList.remove('hidden');
        }

        // Restore paused
        if (state.isPaused) {
          this.isPaused = true;
          this._btnPause.querySelector('.icon-pause').style.display = 'none';
          this._btnPause.querySelector('.icon-play').style.display = '';
          this._btnPause.title = 'Resume capture';
          this._btnPause.classList.add('active');
        }
      });
    } catch { /* ignore */ }

    // Restore starred keys (method|url)
    try {
      chrome.storage?.local?.get(['spotlightStarred'], (data) => {
        const keys = data?.spotlightStarred;
        if (Array.isArray(keys)) {
          this.starredKeys = new Set(keys);
        }
      });
    } catch { /* ignore */ }
  },

  _saveStarred() {
    try {
      chrome.storage?.local?.set({ spotlightStarred: Array.from(this.starredKeys) });
    } catch { /* ignore */ }
  },

  _buildPanel() {
    // Load CSS
    const style = document.createElement('style');
    style.textContent = this._cssText;
    this.root.appendChild(style);

    // ─── Floating Action Button (collapsed) ───
    this.fab = document.createElement('button');
    this.fab.className = 'spotlight-fab hidden';
    this.fab.innerHTML = '<span style="font-size:16px">S</span><span class="fab-badge" style="display:none">0</span>';
    this.root.appendChild(this.fab);

    // ─── Main Panel ───
    this.panel = document.createElement('div');
    this.panel.className = 'spotlight-panel';

    // Resize handles — all edges and corners
    const edges = ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
    edges.forEach(edge => {
      const handle = document.createElement('div');
      handle.className = 'spotlight-resize spotlight-resize-' + edge;
      handle.dataset.edge = edge;
      this.panel.appendChild(handle);
    });

    // Title bar
    const titlebar = document.createElement('div');
    titlebar.className = 'spotlight-titlebar';
    titlebar.innerHTML = `
      <div class="spotlight-title">
        Spotlight
        <span class="request-count"></span>
      </div>
      <div class="spotlight-controls">
        <button class="btn-pin" title="Pin position">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v6l-2 4v2h10v-2l-2-4V4"/><line x1="12" y1="16" x2="12" y2="22"/><line x1="8" y1="4" x2="16" y2="4"/></svg>
        </button>
        <button class="btn-pause" title="Pause capture">
          <svg class="icon-pause" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>
          <svg class="icon-play" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="display:none"><polygon points="6,4 20,12 6,20"/></svg>
        </button>
        <button class="btn-collapse" title="Minimize">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <button class="btn-clear" title="Clear all">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    `;
    this.panel.appendChild(titlebar);
    this._titlebar = titlebar;

    // View toggle (Network / Console)
    const viewTabs = document.createElement('div');
    viewTabs.className = 'spotlight-view-tabs';
    viewTabs.innerHTML = `
      <button class="view-tab active" data-view="network">Network</button>
      <button class="view-tab" data-view="console">Console</button>
    `;
    this.panel.appendChild(viewTabs);
    this._viewTabs = viewTabs;
    this._viewTabNetwork = viewTabs.querySelector('[data-view="network"]');
    this._viewTabConsole = viewTabs.querySelector('[data-view="console"]');

    // Network filter bar
    const filters = document.createElement('div');
    filters.className = 'spotlight-filters';
    filters.innerHTML = `
      <select class="filter-method" title="Filter by method">
        <option value="ALL">All</option>
        <option value="GET">GET</option>
        <option value="POST">POST</option>
        <option value="PUT">PUT</option>
        <option value="PATCH">PATCH</option>
        <option value="DELETE">DEL</option>
        <option value="OPTIONS">OPT</option>
      </select>
      <select class="filter-status" title="Filter by status">
        <option value="ALL">All</option>
        <option value="2xx">2xx</option>
        <option value="3xx">3xx</option>
        <option value="4xx">4xx</option>
        <option value="5xx">5xx</option>
        <option value="ERR">Error</option>
      </select>
      <input type="text" class="filter-search" placeholder="Filter URL or body..." />
      <span class="filter-count"></span>
    `;
    this.panel.appendChild(filters);
    this._networkFilters = filters;

    // Console filter bar (hidden by default)
    const consoleFilters = document.createElement('div');
    consoleFilters.className = 'spotlight-filters';
    consoleFilters.style.display = 'none';
    consoleFilters.innerHTML = `
      <select class="filter-console-level" title="Filter by level">
        <option value="ALL">All</option>
        <option value="log">LOG</option>
        <option value="info">INFO</option>
        <option value="warn">WARN</option>
        <option value="error">ERROR</option>
        <option value="exception">EXCEPTION</option>
      </select>
      <input type="text" class="filter-console-search" placeholder="Filter messages..." />
      <span class="filter-count console-filter-count"></span>
    `;
    this.panel.appendChild(consoleFilters);
    this._consoleFilters = consoleFilters;
    this._consoleLevelFilter = consoleFilters.querySelector('.filter-console-level');
    this._consoleSearchFilter = consoleFilters.querySelector('.filter-console-search');
    this._consoleFilterCountEl = consoleFilters.querySelector('.console-filter-count');

    // Request list
    this.requestList = document.createElement('div');
    this.requestList.className = 'spotlight-requests';
    this.requestList.innerHTML = `
      <div class="spotlight-empty">
        <div class="empty-icon">\u{1F50D}</div>
        Waiting for API calls...
      </div>
    `;
    this.panel.appendChild(this.requestList);

    this.root.appendChild(this.panel);

    // Store references
    this._fabBadge = this.fab.querySelector('.fab-badge');
    this._countEl = titlebar.querySelector('.request-count');
    this._filterCountEl = filters.querySelector('.filter-count');
    this._methodFilter = filters.querySelector('.filter-method');
    this._statusFilter = filters.querySelector('.filter-status');
    this._searchFilter = filters.querySelector('.filter-search');
    this._btnPin = titlebar.querySelector('.btn-pin');
    this._btnPause = titlebar.querySelector('.btn-pause');
    this._btnClear = titlebar.querySelector('.btn-clear');
    this._btnCollapse = titlebar.querySelector('.btn-collapse');
  },

  _bindEvents() {
    // View tab switching
    this._viewTabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.view-tab');
      if (!tab) return;
      const view = tab.dataset.view;
      if (view === this.activeView) return;

      this.activeView = view;
      this._viewTabNetwork.classList.toggle('active', view === 'network');
      this._viewTabConsole.classList.toggle('active', view === 'console');

      this._networkFilters.style.display = view === 'network' ? '' : 'none';
      this._consoleFilters.style.display = view === 'console' ? '' : 'none';

      this.renderList();
      this._updateCount();
    });

    // Network filter changes
    this._methodFilter.addEventListener('change', () => {
      SpotlightFilters.set('method', this._methodFilter.value);
      this.renderList();
    });

    this._statusFilter.addEventListener('change', () => {
      SpotlightFilters.set('status', this._statusFilter.value);
      this.renderList();
    });

    let searchTimeout;
    this._searchFilter.addEventListener('input', () => {
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(() => {
        SpotlightFilters.set('search', this._searchFilter.value);
        this.renderList();
      }, 150);
    });

    // Console filter changes
    this._consoleLevelFilter.addEventListener('change', () => {
      this.renderList();
    });

    let consoleSearchTimeout;
    this._consoleSearchFilter.addEventListener('input', () => {
      clearTimeout(consoleSearchTimeout);
      consoleSearchTimeout = setTimeout(() => {
        this.renderList();
      }, 150);
    });

    // Pin/unpin position
    this._btnPin.addEventListener('click', (e) => {
      e.stopPropagation();
      this.isPinned = !this.isPinned;
      this._btnPin.classList.toggle('active', this.isPinned);
      this._btnPin.title = this.isPinned ? 'Unpin position' : 'Pin position';
      this._titlebar.style.cursor = this.isPinned ? 'default' : 'grab';
      this._saveState();
    });

    // Pause/resume
    this._btnPause.addEventListener('click', (e) => {
      e.stopPropagation();
      this.isPaused = !this.isPaused;
      this._btnPause.querySelector('.icon-pause').style.display = this.isPaused ? 'none' : '';
      this._btnPause.querySelector('.icon-play').style.display = this.isPaused ? '' : 'none';
      this._btnPause.title = this.isPaused ? 'Resume capture' : 'Pause capture';
      this._btnPause.classList.toggle('active', this.isPaused);
      this._saveState();
    });

    // Clear (clears active view only)
    this._btnClear.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.activeView === 'console') {
        this.consoleEntries = [];
        this.expandedConsole.clear();
      } else {
        this.requests = [];
        this.expanded.clear();
        this.activeTab = {};
      }
      this.renderList();
      this._updateCount();
    });

    // Collapse to FAB
    this._btnCollapse.addEventListener('click', (e) => {
      e.stopPropagation();
      this.isCollapsed = true;
      this.panel.classList.add('hidden');
      this.fab.classList.remove('hidden');
      this._updateFabBadge();
      this._saveState();
    });

    // Expand from FAB
    this.fab.addEventListener('click', () => {
      this.isCollapsed = false;
      this.fab.classList.add('hidden');
      this.panel.classList.remove('hidden');
      this._saveState();
    });

    // Drag to reposition
    this._titlebar.addEventListener('mousedown', (e) => {
      if (e.target.closest('.spotlight-controls')) return;
      if (this.isPinned) return;
      this._drag.active = true;
      this._drag.startX = e.clientX;
      this._drag.startY = e.clientY;
      const rect = this.panel.getBoundingClientRect();
      this._drag.startLeft = rect.left;
      this._drag.startTop = rect.top;
      e.preventDefault();
    });

    // Resize — all edges and corners
    this.panel.querySelectorAll('.spotlight-resize').forEach(handle => {
      handle.addEventListener('mousedown', (e) => {
        this._resize.active = true;
        this._resize.edge = handle.dataset.edge;
        this._resize.startX = e.clientX;
        this._resize.startY = e.clientY;
        const rect = this.panel.getBoundingClientRect();
        this._resize.startW = rect.width;
        this._resize.startH = rect.height;
        this._resize.startLeft = rect.left;
        this._resize.startTop = rect.top;
        e.preventDefault();
      });
    });

    // Shared mousemove/mouseup — attach to document so drag works outside panel
    const onMouseMove = (e) => {
      if (this._drag.active) {
        const dx = e.clientX - this._drag.startX;
        const dy = e.clientY - this._drag.startY;
        this.panel.style.left = (this._drag.startLeft + dx) + 'px';
        this.panel.style.top = (this._drag.startTop + dy) + 'px';
        this.panel.style.right = 'auto';
        this.panel.style.bottom = 'auto';
      }
      if (this._resize.active) {
        const edge = this._resize.edge;
        const dx = e.clientX - this._resize.startX;
        const dy = e.clientY - this._resize.startY;
        let newW = this._resize.startW;
        let newH = this._resize.startH;
        let newLeft = this._resize.startLeft;
        let newTop = this._resize.startTop;

        // Horizontal
        if (edge.includes('left')) {
          newW = Math.max(320, this._resize.startW - dx);
          newLeft = this._resize.startLeft + (this._resize.startW - newW);
        } else if (edge.includes('right')) {
          newW = Math.max(320, this._resize.startW + dx);
        }

        // Vertical
        if (edge.includes('top')) {
          newH = Math.max(200, this._resize.startH - dy);
          newTop = this._resize.startTop + (this._resize.startH - newH);
        } else if (edge.includes('bottom')) {
          newH = Math.max(200, this._resize.startH + dy);
        }

        this.panel.style.width = newW + 'px';
        this.panel.style.maxHeight = newH + 'px';
        this.panel.style.left = newLeft + 'px';
        this.panel.style.top = newTop + 'px';
        this.panel.style.right = 'auto';
        this.panel.style.bottom = 'auto';
      }
    };

    const onMouseUp = () => {
      const wasDragging = this._drag.active;
      const wasResizing = this._resize.active;
      this._drag.active = false;
      this._resize.active = false;
      this._resize.edge = null;
      if (wasDragging || wasResizing) this._saveState();
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  },

  /**
   * Add or update a request.
   */
  addRequest(data) {
    if (this.isPaused && !data.pending) {
      const idx = this.requests.findIndex(r => r.id === data.id);
      if (idx !== -1 && this.requests[idx].pending) {
        this.requests[idx] = data;
        // Update in-place if visible
        if (this.activeView === 'network') {
          const existingRow = this.requestList.querySelector(`[data-id="${data.id}"]`);
          if (existingRow) {
            existingRow.replaceWith(this._buildRow(data));
          }
        }
      }
      return;
    }

    if (this.isPaused) return;

    const existing = this.requests.findIndex(r => r.id === data.id);
    if (existing !== -1) {
      this.requests[existing] = data;
      // Update existing row in-place
      if (this.activeView === 'network') {
        const existingRow = this.requestList.querySelector(`[data-id="${data.id}"]`);
        if (existingRow) {
          existingRow.replaceWith(this._buildRow(data));
        }
      }
    } else {
      this.requests.push(data);
      const persistKey = data.method + '|' + data.url;
      if (this.starredKeys.has(persistKey)) {
        this.starred.add(data.id);
      }
      while (this.requests.length > this.maxRequests) {
        const removed = this.requests.shift();
        this.expanded.delete(removed.id);
        delete this.activeTab[removed.id];
        this.starred.delete(removed.id);
        // Remove oldest row from DOM (oldest is at the top)
        if (this.activeView === 'network' && this.requestList.firstChild) {
          const first = this.requestList.firstChild;
          if (first.dataset?.id === removed.id) first.remove();
        }
      }
      // Append new row to DOM incrementally (newest at bottom)
      if (this.activeView === 'network') {
        if (this._passesNetworkFilter(data)) {
          const empty = this.requestList.querySelector('.spotlight-empty');
          if (empty) empty.remove();
          this.requestList.appendChild(this._buildRow(data));
          this._scrollToBottom();
        }
      }
    }

    this._updateCount();
    this._updateFabBadge();
  },

  /**
   * Add a console entry.
   */
  addConsoleEntry(data) {
    if (this.isPaused) return;

    this.consoleEntries.push(data);

    while (this.consoleEntries.length > this.maxConsoleEntries) {
      const removed = this.consoleEntries.shift();
      this.expandedConsole.delete(removed.id);
      // Remove oldest row from DOM (oldest is at the top)
      if (this.activeView === 'console' && this.requestList.firstChild) {
        const first = this.requestList.firstChild;
        if (first.dataset?.id === removed.id) first.remove();
      }
    }

    // Append new row to DOM incrementally (newest at bottom)
    if (this.activeView === 'console') {
      if (this._passesConsoleFilter(data)) {
        const empty = this.requestList.querySelector('.spotlight-empty');
        if (empty) empty.remove();
        this.requestList.appendChild(this._buildConsoleRow(data));
        this._scrollToBottom();
      }
    }

    this._updateCount();
    this._updateFabBadge();
  },

  /**
   * Quick filter check for a single network request (avoids full array filter).
   */
  _passesNetworkFilter(req) {
    const method = this._methodFilter.value;
    const status = this._statusFilter.value;
    const search = this._searchFilter.value.toLowerCase();

    if (method !== 'ALL' && req.method !== method) return false;
    if (status !== 'ALL') {
      if (status === 'ERR') { if (!req.error) return false; }
      else {
        const s = String(req.status);
        if (!s.startsWith(status.charAt(0))) return false;
      }
    }
    if (search && !(req.url.toLowerCase().includes(search) ||
        (req.requestBody && req.requestBody.toLowerCase().includes(search)) ||
        (req.responseBody && req.responseBody.toLowerCase().includes(search)))) {
      return false;
    }
    return true;
  },

  /**
   * Quick filter check for a single console entry.
   */
  _passesConsoleFilter(entry) {
    const level = this._consoleLevelFilter.value;
    const search = this._consoleSearchFilter.value.toLowerCase();

    if (level !== 'ALL' && entry.level !== level) return false;
    if (search) {
      const haystack = [entry.message, entry.stack, entry.source?.file]
        .filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  },

  _updateCount() {
    if (this.activeView === 'console') {
      const total = this.consoleEntries.length;
      this._countEl.textContent = `(${total})`;

      // Only compute filtered count if filters are active
      const levelFilter = this._consoleLevelFilter.value;
      const searchFilter = this._consoleSearchFilter.value;
      if (levelFilter !== 'ALL' || searchFilter) {
        const filtered = this._lastFilteredCount != null ? this._lastFilteredCount : this._filterConsoleEntries().length;
        this._consoleFilterCountEl.textContent = `${filtered}/${total}`;
      } else {
        this._consoleFilterCountEl.textContent = '';
      }
    } else {
      const total = this.requests.length;
      this._countEl.textContent = `(${total})`;

      const method = this._methodFilter.value;
      const status = this._statusFilter.value;
      const search = this._searchFilter.value;
      if (method !== 'ALL' || status !== 'ALL' || search) {
        const filtered = SpotlightFilters.apply(this.requests).length;
        this._filterCountEl.textContent = `${filtered}/${total}`;
      } else {
        this._filterCountEl.textContent = '';
      }
    }

    // Throttle background messages — at most once per 500ms
    if (!this._countMsgTimeout) {
      this._countMsgTimeout = setTimeout(() => {
        this._countMsgTimeout = null;
        try {
          const count = this.requests.length + this.consoleEntries.length;
          chrome.runtime?.sendMessage({ type: 'spotlight:request_count', count });
        } catch { /* ignore */ }
      }, 500);
    }
  },

  _updateFabBadge() {
    const count = this.requests.length + this.consoleEntries.length;
    if (count === this._badgeCached) return;
    this._badgeCached = count;
    const badge = this._fabBadge;
    if (!badge) return;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.style.display = count > 0 ? '' : 'none';
  },

  /**
   * Render the active view's list.
   */
  renderList() {
    if (this.activeView === 'console') {
      this._renderConsoleList();
    } else {
      this._renderNetworkList();
    }
    this._updateCount();
  },

  _renderNetworkList() {
    const filtered = SpotlightFilters.apply(this.requests);

    if (filtered.length === 0) {
      const msg = this.requests.length === 0
        ? 'Waiting for API calls...'
        : 'No requests match filters';
      this.requestList.innerHTML = `<div class="spotlight-empty">${msg}</div>`;
      return;
    }

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < filtered.length; i++) {
      fragment.appendChild(this._buildRow(filtered[i]));
    }

    this.requestList.innerHTML = '';
    this.requestList.appendChild(fragment);
    this._scrollToBottom();
  },

  _renderConsoleList() {
    const filtered = this._filterConsoleEntries();
    this._lastFilteredCount = filtered.length;

    if (filtered.length === 0) {
      const msg = this.consoleEntries.length === 0
        ? 'Waiting for console output...'
        : 'No entries match filters';
      this.requestList.innerHTML = `<div class="spotlight-empty">${msg}</div>`;
      return;
    }

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < filtered.length; i++) {
      fragment.appendChild(this._buildConsoleRow(filtered[i]));
    }

    this.requestList.innerHTML = '';
    this.requestList.appendChild(fragment);
    this._scrollToBottom();
  },

  _filterConsoleEntries() {
    const levelFilter = this._consoleLevelFilter.value;
    const searchFilter = this._consoleSearchFilter.value.toLowerCase();

    return this.consoleEntries.filter(entry => {
      if (levelFilter !== 'ALL' && entry.level !== levelFilter) return false;
      if (searchFilter) {
        const haystack = [
          entry.message,
          entry.stack,
          entry.source?.file
        ].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(searchFilter)) return false;
      }
      return true;
    });
  },

  _buildConsoleRow(entry) {
    const isExpanded = this.expandedConsole.has(entry.id);
    const row = document.createElement('div');
    row.className = 'console-row' + (isExpanded ? ' expanded' : '') +
      (entry.level === 'exception' ? ' console-exception' : '');
    row.dataset.id = entry.id;

    const summary = document.createElement('div');
    summary.className = 'console-summary';

    // Level badge
    const levelBadge = document.createElement('span');
    levelBadge.className = 'console-level-badge level-' + entry.level;
    const levelLabels = { log: 'LOG', info: 'INFO', warn: 'WARN', error: 'ERR', exception: 'EXC' };
    levelBadge.textContent = levelLabels[entry.level] || entry.level.toUpperCase();

    // Message preview
    const messageEl = document.createElement('span');
    messageEl.className = 'console-message';
    messageEl.textContent = entry.message;
    messageEl.title = entry.message;

    // Timestamp
    const timeEl = document.createElement('span');
    timeEl.className = 'console-timestamp';
    timeEl.textContent = this._formatTimestamp(entry.timestamp);

    summary.appendChild(levelBadge);
    summary.appendChild(messageEl);

    // Source file (for exceptions)
    if (entry.source?.file) {
      const sourceEl = document.createElement('span');
      sourceEl.className = 'console-source';
      const filename = entry.source.file.split('/').pop();
      sourceEl.textContent = filename + ':' + (entry.source.line || '?');
      sourceEl.title = entry.source.file + ':' + entry.source.line + ':' + entry.source.column;
      summary.appendChild(sourceEl);
    }

    summary.appendChild(timeEl);

    summary.addEventListener('click', () => {
      if (this.expandedConsole.has(entry.id)) {
        this.expandedConsole.delete(entry.id);
      } else {
        this.expandedConsole.add(entry.id);
      }
      this.renderList();
    });

    row.appendChild(summary);

    if (isExpanded) {
      row.appendChild(this._buildConsoleDetail(entry));
    }

    return row;
  },

  _buildConsoleDetail(entry) {
    const detail = document.createElement('div');
    detail.className = 'console-detail';

    // Render each argument
    entry.args.forEach((arg) => {
      const argContainer = document.createElement('div');
      argContainer.className = 'console-arg';

      if (arg.type === 'object') {
        argContainer.appendChild(SpotlightJSON.render(arg.value));
      } else if (arg.type === 'error') {
        const errorEl = document.createElement('div');
        errorEl.className = 'console-error-message';
        errorEl.textContent = arg.value;
        argContainer.appendChild(errorEl);
        if (arg.stack) {
          const stackEl = document.createElement('pre');
          stackEl.className = 'console-stack';
          stackEl.textContent = arg.stack;
          argContainer.appendChild(stackEl);
        }
      } else {
        const textEl = document.createElement('span');
        textEl.className = 'plain-text';
        textEl.textContent = arg.value;
        argContainer.appendChild(textEl);
      }

      detail.appendChild(argContainer);
    });

    // Stack trace (for exceptions without inline stack)
    if (entry.stack && !entry.args.some(a => a.stack)) {
      const stackSection = document.createElement('div');
      stackSection.className = 'console-stack-section';
      const stackTitle = document.createElement('div');
      stackTitle.className = 'detail-section-title';
      stackTitle.textContent = 'STACK TRACE';
      stackSection.appendChild(stackTitle);
      const stackPre = document.createElement('pre');
      stackPre.className = 'console-stack';
      stackPre.textContent = entry.stack;
      stackSection.appendChild(stackPre);
      detail.appendChild(stackSection);
    }

    // Source location (for exceptions)
    if (entry.source) {
      const sourceSection = document.createElement('div');
      sourceSection.className = 'console-source-section';
      const sourceTitle = document.createElement('div');
      sourceTitle.className = 'detail-section-title';
      sourceTitle.textContent = 'SOURCE';
      sourceSection.appendChild(sourceTitle);
      const sourceText = document.createElement('div');
      sourceText.className = 'plain-text';
      sourceText.textContent = `${entry.source.file || 'unknown'}:${entry.source.line || '?'}:${entry.source.column || '?'}`;
      sourceSection.appendChild(sourceText);
      detail.appendChild(sourceSection);
    }

    return detail;
  },

  _formatTimestamp(perfTimestamp) {
    const wallTime = new Date(performance.timeOrigin + perfTimestamp);
    return wallTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  },

  _buildRow(req) {
    const isExpanded = this.expanded.has(req.id);
    const row = document.createElement('div');
    row.className = 'request-row' + (isExpanded ? ' expanded' : '') + (req.pending ? ' pending' : '');
    row.dataset.id = req.id;

    // Summary row
    const summary = document.createElement('div');
    summary.className = 'request-summary';

    // Star toggle
    const isStarred = this.starred.has(req.id);
    const starBtn = document.createElement('span');
    starBtn.className = 'request-star' + (isStarred ? ' starred' : '');
    starBtn.innerHTML = isStarred
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>';
    starBtn.title = isStarred ? 'Unstar' : 'Star';
    starBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const persistKey = req.method + '|' + req.url;
      if (this.starred.has(req.id)) {
        this.starred.delete(req.id);
        this.starredKeys.delete(persistKey);
        starBtn.classList.remove('starred');
        starBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>';
        starBtn.title = 'Star';
      } else {
        this.starred.add(req.id);
        this.starredKeys.add(persistKey);
        starBtn.classList.add('starred');
        starBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>';
        starBtn.title = 'Unstar';
      }
      this._saveStarred();
    });

    // Method badge
    const method = document.createElement('span');
    method.className = 'method-badge ' + req.method.toLowerCase();
    method.textContent = req.method;

    // URL
    const urlEl = document.createElement('span');
    urlEl.className = 'request-url';
    try {
      const u = new URL(req.url, window.location.origin);
      urlEl.innerHTML = `<span class="url-domain">${this._escapeHtml(u.host)}</span><span class="url-path">${this._escapeHtml(u.pathname + u.search)}</span>`;
    } catch {
      urlEl.textContent = req.url;
    }
    urlEl.title = req.url;

    // Status badge
    const status = document.createElement('span');
    if (req.pending) {
      status.className = 'status-badge pending';
      status.textContent = '...';
    } else if (req.error) {
      status.className = 'status-badge error';
      status.textContent = 'ERR';
    } else {
      const s = req.status;
      const cls = s >= 500 ? 's5xx' : s >= 400 ? 's4xx' : s >= 300 ? 's3xx' : s >= 200 ? 's2xx' : 's0';
      status.className = 'status-badge ' + cls;
      status.textContent = s || '0';
    }

    // Duration
    const duration = document.createElement('span');
    duration.className = 'request-duration';
    duration.textContent = req.pending ? '' : (req.duration >= 1000 ? (req.duration / 1000).toFixed(1) + 's' : req.duration + 'ms');

    summary.appendChild(starBtn);
    summary.appendChild(method);
    summary.appendChild(urlEl);
    summary.appendChild(status);
    summary.appendChild(duration);

    summary.addEventListener('click', (e) => {
      // Don't toggle expand when clicking the star
      if (e.target.closest('.request-star')) return;
      if (this.expanded.has(req.id)) {
        this.expanded.delete(req.id);
      } else {
        this.expanded.add(req.id);
        if (!this.activeTab[req.id]) this.activeTab[req.id] = 'response';
      }
      this.renderList();
    });

    row.appendChild(summary);

    // Expanded detail view
    if (isExpanded) {
      row.appendChild(this._buildDetail(req));
    }

    return row;
  },

  _buildDetail(req) {
    const detail = document.createElement('div');
    detail.className = 'request-detail';
    detail.style.maxHeight = '400px';
    detail.style.overflow = 'hidden';

    const currentTab = this.activeTab[req.id] || 'response';

    // Tabs
    const tabs = document.createElement('div');
    tabs.className = 'detail-tabs';

    const tabDefs = [
      { key: 'response', label: 'Response' },
      { key: 'request', label: 'Request' },
      { key: 'headers', label: 'Headers' }
    ];

    tabDefs.forEach(t => {
      const btn = document.createElement('button');
      btn.className = 'detail-tab' + (currentTab === t.key ? ' active' : '');
      btn.textContent = t.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.activeTab[req.id] = t.key;
        this.renderList();
      });
      tabs.appendChild(btn);
    });

    // Spacer to push close button to right
    const spacer = document.createElement('div');
    spacer.style.flex = '1';
    tabs.appendChild(spacer);

    // Close button
    const closeBtn = document.createElement('button');
    closeBtn.className = 'detail-tab detail-close';
    closeBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    closeBtn.title = 'Close';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.expanded.delete(req.id);
      this.renderList();
    });
    tabs.appendChild(closeBtn);

    detail.appendChild(tabs);

    // Tab content
    const content = document.createElement('div');
    content.className = 'detail-content';

    switch (currentTab) {
      case 'response':
        content.appendChild(this._buildBodyView(req.responseBody, req, 'response'));
        break;
      case 'request':
        content.appendChild(this._buildBodyView(req.requestBody, req, 'request'));
        break;
      case 'headers':
        content.appendChild(this._buildHeadersView(req));
        break;
    }

    detail.appendChild(content);
    return detail;
  },

  _buildBodyView(body, req, type) {
    const container = document.createElement('div');

    // Response tab: Copy + cURL + Replay buttons
    if (type === 'response') {
      if (body) {
        const copyBtn = document.createElement('button');
        copyBtn.className = 'btn-copy';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          navigator.clipboard.writeText(body).then(() => {
            copyBtn.textContent = 'Copied!';
            copyBtn.classList.add('copied');
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
              copyBtn.classList.remove('copied');
            }, 1500);
          }).catch(() => {});
        });
        container.appendChild(copyBtn);
      }

      const curlBtn = document.createElement('button');
      curlBtn.className = 'btn-copy';
      curlBtn.textContent = 'cURL';
      curlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const curl = this._buildCurl(req);
        navigator.clipboard.writeText(curl).then(() => {
          curlBtn.textContent = 'Copied!';
          curlBtn.classList.add('copied');
          setTimeout(() => {
            curlBtn.textContent = 'cURL';
            curlBtn.classList.remove('copied');
          }, 1500);
        }).catch(() => {});
      });
      container.appendChild(curlBtn);

      const replayBtn = document.createElement('button');
      replayBtn.className = 'btn-copy';
      replayBtn.textContent = 'Replay';
      replayBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        replayBtn.textContent = 'Replaying...';
        replayBtn.classList.add('copied');
        this._replayRequest(req).then(() => {
          replayBtn.textContent = 'Replayed!';
          setTimeout(() => {
            replayBtn.textContent = 'Replay';
            replayBtn.classList.remove('copied');
          }, 1500);
        });
      });
      container.appendChild(replayBtn);
    }

    // Request tab: just Copy if there's a body
    if (type === 'request' && body) {
      const copyBtn = document.createElement('button');
      copyBtn.className = 'btn-copy';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(body).then(() => {
          copyBtn.textContent = 'Copied!';
          copyBtn.classList.add('copied');
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('copied');
          }, 1500);
        }).catch(() => {});
      });
      container.appendChild(copyBtn);
    }

    container.appendChild(SpotlightJSON.render(body));
    return container;
  },

  _buildHeadersView(req) {
    const container = document.createElement('div');

    // General info
    const general = document.createElement('div');
    general.className = 'detail-section';
    general.innerHTML = `<div class="detail-section-title">General</div>`;
    const gt = document.createElement('table');
    gt.className = 'headers-table';
    gt.innerHTML = `
      <tr><td class="header-name">URL</td><td class="header-value">${this._escapeHtml(req.url)}</td></tr>
      <tr><td class="header-name">Method</td><td class="header-value">${req.method}</td></tr>
      <tr><td class="header-name">Status</td><td class="header-value">${req.status} ${req.statusText || ''}</td></tr>
      <tr><td class="header-name">Type</td><td class="header-value">${req.type}</td></tr>
      <tr><td class="header-name">Duration</td><td class="header-value">${req.duration}ms</td></tr>
    `;
    general.appendChild(gt);
    container.appendChild(general);

    // Request headers
    const reqHeaders = Object.keys(req.requestHeaders || {});
    if (reqHeaders.length > 0) {
      const section = document.createElement('div');
      section.className = 'detail-section';
      section.innerHTML = `<div class="detail-section-title">Request Headers</div>`;
      const table = document.createElement('table');
      table.className = 'headers-table';
      reqHeaders.forEach(k => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td class="header-name">${this._escapeHtml(k)}</td><td class="header-value">${this._escapeHtml(req.requestHeaders[k])}</td>`;
        table.appendChild(tr);
      });
      section.appendChild(table);
      container.appendChild(section);
    }

    // Response headers
    const resHeaders = Object.keys(req.responseHeaders || {});
    if (resHeaders.length > 0) {
      const section = document.createElement('div');
      section.className = 'detail-section';
      section.innerHTML = `<div class="detail-section-title">Response Headers</div>`;
      const table = document.createElement('table');
      table.className = 'headers-table';
      resHeaders.forEach(k => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td class="header-name">${this._escapeHtml(k)}</td><td class="header-value">${this._escapeHtml(req.responseHeaders[k])}</td>`;
        table.appendChild(tr);
      });
      section.appendChild(table);
      container.appendChild(section);
    }

    if (reqHeaders.length === 0 && resHeaders.length === 0) {
      container.innerHTML = '<div class="detail-empty">No headers captured</div>';
    }

    return container;
  },

  _buildCurl(req) {
    // Escape for Windows cmd: wrap in double quotes, escape inner double quotes with \"
    const esc = (s) => '"' + s.replace(/"/g, '\\"') + '"';

    // Resolve relative URLs to absolute
    let fullUrl = req.url;
    try {
      fullUrl = new URL(req.url, window.location.origin).href;
    } catch { /* use as-is if URL parsing fails */ }

    let parts = ['curl'];
    parts.push(esc(fullUrl));

    if (req.method !== 'GET') {
      parts.push('-X ' + req.method);
    }

    const headers = req.requestHeaders || {};
    const headerKeys = Object.keys(headers);
    headerKeys.forEach(k => {
      parts.push('-H ' + esc(k + ': ' + headers[k]));
    });

    if (req.requestBody && req.requestBody !== '[FormData]' && req.requestBody !== '[Binary data]') {
      const hasContentType = headerKeys.some(k => k.toLowerCase() === 'content-type');
      if (!hasContentType) {
        try {
          JSON.parse(req.requestBody);
          parts.push('-H ' + esc('Content-Type: application/json'));
        } catch { /* not JSON, skip */ }
      }
      parts.push('-d ' + esc(req.requestBody));
    }

    return parts.join(' ');
  },

  async _replayRequest(req) {
    // Replay using __spotlight_replay_inplace__ which calls originalFetch
    // (bypasses interception so no duplicate entry is created)
    try {
      const fullUrl = (() => {
        try { return new URL(req.url, window.location.origin).href; } catch { return req.url; }
      })();

      const options = {
        method: req.method || 'GET',
        headers: req.requestHeaders || {}
      };

      if (req.requestBody && req.requestBody !== '[FormData]' && req.requestBody !== '[Binary data]') {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(options.method)) {
          options.body = req.requestBody;
        }
      }

      // Dispatch to interceptor's originalFetch via a special event
      const resultPromise = new Promise((resolve) => {
        const handler = (e) => {
          window.removeEventListener('__spotlight_replay_result__', handler);
          resolve(e.detail);
        };
        window.addEventListener('__spotlight_replay_result__', handler);
        // Timeout fallback
        setTimeout(() => {
          window.removeEventListener('__spotlight_replay_result__', handler);
          resolve(null);
        }, 30000);
      });

      window.dispatchEvent(new CustomEvent('__spotlight_replay_inplace__', {
        detail: JSON.parse(JSON.stringify({ url: fullUrl, method: options.method, headers: options.headers, body: options.body || null }))
      }));

      const result = await resultPromise;
      if (!result) return;

      // Update the existing request data in-place
      const idx = this.requests.findIndex(r => r.id === req.id);
      if (idx !== -1) {
        this.requests[idx] = {
          ...this.requests[idx],
          status: result.status,
          statusText: result.statusText,
          responseHeaders: result.responseHeaders || {},
          responseBody: result.responseBody,
          duration: result.duration,
          pending: false,
          error: result.error || null
        };

        // Re-render this row in-place
        const existingRow = this.requestList.querySelector(`[data-id="${req.id}"]`);
        if (existingRow) {
          existingRow.replaceWith(this._buildRow(this.requests[idx]));
        }
      }
    } catch { /* ignore */ }
  },

  _scrollToBottom() {
    // Only auto-scroll if user is already near the bottom (within 80px)
    const el = this.requestList;
    const isNearBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 80;
    if (isNearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  },

  _escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  /**
   * Set dark or light theme.
   */
  setTheme(dark) {
    this.panel.classList.toggle('dark', dark);
    this.fab.classList.toggle('dark', dark);
  },

  _restoreTheme() {
    try {
      chrome.storage?.local?.get(['spotlightDarkMode'], (data) => {
        if (data?.spotlightDarkMode === true) {
          this.setTheme(true);
        }
      });
    } catch { /* ignore */ }

    // Listen for storage changes so theme updates live
    try {
      chrome.storage?.onChanged?.addListener((changes, area) => {
        if (area === 'local' && changes.spotlightDarkMode) {
          this.setTheme(changes.spotlightDarkMode.newValue === true);
        }
      });
    } catch { /* ignore */ }
  },

  /**
   * Show or hide the panel.
   */
  setVisibility(visible) {
    this.isVisible = visible;
    if (visible) {
      if (this.isCollapsed) {
        this.fab.classList.remove('hidden');
      } else {
        this.panel.classList.remove('hidden');
      }
    } else {
      this.panel.classList.add('hidden');
      this.fab.classList.add('hidden');
    }
  }
};
