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
  isVisible: false,
  isCollapsed: false,
  isPinned: false,

  _badgeCached: null,

  // Storage & Cookies
  storageData: { local: [], session: [] },
  activeStorageType: 'local',
  cookieData: [],
  // WebSocket
  wsConnections: {},  // Map of wsId -> { id, url, readyState, messages[], startTime, duration, protocol, error }
  // Waterfall
  waterfallMode: false,
  _waterfallRenderTimer: null,
  // Diff
  diffSelected: new Set(), // request IDs selected for diff (max 2)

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
        <button class="btn-export" title="Export data">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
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
      <button class="view-tab" data-view="storage">Storage</button>
      <button class="view-tab" data-view="cookies">Cookies</button>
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
        <option value="WS">WS</option>
        <option value="GQL">GQL</option>
      </select>
      <select class="filter-status" title="Filter by status">
        <option value="ALL">All</option>
        <option value="2xx">2xx</option>
        <option value="3xx">3xx</option>
        <option value="4xx">4xx</option>
        <option value="5xx">5xx</option>
        <option value="ERR">Error</option>
      </select>
      <input type="text" class="filter-search" placeholder="Filter... or /regex/i" />
      <span class="filter-count"></span>
      <button class="btn-waterfall" title="Toggle waterfall view">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="3" y1="6" x2="15" y2="6"/><line x1="6" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="12" y2="18"/></svg>
      </button>
    `;
    this.panel.appendChild(filters);
    this._networkFilters = filters;
    this._btnWaterfall = filters.querySelector('.btn-waterfall');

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
      <input type="text" class="filter-console-search" placeholder="Filter... or /regex/i" />
      <span class="filter-count console-filter-count"></span>
    `;
    this.panel.appendChild(consoleFilters);
    this._consoleFilters = consoleFilters;
    this._consoleLevelFilter = consoleFilters.querySelector('.filter-console-level');
    this._consoleSearchFilter = consoleFilters.querySelector('.filter-console-search');
    this._consoleFilterCountEl = consoleFilters.querySelector('.console-filter-count');

    // Storage filter bar (hidden by default)
    const storageFilters = document.createElement('div');
    storageFilters.className = 'spotlight-filters';
    storageFilters.style.display = 'none';
    storageFilters.innerHTML = `
      <select class="filter-storage-type" title="Storage type">
        <option value="local">localStorage</option>
        <option value="session">sessionStorage</option>
      </select>
      <input type="text" class="filter-storage-search" placeholder="Filter keys..." />
      <button class="btn-filter-action" title="Refresh">Refresh</button>
      <button class="btn-filter-action" title="Add item">+ Add</button>
    `;
    this.panel.appendChild(storageFilters);
    this._storageFilters = storageFilters;
    this._storageTypeFilter = storageFilters.querySelector('.filter-storage-type');
    this._storageSearchFilter = storageFilters.querySelector('.filter-storage-search');
    this._storageRefreshBtn = storageFilters.querySelectorAll('.btn-filter-action')[0];
    this._storageAddBtn = storageFilters.querySelectorAll('.btn-filter-action')[1];

    // Cookies filter bar (hidden by default)
    const cookieFilters = document.createElement('div');
    cookieFilters.className = 'spotlight-filters';
    cookieFilters.style.display = 'none';
    cookieFilters.innerHTML = `
      <input type="text" class="filter-cookie-search" placeholder="Filter cookies..." />
      <button class="btn-filter-action" title="Refresh">Refresh</button>
    `;
    this.panel.appendChild(cookieFilters);
    this._cookieFilters = cookieFilters;
    this._cookieSearchFilter = cookieFilters.querySelector('.filter-cookie-search');
    this._cookieRefreshBtn = cookieFilters.querySelector('.btn-filter-action');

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

    // Start hidden by default (user activates via popup or shortcut)
    this.panel.classList.add('hidden');
    this.fab.classList.add('hidden');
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
    this._btnExport = titlebar.querySelector('.btn-export');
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
      this._viewTabs.querySelectorAll('.view-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.view === view);
      });

      this._networkFilters.style.display = view === 'network' ? '' : 'none';
      this._consoleFilters.style.display = view === 'console' ? '' : 'none';
      this._storageFilters.style.display = view === 'storage' ? '' : 'none';
      this._cookieFilters.style.display = view === 'cookies' ? '' : 'none';

      if (view === 'storage') this._refreshStorage();
      if (view === 'cookies') this._refreshCookies();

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
        const val = this._searchFilter.value;
        SpotlightFilters.set('search', val);
        // Visual indicator for regex mode
        this._searchFilter.classList.remove('regex-active', 'regex-invalid');
        const rm = val.match(/^\/(.+)\/([gimsuy]*)$/);
        if (rm) {
          try { new RegExp(rm[1], rm[2] || undefined); this._searchFilter.classList.add('regex-active'); }
          catch { this._searchFilter.classList.add('regex-invalid'); }
        }
        this.renderList();
      }, 150);
    });

    // Waterfall toggle
    this._btnWaterfall.addEventListener('click', (e) => {
      e.stopPropagation();
      this.waterfallMode = !this.waterfallMode;
      this._btnWaterfall.classList.toggle('active', this.waterfallMode);
      this.renderList();
    });

    // Console filter changes
    this._consoleLevelFilter.addEventListener('change', () => {
      this.renderList();
    });

    let consoleSearchTimeout;
    this._consoleSearchFilter.addEventListener('input', () => {
      clearTimeout(consoleSearchTimeout);
      consoleSearchTimeout = setTimeout(() => {
        const val = this._consoleSearchFilter.value;
        this._consoleSearchFilter.classList.remove('regex-active', 'regex-invalid');
        const rm = val.match(/^\/(.+)\/([gimsuy]*)$/);
        if (rm) {
          try { new RegExp(rm[1], rm[2] || undefined); this._consoleSearchFilter.classList.add('regex-active'); }
          catch { this._consoleSearchFilter.classList.add('regex-invalid'); }
        }
        this.renderList();
      }, 150);
    });

    // Storage filter changes
    this._storageTypeFilter.addEventListener('change', () => {
      this.activeStorageType = this._storageTypeFilter.value;
      this.renderList();
    });

    let storageSearchTimeout;
    this._storageSearchFilter.addEventListener('input', () => {
      clearTimeout(storageSearchTimeout);
      storageSearchTimeout = setTimeout(() => this.renderList(), 150);
    });

    this._storageRefreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._refreshStorage();
    });

    this._storageAddBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._showStorageAddDialog();
    });

    // Cookie filter changes
    let cookieSearchTimeout;
    this._cookieSearchFilter.addEventListener('input', () => {
      clearTimeout(cookieSearchTimeout);
      cookieSearchTimeout = setTimeout(() => this.renderList(), 150);
    });

    this._cookieRefreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._refreshCookies();
    });

    // Export
    this._btnExport.addEventListener('click', (e) => {
      e.stopPropagation();
      this._exportData();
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
      } else if (this.activeView === 'network') {
        this.requests = [];
        this.expanded.clear();
        this.activeTab = {};
        this.diffSelected.clear();
        this.wsConnections = {};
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
          if (this.waterfallMode) {
            this._scheduleWaterfallRender();
          } else {
            const existingRow = this.requestList.querySelector(`[data-id="${data.id}"]`);
            if (existingRow) {
              existingRow.replaceWith(this._buildRow(data));
            }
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
        if (this.waterfallMode) {
          this._scheduleWaterfallRender();
        } else {
          const existingRow = this.requestList.querySelector(`[data-id="${data.id}"]`);
          if (existingRow) {
            existingRow.replaceWith(this._buildRow(data));
          }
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
        if (this.waterfallMode) {
          this._scheduleWaterfallRender();
        } else if (this._passesNetworkFilter(data)) {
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
   * Handle a WebSocket lifecycle event (connecting, open, close, error).
   */
  addWebSocket(data) {
    if (this.isPaused && data.event !== 'close' && data.event !== 'error') return;

    let conn = this.wsConnections[data.id];

    if (!conn) {
      // New WS connection — add to requests array as a special entry
      conn = {
        id: data.id,
        type: 'ws',
        method: 'WS',
        url: data.url,
        status: 0,
        statusText: 'Connecting',
        requestHeaders: {},
        responseHeaders: {},
        requestBody: null,
        responseBody: null,
        startTime: data.startTime,
        duration: 0,
        pending: true,
        error: null,
        wsMessages: [],
        wsReadyState: 0,
        wsProtocol: '',
        wsMsgSentCount: 0,
        wsMsgReceivedCount: 0
      };
      this.wsConnections[data.id] = conn;
      this.requests.push(conn);

      while (this.requests.length > this.maxRequests) {
        const removed = this.requests.shift();
        this.expanded.delete(removed.id);
        delete this.activeTab[removed.id];
        this.starred.delete(removed.id);
        if (removed.type === 'ws') delete this.wsConnections[removed.id];
      }

      if (this.activeView === 'network') {
        if (this._passesNetworkFilter(conn)) {
          const empty = this.requestList.querySelector('.spotlight-empty');
          if (empty) empty.remove();
          this.requestList.appendChild(this._buildRow(conn));
          this._scrollToBottom();
        }
      }
    }

    // Update connection state
    if (data.event === 'open') {
      conn.status = 101;
      conn.statusText = 'Connected';
      conn.pending = false;
      conn.wsReadyState = 1;
      conn.wsProtocol = data.protocol || '';
    } else if (data.event === 'close') {
      conn.statusText = 'Closed';
      conn.pending = false;
      conn.wsReadyState = 3;
      conn.duration = data.duration || Math.round(performance.now() - conn.startTime);
      if (data.code && data.code !== 1000) {
        conn.error = `Close ${data.code}: ${data.reason || 'Abnormal'}`;
      }
    } else if (data.event === 'error') {
      conn.statusText = 'Error';
      conn.pending = false;
      conn.error = 'WebSocket error';
      conn.wsReadyState = data.readyState;
    }

    // Update existing row in-place
    if (this.activeView === 'network') {
      if (this.waterfallMode) {
        this._scheduleWaterfallRender();
      } else {
        const existingRow = this.requestList.querySelector(`[data-id="${data.id}"]`);
        if (existingRow) {
          existingRow.replaceWith(this._buildRow(conn));
        }
      }
    }

    this._updateCount();
    this._updateFabBadge();
  },

  /**
   * Handle a WebSocket message (sent or received).
   */
  addWebSocketMessage(data) {
    const conn = this.wsConnections[data.wsId];
    if (!conn) return;

    const msg = {
      direction: data.direction,
      data: data.data,
      timestamp: data.timestamp,
      size: data.size || 0
    };

    conn.wsMessages.push(msg);
    if (data.direction === 'sent') conn.wsMsgSentCount++;
    else conn.wsMsgReceivedCount++;

    // Cap messages per connection at 500
    while (conn.wsMessages.length > 500) {
      conn.wsMessages.shift();
    }

    // Build a summary for responseBody (so search works)
    conn.responseBody = `${conn.wsMsgReceivedCount} received, ${conn.wsMsgSentCount} sent`;

    // Update the row if expanded and on messages tab
    if (this.activeView === 'network' && this.expanded.has(data.wsId) && this.activeTab[data.wsId] === 'messages') {
      const existingRow = this.requestList.querySelector(`[data-id="${data.wsId}"]`);
      if (existingRow) {
        existingRow.replaceWith(this._buildRow(conn));
      }
    } else if (this.activeView === 'network') {
      // Update the summary badge (message count)
      const existingRow = this.requestList.querySelector(`[data-id="${data.wsId}"]`);
      if (existingRow) {
        const countEl = existingRow.querySelector('.ws-msg-count');
        if (countEl) {
          countEl.textContent = `${conn.wsMessages.length} msgs`;
        }
      }
    }
  },

  /**
   * Quick filter check for a single network request (avoids full array filter).
   */
  _passesNetworkFilter(req) {
    const method = this._methodFilter.value;
    const status = this._statusFilter.value;
    const search = this._searchFilter.value.toLowerCase();

    if (method !== 'ALL') {
      if (method === 'WS') { if (req.type !== 'ws') return false; }
      else if (method === 'GQL') { if (!this._parseGraphQL(req)) return false; }
      else if (req.method !== method) return false;
    }
    if (status !== 'ALL' && req.type !== 'ws') {
      if (status === 'ERR') { if (!req.error) return false; }
      else {
        const s = String(req.status);
        if (!s.startsWith(status.charAt(0))) return false;
      }
    }
    if (search) {
      // Include GraphQL operation name in search
      const gqlInfo = this._parseGraphQL(req);
      const gqlText = gqlInfo ? `${gqlInfo.operationType} ${gqlInfo.operationName}` : '';
      const haystack = [req.url, req.requestBody, req.responseBody, gqlText].filter(Boolean).join(' ');
      // Also search WS messages
      if (req.type === 'ws' && req.wsMessages) {
        const msgText = req.wsMessages.map(m => m.data).join(' ');
        if (!SpotlightFilters.searchMatches(haystack) && !SpotlightFilters.searchMatches(msgText)) return false;
      } else if (!SpotlightFilters.searchMatches(haystack)) {
        return false;
      }
    }
    return true;
  },

  /**
   * Quick filter check for a single console entry.
   */
  _passesConsoleFilter(entry) {
    const level = this._consoleLevelFilter.value;
    const search = this._consoleSearchFilter.value;

    if (level !== 'ALL' && entry.level !== level) return false;
    if (search) {
      const haystack = [entry.message, entry.stack, entry.source?.file]
        .filter(Boolean).join(' ');
      if (!SpotlightFilters.testSearch(search, haystack)) return false;
    }
    return true;
  },

  _updateCount() {
    if (this.activeView === 'console') {
      const total = this.consoleEntries.length;
      this._countEl.textContent = `(${total})`;
      const levelFilter = this._consoleLevelFilter.value;
      const searchFilter = this._consoleSearchFilter.value;
      if (levelFilter !== 'ALL' || searchFilter) {
        const filtered = this._lastFilteredCount != null ? this._lastFilteredCount : this._filterConsoleEntries().length;
        this._consoleFilterCountEl.textContent = `${filtered}/${total}`;
      } else {
        this._consoleFilterCountEl.textContent = '';
      }
    } else if (this.activeView === 'storage') {
      const items = this.storageData[this.activeStorageType] || [];
      this._countEl.textContent = `(${items.length})`;
    } else if (this.activeView === 'cookies') {
      this._countEl.textContent = `(${this.cookieData.length})`;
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
    } else if (this.activeView === 'storage') {
      this._renderStorageList();
    } else if (this.activeView === 'cookies') {
      this._renderCookieList();
    } else {
      this._renderNetworkList();
    }
    this._updateCount();
  },

  _scheduleWaterfallRender() {
    if (this._waterfallRenderTimer) return;
    this._waterfallRenderTimer = setTimeout(() => {
      this._waterfallRenderTimer = null;
      if (this.activeView === 'network' && this.waterfallMode) {
        this._renderNetworkList();
      }
    }, 100);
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

    if (this.waterfallMode) {
      this._renderWaterfallView(filtered);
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

  _renderWaterfallView(filtered) {
    // Compute time metrics
    const now = performance.now();

    let minStart = Infinity;
    let maxEnd = 0;
    for (const r of filtered) {
      if (r.startTime > 0 && r.startTime < minStart) minStart = r.startTime;
      const isActive = r.pending || (r.type === 'ws' && r.wsReadyState === 1);
      const end = isActive ? now : (r.startTime + r.duration);
      if (end > maxEnd) maxEnd = end;
    }
    if (minStart === Infinity) minStart = 0;
    const totalDuration = maxEnd - minStart || 1; // avoid division by zero

    this.requestList.innerHTML = '';

    // Ruler header
    const ruler = document.createElement('div');
    ruler.className = 'wf-ruler';
    const tickCount = 5;
    for (let i = 0; i <= tickCount; i++) {
      const tick = document.createElement('span');
      tick.className = 'wf-ruler-tick';
      tick.style.left = (i / tickCount * 100) + '%';
      const ms = totalDuration * (i / tickCount);
      tick.textContent = ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms';
      ruler.appendChild(tick);
    }
    this.requestList.appendChild(ruler);

    // Rows
    const fragment = document.createDocumentFragment();
    for (const req of filtered) {
      fragment.appendChild(this._buildWaterfallRow(req, minStart, totalDuration, now));
    }
    this.requestList.appendChild(fragment);
    this._scrollToBottom();
  },

  _buildWaterfallRow(req, minStart, totalDuration, now) {
    const row = document.createElement('div');
    const isRowActive = req.pending || (req.type === 'ws' && req.wsReadyState === 1);
    row.className = 'wf-row' + (isRowActive ? ' pending' : '') + (req.error ? ' error' : '');
    row.dataset.id = req.id;

    // Left side: method + URL label
    const label = document.createElement('div');
    label.className = 'wf-label';

    const methodEl = document.createElement('span');
    const gql = this._parseGraphQL(req);
    if (gql) {
      methodEl.className = 'method-badge gql';
      methodEl.textContent = 'GQL';
    } else {
      methodEl.className = 'method-badge ' + req.method.toLowerCase();
      methodEl.textContent = req.method;
    }
    label.appendChild(methodEl);

    const urlText = document.createElement('span');
    urlText.className = 'wf-url';
    if (gql) {
      urlText.textContent = gql.operationName;
      urlText.title = req.url;
    } else {
      const fmt = this._formatUrl(req.url, { compact: true });
      urlText.innerHTML = fmt.html;
      urlText.title = fmt.title;
    }
    label.appendChild(urlText);

    row.appendChild(label);

    // Right side: timeline bar
    const timeline = document.createElement('div');
    timeline.className = 'wf-timeline';

    const bar = document.createElement('div');
    const offsetStart = (req.startTime > 0 ? req.startTime : minStart) - minStart;
    const isActive = req.pending || (req.type === 'ws' && req.wsReadyState === 1);
    const duration = isActive ? (now - req.startTime) : req.duration;
    const leftPct = (offsetStart / totalDuration * 100);
    const widthPct = (duration / totalDuration * 100);

    bar.className = 'wf-bar';
    bar.style.left = leftPct + '%';
    bar.style.width = Math.max(widthPct, 0.5) + '%'; // min 0.5% so tiny requests are visible

    // Color by status
    if (isActive) {
      bar.classList.add(req.type === 'ws' ? 'wf-ws' : 'wf-pending');
    } else if (req.error || req.status === 0) {
      bar.classList.add('wf-error');
    } else if (req.type === 'ws') {
      bar.classList.add('wf-ws');
    } else {
      const s = req.status;
      if (s >= 500) bar.classList.add('wf-5xx');
      else if (s >= 400) bar.classList.add('wf-4xx');
      else if (s >= 300) bar.classList.add('wf-3xx');
      else if (s >= 200) bar.classList.add('wf-2xx');
      else bar.classList.add('wf-error');
    }

    // Duration tooltip
    const tooltipDuration = isActive ? Math.round(now - req.startTime) + 'ms (active)' : req.duration + 'ms';
    bar.title = `${req.method} ${req.url}\n${tooltipDuration} | Status: ${req.status || 'N/A'}`;

    timeline.appendChild(bar);

    // Duration text
    const durEl = document.createElement('span');
    durEl.className = 'wf-duration';
    if (!isActive && req.duration > 0) {
      durEl.textContent = req.duration >= 1000 ? (req.duration / 1000).toFixed(1) + 's' : req.duration + 'ms';
    }
    timeline.appendChild(durEl);

    row.appendChild(timeline);

    // Click to expand detail (reuse existing detail system)
    row.addEventListener('click', () => {
      if (this.expanded.has(req.id)) {
        this.expanded.delete(req.id);
      } else {
        this.expanded.add(req.id);
        if (!this.activeTab[req.id]) this.activeTab[req.id] = req.type === 'ws' ? 'messages' : 'response';
      }
      this.renderList();
    });

    // Expanded detail
    if (this.expanded.has(req.id)) {
      row.classList.add('expanded');
      row.appendChild(this._buildDetail(req));
    }

    return row;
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
    const searchFilter = this._consoleSearchFilter.value;

    return this.consoleEntries.filter(entry => {
      if (levelFilter !== 'ALL' && entry.level !== levelFilter) return false;
      if (searchFilter) {
        const haystack = [
          entry.message,
          entry.stack,
          entry.source?.file
        ].filter(Boolean).join(' ');
        if (!SpotlightFilters.testSearch(searchFilter, haystack)) return false;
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

    // GraphQL detection
    const gql = this._parseGraphQL(req);

    // Method badge
    const method = document.createElement('span');
    if (gql) {
      method.className = 'method-badge gql';
      method.textContent = 'GQL';
    } else {
      method.className = 'method-badge ' + req.method.toLowerCase();
      method.textContent = req.method;
    }

    // URL
    const urlEl = document.createElement('span');
    urlEl.className = 'request-url';
    let fullUrlForCopy = req.url;
    if (gql) {
      const typeLabel = gql.operationType === 'mutation' ? 'mutation' : gql.operationType === 'subscription' ? 'subscription' : 'query';
      urlEl.innerHTML = `<span class="gql-op-type">${typeLabel}</span> <span class="gql-op-name">${this._escapeHtml(gql.operationName)}</span>`;
      urlEl.title = `${typeLabel} ${gql.operationName}\n${req.url}`;
    } else {
      const fmt = this._formatUrl(req.url);
      urlEl.innerHTML = fmt.html;
      urlEl.title = fmt.title;
      fullUrlForCopy = fmt.fullUrl;
    }

    // Double-click to copy URL
    urlEl.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      navigator.clipboard.writeText(fullUrlForCopy).then(() => {
        urlEl.classList.add('url-copied');
        setTimeout(() => urlEl.classList.remove('url-copied'), 600);
      }).catch(() => {});
    });

    // Status badge
    const status = document.createElement('span');
    if (req.type === 'ws') {
      if (req.pending) {
        status.className = 'status-badge pending';
        status.textContent = '...';
      } else if (req.error) {
        status.className = 'status-badge error';
        status.textContent = 'ERR';
      } else if (req.wsReadyState === 1) {
        status.className = 'status-badge ws-open';
        status.textContent = 'OPEN';
      } else {
        status.className = 'status-badge s0';
        status.textContent = req.statusText || 'Closed';
      }
    } else if (req.pending) {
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

    // Duration / WS message count
    const duration = document.createElement('span');
    duration.className = 'request-duration';
    if (req.type === 'ws') {
      const msgCount = req.wsMessages ? req.wsMessages.length : 0;
      duration.className = 'request-duration ws-msg-count';
      duration.textContent = msgCount > 0 ? `${msgCount} msgs` : '';
    } else {
      duration.textContent = req.pending ? '' : (req.duration >= 1000 ? (req.duration / 1000).toFixed(1) + 's' : req.duration + 'ms');
    }

    summary.appendChild(starBtn);

    // Diff checkbox (not for WS)
    if (req.type !== 'ws') {
      const diffCb = document.createElement('span');
      diffCb.className = 'diff-checkbox' + (this.diffSelected.has(req.id) ? ' checked' : '');
      diffCb.title = 'Select for comparison';
      diffCb.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleDiffSelect(req.id);
      });
      summary.appendChild(diffCb);
    }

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
        if (!this.activeTab[req.id]) this.activeTab[req.id] = req.type === 'ws' ? 'messages' : 'response';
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
    if (req.type === 'ws') return this._buildWsDetail(req);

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

  _buildWsDetail(req) {
    const detail = document.createElement('div');
    detail.className = 'request-detail';
    detail.style.maxHeight = '400px';
    detail.style.overflow = 'hidden';

    const currentTab = this.activeTab[req.id] || 'messages';

    // Tabs
    const tabs = document.createElement('div');
    tabs.className = 'detail-tabs';

    const tabDefs = [
      { key: 'messages', label: `Messages (${req.wsMessages ? req.wsMessages.length : 0})` },
      { key: 'info', label: 'Info' }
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

    // Spacer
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

    const content = document.createElement('div');
    content.className = 'detail-content';

    if (currentTab === 'messages') {
      content.appendChild(this._buildWsMessagesView(req));
    } else {
      content.appendChild(this._buildWsInfoView(req));
    }

    detail.appendChild(content);
    return detail;
  },

  _buildWsMessagesView(req) {
    const container = document.createElement('div');
    container.className = 'ws-messages';

    const messages = req.wsMessages || [];
    if (messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'detail-empty';
      empty.textContent = 'No messages yet...';
      container.appendChild(empty);
      return container;
    }

    // Show last 100 messages (most recent)
    const shown = messages.slice(-100);
    for (const msg of shown) {
      const row = document.createElement('div');
      row.className = 'ws-message-row ws-msg-' + msg.direction;

      const arrow = document.createElement('span');
      arrow.className = 'ws-msg-arrow';
      arrow.textContent = msg.direction === 'sent' ? '\u2191' : '\u2193';
      arrow.title = msg.direction === 'sent' ? 'Sent' : 'Received';

      const dataEl = document.createElement('span');
      dataEl.className = 'ws-msg-data';

      // Try to detect and format JSON
      let displayData = msg.data;
      if (typeof msg.data === 'string' && msg.data.length < 10000) {
        try {
          const parsed = JSON.parse(msg.data);
          displayData = JSON.stringify(parsed, null, 2);
        } catch { /* not JSON, show as-is */ }
      }
      dataEl.textContent = displayData.length > 500 ? displayData.substring(0, 500) + '...' : displayData;
      dataEl.title = 'Click to copy';
      dataEl.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(msg.data).catch(() => {});
      });

      const sizeEl = document.createElement('span');
      sizeEl.className = 'ws-msg-size';
      sizeEl.textContent = msg.size > 1024 ? (msg.size / 1024).toFixed(1) + 'KB' : msg.size + 'B';

      row.appendChild(arrow);
      row.appendChild(dataEl);
      row.appendChild(sizeEl);
      container.appendChild(row);
    }

    if (messages.length > 100) {
      const note = document.createElement('div');
      note.className = 'ws-msg-truncated';
      note.textContent = `Showing last 100 of ${messages.length} messages`;
      container.insertBefore(note, container.firstChild);
    }

    return container;
  },

  _buildWsInfoView(req) {
    const container = document.createElement('div');

    const items = [
      ['URL', req.url],
      ['Status', req.statusText || 'Unknown'],
      ['Protocol', req.wsProtocol || 'N/A'],
      ['Messages Sent', String(req.wsMsgSentCount || 0)],
      ['Messages Received', String(req.wsMsgReceivedCount || 0)],
      ['Duration', req.duration ? (req.duration >= 1000 ? (req.duration / 1000).toFixed(1) + 's' : req.duration + 'ms') : 'Active']
    ];

    if (req.error) {
      items.push(['Error', req.error]);
    }

    const table = document.createElement('table');
    table.className = 'headers-table';
    items.forEach(([name, value]) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td class="header-name">${this._escapeHtml(name)}</td><td class="header-value">${this._escapeHtml(value)}</td>`;
      table.appendChild(tr);
    });

    container.appendChild(table);
    return container;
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

      const editBtn = document.createElement('button');
      editBtn.className = 'btn-copy';
      editBtn.textContent = 'Edit & Send';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showEditSendPanel(req);
      });
      container.appendChild(editBtn);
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

  _showEditSendPanel(req) {
    // Remove any existing edit panel
    const existing = this.panel.querySelector('.edit-send-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'edit-send-overlay diff-overlay';

    // Header
    const header = document.createElement('div');
    header.className = 'diff-header';
    header.innerHTML = '<span class="diff-title">Edit & Send Request</span>';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn-copy';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => overlay.remove());
    header.appendChild(closeBtn);
    overlay.appendChild(header);

    const body = document.createElement('div');
    body.className = 'diff-body';

    // Resolve URL
    let fullUrl = req.url;
    try { fullUrl = new URL(req.url, window.location.origin).href; } catch {}

    // Method + URL row
    const urlRow = document.createElement('div');
    urlRow.className = 'edit-send-row';

    const methodSelect = document.createElement('select');
    methodSelect.className = 'edit-send-select';
    ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'].forEach(m => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (m === req.method) opt.selected = true;
      methodSelect.appendChild(opt);
    });

    const urlInput = document.createElement('input');
    urlInput.className = 'edit-send-input';
    urlInput.type = 'text';
    urlInput.value = fullUrl;
    urlInput.placeholder = 'URL';

    urlRow.appendChild(methodSelect);
    urlRow.appendChild(urlInput);
    body.appendChild(urlRow);

    // Headers
    const headersLabel = document.createElement('div');
    headersLabel.className = 'edit-send-label';
    headersLabel.textContent = 'Headers';
    headersLabel.style.marginTop = '8px';
    headersLabel.style.marginBottom = '4px';
    body.appendChild(headersLabel);

    const headersArea = document.createElement('textarea');
    headersArea.className = 'edit-send-textarea';
    headersArea.style.minHeight = '50px';
    headersArea.placeholder = 'Header-Name: value (one per line)';
    // Pre-fill headers
    const headerLines = Object.entries(req.requestHeaders || {}).map(([k, v]) => `${k}: ${v}`);
    headersArea.value = headerLines.join('\n');
    body.appendChild(headersArea);

    // Body
    const bodyLabel = document.createElement('div');
    bodyLabel.className = 'edit-send-label';
    bodyLabel.textContent = 'Body';
    bodyLabel.style.marginTop = '8px';
    bodyLabel.style.marginBottom = '4px';
    body.appendChild(bodyLabel);

    const bodyArea = document.createElement('textarea');
    bodyArea.className = 'edit-send-textarea';
    bodyArea.style.minHeight = '80px';
    bodyArea.placeholder = 'Request body (JSON, form data, etc.)';
    // Try to pretty-print JSON body
    if (req.requestBody && req.requestBody !== '[FormData]' && req.requestBody !== '[Binary data]') {
      try {
        bodyArea.value = JSON.stringify(JSON.parse(req.requestBody), null, 2);
      } catch {
        bodyArea.value = req.requestBody;
      }
    }
    body.appendChild(bodyArea);

    // Response area (hidden until we get a response)
    const responseSection = document.createElement('div');
    responseSection.style.display = 'none';

    const responseLabel = document.createElement('div');
    responseLabel.className = 'edit-send-label';
    responseLabel.textContent = 'Response';
    responseLabel.style.marginTop = '8px';
    responseLabel.style.marginBottom = '4px';
    responseSection.appendChild(responseLabel);

    const responseStatus = document.createElement('div');
    responseStatus.style.marginBottom = '4px';
    responseSection.appendChild(responseStatus);

    const responseContent = document.createElement('div');
    responseContent.style.maxHeight = '200px';
    responseContent.style.overflowY = 'auto';
    responseSection.appendChild(responseContent);
    body.appendChild(responseSection);

    // Actions
    const actions = document.createElement('div');
    actions.className = 'edit-send-actions';
    actions.style.marginTop = '10px';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-send-cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => overlay.remove());

    const sendBtn = document.createElement('button');
    sendBtn.className = 'btn-send';
    sendBtn.textContent = 'Send';

    sendBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      sendBtn.disabled = true;
      sendBtn.textContent = 'Sending...';

      // Parse headers from text
      const headers = {};
      headersArea.value.split('\n').forEach(line => {
        const idx = line.indexOf(':');
        if (idx > 0) {
          headers[line.substring(0, idx).trim()] = line.substring(idx + 1).trim();
        }
      });

      const sendMethod = methodSelect.value;
      const sendUrl = urlInput.value;
      const sendBody = bodyArea.value || null;

      const detail = {
        url: sendUrl,
        method: sendMethod,
        headers,
        body: (['POST', 'PUT', 'PATCH', 'DELETE'].includes(sendMethod) && sendBody) ? sendBody : null
      };

      // Use the replay mechanism
      const resultPromise = new Promise((resolve) => {
        const handler = (ev) => {
          window.removeEventListener('__spotlight_replay_result__', handler);
          resolve(ev.detail);
        };
        window.addEventListener('__spotlight_replay_result__', handler);
        setTimeout(() => {
          window.removeEventListener('__spotlight_replay_result__', handler);
          resolve(null);
        }, 30000);
      });

      window.dispatchEvent(new CustomEvent('__spotlight_replay_inplace__', {
        detail: JSON.parse(JSON.stringify(detail))
      }));

      const result = await resultPromise;
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send';

      if (result) {
        responseSection.style.display = '';
        const statusCode = result.status || 0;
        const cls = statusCode >= 500 ? 's5xx' : statusCode >= 400 ? 's4xx' : statusCode >= 300 ? 's3xx' : statusCode >= 200 ? 's2xx' : 's0';
        responseStatus.innerHTML = `<span class="status-badge ${cls}" style="display:inline-block">${statusCode}</span> <span style="color:#999;font-size:13px">${this._escapeHtml(result.statusText || '')} &middot; ${result.duration}ms</span>`;

        // Render response body
        responseContent.innerHTML = '';
        responseContent.appendChild(SpotlightJSON.render(result.responseBody));
      } else {
        responseSection.style.display = '';
        responseStatus.innerHTML = '<span class="status-badge error" style="display:inline-block">ERR</span> <span style="color:#999;font-size:13px">Request failed or timed out</span>';
        responseContent.innerHTML = '';
      }
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(sendBtn);
    body.appendChild(actions);

    overlay.appendChild(body);
    this.panel.querySelector('.spotlight-requests').appendChild(overlay);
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
        delete this.requests[idx]._gqlParsed; // Invalidate GQL cache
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

  // ─── Storage Methods ────────────────────────────────────────

  _refreshStorage() {
    window.dispatchEvent(new CustomEvent('__spotlight_read_storage__'));
  },

  _handleStorageData(data) {
    this.storageData = data;
    if (this.activeView === 'storage') {
      this.renderList();
    }
  },

  _renderStorageList() {
    const items = this.storageData[this.activeStorageType] || [];
    const search = this._storageSearchFilter.value.toLowerCase();
    const filtered = search
      ? items.filter(i => i.key.toLowerCase().includes(search) || i.value.toLowerCase().includes(search))
      : items;

    if (filtered.length === 0) {
      this.requestList.innerHTML = `<div class="spotlight-empty">${items.length === 0 ? 'No items in ' + (this.activeStorageType === 'local' ? 'localStorage' : 'sessionStorage') : 'No items match filter'}</div>`;
      return;
    }

    const table = document.createElement('div');
    table.className = 'storage-table';

    // Header
    const header = document.createElement('div');
    header.className = 'storage-header-row';
    header.innerHTML = '<span class="storage-col-key">Key</span><span class="storage-col-value">Value</span><span class="storage-col-size">Size</span><span class="storage-col-actions"></span>';
    table.appendChild(header);

    filtered.forEach(item => {
      const row = document.createElement('div');
      row.className = 'storage-row';
      row.dataset.key = item.key;

      const keyEl = document.createElement('span');
      keyEl.className = 'storage-col-key';
      keyEl.textContent = item.key;
      keyEl.title = item.key;

      const valEl = document.createElement('span');
      valEl.className = 'storage-col-value';
      valEl.textContent = item.value.length > 200 ? item.value.substring(0, 200) + '...' : item.value;
      valEl.title = item.value.length > 500 ? item.value.substring(0, 500) + '...' : item.value;

      const sizeEl = document.createElement('span');
      sizeEl.className = 'storage-col-size';
      const bytes = new Blob([item.value]).size;
      sizeEl.textContent = bytes > 1024 ? (bytes / 1024).toFixed(1) + 'KB' : bytes + 'B';

      const actionsEl = document.createElement('span');
      actionsEl.className = 'storage-col-actions';

      const editBtn = document.createElement('button');
      editBtn.className = 'btn-storage-action';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._showStorageEditDialog(item.key, item.value);
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn-storage-action btn-storage-delete';
      delBtn.textContent = 'Del';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent('__spotlight_delete_storage__', {
          detail: { type: this.activeStorageType, key: item.key }
        }));
        setTimeout(() => this._refreshStorage(), 50);
      });

      actionsEl.appendChild(editBtn);
      actionsEl.appendChild(delBtn);

      row.appendChild(keyEl);
      row.appendChild(valEl);
      row.appendChild(sizeEl);
      row.appendChild(actionsEl);

      // Click row to expand value
      row.addEventListener('click', () => {
        const existing = row.querySelector('.storage-expanded-value');
        if (existing) { existing.remove(); return; }
        const expanded = document.createElement('div');
        expanded.className = 'storage-expanded-value';
        try {
          const parsed = JSON.parse(item.value);
          expanded.appendChild(SpotlightJSON.render(JSON.stringify(parsed, null, 2)));
        } catch {
          const pre = document.createElement('pre');
          pre.className = 'plain-text';
          pre.textContent = item.value;
          expanded.appendChild(pre);
        }
        row.appendChild(expanded);
      });

      table.appendChild(row);
    });

    this.requestList.innerHTML = '';
    this.requestList.appendChild(table);
  },

  _showStorageAddDialog() {
    this._showStorageEditDialog('', '', true);
  },

  _showStorageEditDialog(key, value, isNew) {
    // Remove any existing dialog
    const old = this.requestList.querySelector('.storage-dialog');
    if (old) old.remove();

    const dialog = document.createElement('div');
    dialog.className = 'storage-dialog';
    dialog.innerHTML = `
      <div class="storage-dialog-title">${isNew ? 'Add Item' : 'Edit Item'}</div>
      <label class="storage-dialog-label">Key</label>
      <input type="text" class="storage-dialog-input storage-dialog-key" value="${this._escapeHtml(key)}" ${isNew ? '' : 'readonly'} />
      <label class="storage-dialog-label">Value</label>
      <textarea class="storage-dialog-input storage-dialog-value" rows="4">${this._escapeHtml(value)}</textarea>
      <div class="storage-dialog-buttons">
        <button class="btn-copy storage-dialog-cancel">Cancel</button>
        <button class="btn-copy storage-dialog-save">Save</button>
      </div>
    `;

    dialog.querySelector('.storage-dialog-cancel').addEventListener('click', () => dialog.remove());
    dialog.querySelector('.storage-dialog-save').addEventListener('click', () => {
      const newKey = dialog.querySelector('.storage-dialog-key').value;
      const newValue = dialog.querySelector('.storage-dialog-value').value;
      if (!newKey) return;
      window.dispatchEvent(new CustomEvent('__spotlight_set_storage__', {
        detail: { type: this.activeStorageType, key: newKey, value: newValue }
      }));
      dialog.remove();
      setTimeout(() => this._refreshStorage(), 50);
    });

    this.requestList.insertBefore(dialog, this.requestList.firstChild);
    dialog.querySelector(isNew ? '.storage-dialog-key' : '.storage-dialog-value').focus();
  },

  // ─── Cookies Methods ────────────────────────────────────────

  _refreshCookies() {
    try {
      chrome.runtime?.sendMessage({ type: 'spotlight:get_cookies' }, (response) => {
        if (response && response.cookies) {
          this.cookieData = response.cookies;
          if (this.activeView === 'cookies') this.renderList();
        }
      });
    } catch { /* ignore */ }
  },

  _renderCookieList() {
    const search = this._cookieSearchFilter.value.toLowerCase();
    const filtered = search
      ? this.cookieData.filter(c => c.name.toLowerCase().includes(search) || c.value.toLowerCase().includes(search) || (c.domain || '').toLowerCase().includes(search))
      : this.cookieData;

    if (filtered.length === 0) {
      this.requestList.innerHTML = `<div class="spotlight-empty">${this.cookieData.length === 0 ? 'No cookies found' : 'No cookies match filter'}</div>`;
      return;
    }

    const table = document.createElement('div');
    table.className = 'storage-table';

    const header = document.createElement('div');
    header.className = 'storage-header-row cookie-header';
    header.innerHTML = '<span class="cookie-col-name">Name</span><span class="cookie-col-value">Value</span><span class="cookie-col-domain">Domain</span><span class="cookie-col-flags">Flags</span><span class="storage-col-actions"></span>';
    table.appendChild(header);

    filtered.forEach(cookie => {
      const row = document.createElement('div');
      row.className = 'storage-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'cookie-col-name';
      nameEl.textContent = cookie.name;
      nameEl.title = cookie.name;

      const valEl = document.createElement('span');
      valEl.className = 'cookie-col-value';
      valEl.textContent = cookie.value.length > 80 ? cookie.value.substring(0, 80) + '...' : cookie.value;
      valEl.title = cookie.value;

      const domainEl = document.createElement('span');
      domainEl.className = 'cookie-col-domain';
      domainEl.textContent = cookie.domain || '';

      const flagsEl = document.createElement('span');
      flagsEl.className = 'cookie-col-flags';
      const flags = [];
      if (cookie.secure) flags.push('Secure');
      if (cookie.httpOnly) flags.push('HttpOnly');
      if (cookie.sameSite && cookie.sameSite !== 'unspecified') flags.push(cookie.sameSite);
      flagsEl.textContent = flags.join(', ');

      const actionsEl = document.createElement('span');
      actionsEl.className = 'storage-col-actions';
      const delBtn = document.createElement('button');
      delBtn.className = 'btn-storage-action btn-storage-delete';
      delBtn.textContent = 'Del';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        try {
          chrome.runtime?.sendMessage({
            type: 'spotlight:delete_cookie',
            name: cookie.name,
            url: (cookie.secure ? 'https://' : 'http://') + cookie.domain + cookie.path
          }, () => {
            setTimeout(() => this._refreshCookies(), 50);
          });
        } catch { /* ignore */ }
      });
      actionsEl.appendChild(delBtn);

      row.appendChild(nameEl);
      row.appendChild(valEl);
      row.appendChild(domainEl);
      row.appendChild(flagsEl);
      row.appendChild(actionsEl);

      // Click to expand full value
      row.addEventListener('click', () => {
        const existing = row.querySelector('.storage-expanded-value');
        if (existing) { existing.remove(); return; }
        const expanded = document.createElement('div');
        expanded.className = 'storage-expanded-value';
        const details = document.createElement('div');
        details.className = 'cookie-details';
        details.innerHTML = `
          <div><strong>Name:</strong> ${this._escapeHtml(cookie.name)}</div>
          <div><strong>Value:</strong> ${this._escapeHtml(cookie.value)}</div>
          <div><strong>Domain:</strong> ${this._escapeHtml(cookie.domain || '')}</div>
          <div><strong>Path:</strong> ${this._escapeHtml(cookie.path || '/')}</div>
          <div><strong>Expires:</strong> ${cookie.expirationDate ? new Date(cookie.expirationDate * 1000).toLocaleString() : 'Session'}</div>
          <div><strong>Secure:</strong> ${cookie.secure ? 'Yes' : 'No'}</div>
          <div><strong>HttpOnly:</strong> ${cookie.httpOnly ? 'Yes' : 'No'}</div>
          <div><strong>SameSite:</strong> ${cookie.sameSite || 'unspecified'}</div>
        `;
        expanded.appendChild(details);
        row.appendChild(expanded);
      });

      table.appendChild(row);
    });

    this.requestList.innerHTML = '';
    this.requestList.appendChild(table);
  },

  // ─── Diff Methods ──────────────────────────────────────────

  _toggleDiffSelect(reqId) {
    if (this.diffSelected.has(reqId)) {
      this.diffSelected.delete(reqId);
    } else {
      if (this.diffSelected.size >= 2) {
        // Remove the oldest selection
        const first = this.diffSelected.values().next().value;
        this.diffSelected.delete(first);
      }
      this.diffSelected.add(reqId);
    }
    // Update checkbox visuals
    this.requestList.querySelectorAll('.diff-checkbox').forEach(cb => {
      const rowId = cb.closest('.request-row')?.dataset.id;
      cb.classList.toggle('checked', this.diffSelected.has(rowId));
    });
    // Show/hide compare bar
    this._updateDiffBar();
  },

  _updateDiffBar() {
    let bar = this.panel.querySelector('.diff-compare-bar');
    if (this.diffSelected.size === 2) {
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'diff-compare-bar';
        bar.innerHTML = '<span>2 requests selected</span><button class="btn-copy diff-compare-btn">Compare</button><button class="btn-copy diff-clear-btn">Clear</button>';
        bar.querySelector('.diff-compare-btn').addEventListener('click', () => this._showDiff());
        bar.querySelector('.diff-clear-btn').addEventListener('click', () => {
          this.diffSelected.clear();
          this.renderList();
        });
        this.panel.appendChild(bar);
      }
    } else if (bar) {
      bar.remove();
    }
  },

  _showDiff() {
    const ids = Array.from(this.diffSelected);
    const reqA = this.requests.find(r => r.id === ids[0]);
    const reqB = this.requests.find(r => r.id === ids[1]);
    if (!reqA || !reqB) return;

    // Remove existing overlay if any
    const existing = this.panel.querySelector('.diff-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'diff-overlay';

    const header = document.createElement('div');
    header.className = 'diff-header';
    header.innerHTML = `<span class="diff-title">Request Comparison</span>`;
    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn-copy';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => overlay.remove());
    header.appendChild(closeBtn);
    overlay.appendChild(header);

    const body = document.createElement('div');
    body.className = 'diff-body';

    // Build comparison sections
    const sections = [
      { title: 'General', rows: [
        ['URL', reqA.url, reqB.url],
        ['Method', reqA.method, reqB.method],
        ['Status', String(reqA.status || ''), String(reqB.status || '')],
        ['Duration', reqA.duration + 'ms', reqB.duration + 'ms']
      ]},
      { title: 'Request Headers', rows: this._diffHeaders(reqA.requestHeaders, reqB.requestHeaders) },
      { title: 'Response Headers', rows: this._diffHeaders(reqA.responseHeaders, reqB.responseHeaders) }
    ];

    sections.forEach(section => {
      const sectionEl = document.createElement('div');
      sectionEl.className = 'diff-section';
      sectionEl.innerHTML = `<div class="detail-section-title">${section.title}</div>`;

      const table = document.createElement('table');
      table.className = 'diff-table';
      table.innerHTML = '<tr class="diff-table-header"><th>Field</th><th>Request A</th><th>Request B</th></tr>';

      section.rows.forEach(([field, valA, valB]) => {
        const tr = document.createElement('tr');
        const isDiff = valA !== valB;
        tr.className = isDiff ? 'diff-changed' : '';
        tr.innerHTML = `<td class="diff-field">${this._escapeHtml(field)}</td><td class="diff-val-a">${this._escapeHtml(valA || '')}</td><td class="diff-val-b">${this._escapeHtml(valB || '')}</td>`;
        table.appendChild(tr);
      });

      sectionEl.appendChild(table);
      body.appendChild(sectionEl);
    });

    // Request body diff
    if (reqA.requestBody || reqB.requestBody) {
      body.appendChild(this._buildBodyDiffSection('Request Body', reqA.requestBody, reqB.requestBody));
    }

    // Action buttons for each request (above response body)
    const makeActions = (req, label) => {
      const row = document.createElement('div');
      row.className = 'diff-action-row';
      row.innerHTML = `<span class="diff-action-label">${label}: <strong>${req.method} ${this._escapeHtml(req.url.length > 60 ? req.url.substring(0, 60) + '...' : req.url)}</strong></span>`;

      const btns = document.createElement('span');
      btns.className = 'diff-action-buttons';

      if (req.responseBody) {
        const copyBtn = document.createElement('button');
        copyBtn.className = 'btn-copy';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          navigator.clipboard.writeText(req.responseBody).then(() => {
            copyBtn.textContent = 'Copied!';
            copyBtn.classList.add('copied');
            setTimeout(() => { copyBtn.textContent = 'Copy'; copyBtn.classList.remove('copied'); }, 1500);
          }).catch(() => {});
        });
        btns.appendChild(copyBtn);
      }

      const curlBtn = document.createElement('button');
      curlBtn.className = 'btn-copy';
      curlBtn.textContent = 'cURL';
      curlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(this._buildCurl(req)).then(() => {
          curlBtn.textContent = 'Copied!';
          curlBtn.classList.add('copied');
          setTimeout(() => { curlBtn.textContent = 'cURL'; curlBtn.classList.remove('copied'); }, 1500);
        }).catch(() => {});
      });
      btns.appendChild(curlBtn);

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
            const diffBody = this.panel.querySelector('.diff-body');
            const scrollTop = diffBody ? diffBody.scrollTop : 0;
            this._showDiff();
            const newDiffBody = this.panel.querySelector('.diff-body');
            if (newDiffBody) newDiffBody.scrollTop = scrollTop;
          }, 800);
        });
      });
      btns.appendChild(replayBtn);

      row.appendChild(btns);
      return row;
    };

    const actionsSection = document.createElement('div');
    actionsSection.className = 'diff-section diff-actions-section';
    actionsSection.appendChild(makeActions(reqA, 'Request A'));
    actionsSection.appendChild(makeActions(reqB, 'Request B'));
    body.appendChild(actionsSection);

    // Response body diff
    if (reqA.responseBody || reqB.responseBody) {
      body.appendChild(this._buildBodyDiffSection('Response Body', reqA.responseBody, reqB.responseBody));
    }

    overlay.appendChild(body);
    this.panel.querySelector('.spotlight-requests').appendChild(overlay);
  },

  _diffHeaders(headersA, headersB) {
    const a = headersA || {};
    const b = headersB || {};
    const allKeys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return allKeys.map(key => [key, a[key] || '', b[key] || '']);
  },

  _buildBodyDiffSection(title, bodyA, bodyB) {
    const section = document.createElement('div');
    section.className = 'diff-section';
    section.innerHTML = `<div class="detail-section-title">${title}</div>`;

    const container = document.createElement('div');
    container.className = 'diff-body-container';

    const sideA = document.createElement('div');
    sideA.className = 'diff-body-side';
    sideA.innerHTML = '<div class="diff-body-label">Request A</div>';
    const contentA = document.createElement('div');
    contentA.className = 'diff-body-content';
    if (bodyA) contentA.appendChild(SpotlightJSON.render(bodyA));
    else contentA.innerHTML = '<span class="detail-empty">No body</span>';
    sideA.appendChild(contentA);

    const sideB = document.createElement('div');
    sideB.className = 'diff-body-side';
    sideB.innerHTML = '<div class="diff-body-label">Request B</div>';
    const contentB = document.createElement('div');
    contentB.className = 'diff-body-content';
    if (bodyB) contentB.appendChild(SpotlightJSON.render(bodyB));
    else contentB.innerHTML = '<span class="detail-empty">No body</span>';
    sideB.appendChild(contentB);

    container.appendChild(sideA);
    container.appendChild(sideB);
    section.appendChild(container);
    return section;
  },

  // ─── Export Methods ─────────────────────────────────────────

  _exportData() {
    if (this.activeView === 'network') {
      this._exportHAR();
    } else if (this.activeView === 'console') {
      this._exportConsoleJSON();
    } else if (this.activeView === 'storage') {
      this._exportStorageJSON();
    } else if (this.activeView === 'cookies') {
      this._exportCookiesJSON();
    }
  },

  _exportHAR() {
    const har = {
      log: {
        version: '1.2',
        creator: { name: 'Spotlight', version: '1.0.0' },
        entries: this.requests.filter(r => !r.pending && r.type !== 'ws').map(req => ({
          startedDateTime: new Date(performance.timeOrigin + req.startTime).toISOString(),
          time: req.duration,
          request: {
            method: req.method,
            url: (() => { try { return new URL(req.url, window.location.origin).href; } catch { return req.url; } })(),
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(req.requestHeaders || {}).map(([name, value]) => ({ name, value })),
            queryString: [],
            bodySize: req.requestBody ? req.requestBody.length : 0,
            postData: req.requestBody ? { mimeType: (req.requestHeaders || {})['content-type'] || 'application/octet-stream', text: req.requestBody } : undefined
          },
          response: {
            status: req.status,
            statusText: req.statusText || '',
            httpVersion: 'HTTP/1.1',
            headers: Object.entries(req.responseHeaders || {}).map(([name, value]) => ({ name, value })),
            content: {
              size: req.responseBody ? req.responseBody.length : 0,
              mimeType: (req.responseHeaders || {})['content-type'] || 'application/octet-stream',
              text: req.responseBody || ''
            },
            bodySize: req.responseBody ? req.responseBody.length : 0
          },
          cache: {},
          timings: { send: 0, wait: req.duration, receive: 0 }
        }))
      }
    };
    this._downloadJSON(har, 'spotlight-network.har');
  },

  _exportConsoleJSON() {
    const data = this.consoleEntries.map(e => ({
      level: e.level,
      message: e.message,
      timestamp: new Date(performance.timeOrigin + e.timestamp).toISOString(),
      args: e.args,
      stack: e.stack,
      source: e.source
    }));
    this._downloadJSON(data, 'spotlight-console.json');
  },

  _exportStorageJSON() {
    this._downloadJSON(this.storageData[this.activeStorageType], 'spotlight-' + this.activeStorageType + 'Storage.json');
  },

  _exportCookiesJSON() {
    this._downloadJSON(this.cookieData, 'spotlight-cookies.json');
  },

  _downloadJSON(data, filename) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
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
   * Common API path prefixes to strip (noise in the list view).
   */
  _apiPrefixRe: /^\/(?:api\/)?v\d+\//,

  /**
   * Format a URL for smart display.
   * Returns { html, title, fullUrl } where:
   *   html   – inner HTML for the URL element
   *   title  – formatted tooltip string
   *   fullUrl – the complete URL string (for copy)
   *
   * @param {string} rawUrl - The request URL
   * @param {object} [opts] - Options
   * @param {boolean} [opts.compact] - If true, hide domain entirely (for waterfall)
   */
  _formatUrl(rawUrl, opts) {
    const compact = opts && opts.compact;
    let fullUrl = rawUrl;
    let parsed;
    try {
      parsed = new URL(rawUrl, window.location.origin);
      fullUrl = parsed.href;
    } catch {
      return { html: this._escapeHtml(rawUrl), title: rawUrl, fullUrl: rawUrl };
    }

    const sameOrigin = parsed.origin === window.location.origin;
    const pathname = parsed.pathname;
    const searchParams = parsed.searchParams;
    const paramCount = Array.from(searchParams).length;

    // Strip common API prefixes for cleaner display
    let displayPath = pathname;
    const prefixMatch = displayPath.match(this._apiPrefixRe);
    const strippedPrefix = prefixMatch ? prefixMatch[0] : null;
    if (strippedPrefix) {
      displayPath = '/' + displayPath.slice(strippedPrefix.length);
    }

    // Split into segments, pick the last 2-3 meaningful ones
    const segments = displayPath.split('/').filter(Boolean);
    let showSegments;
    let truncated = false;

    if (segments.length <= 3) {
      showSegments = segments;
    } else {
      showSegments = segments.slice(-3);
      truncated = true;
    }

    const shortPath = (truncated ? '\u2026/' : '/') + showSegments.join('/');

    // Find the last non-ID segment to emphasize (the "endpoint" name)
    // IDs are: UUIDs, pure numbers, hex strings > 8 chars, base64-ish strings > 16 chars
    const isId = (s) => /^[0-9]+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s) || /^[A-Za-z0-9_-]{16,}$/.test(s);

    let endpointIdx = -1;
    for (let i = showSegments.length - 1; i >= 0; i--) {
      if (!isId(showSegments[i])) { endpointIdx = i; break; }
    }

    // Build HTML
    let html = '';

    // Domain (only in non-compact mode)
    if (!compact) {
      if (sameOrigin) {
        // Same origin — skip domain, show more path
      } else {
        html += `<span class="url-domain">${this._escapeHtml(parsed.host)}</span>`;
      }
    }

    // Path segments with endpoint emphasis
    const pathParts = [];
    if (truncated) pathParts.push('<span class="url-ellipsis">\u2026/</span>');
    else if (!compact || !sameOrigin) pathParts.push('');

    for (let i = 0; i < showSegments.length; i++) {
      const seg = this._escapeHtml(showSegments[i]);
      if (i === endpointIdx) {
        pathParts.push(`<span class="url-endpoint">${seg}</span>`);
      } else {
        pathParts.push(seg);
      }
    }

    html += `<span class="url-path">${pathParts.join('/')}</span>`;

    // Query param count badge
    if (paramCount > 0) {
      html += `<span class="url-query-count">?${paramCount}</span>`;
    }

    // Build rich tooltip
    const titleLines = [];
    if (!sameOrigin) titleLines.push(parsed.host);
    titleLines.push(parsed.pathname);
    if (paramCount > 0) {
      searchParams.forEach((v, k) => {
        titleLines.push(`  ${k} = ${v}`);
      });
    }
    const title = titleLines.join('\n');

    return { html, title, fullUrl };
  },

  /**
   * Detect if a request is a GraphQL call and extract operation info.
   * Returns { isGraphQL, operationName, operationType, variables } or null.
   */
  _parseGraphQL(req) {
    if (req.type === 'ws') return null;
    if (!req.requestBody && req.method !== 'GET') return null;
    // Cache result on the request object
    if (req._gqlParsed !== undefined) return req._gqlParsed;
    // Most GraphQL is POST, but some use GET with query params
    try {
      let parsed;
      if (req.method === 'GET') {
        const u = new URL(req.url, window.location.origin);
        const q = u.searchParams.get('query');
        if (!q) return null;
        parsed = { query: q, operationName: u.searchParams.get('operationName') || '', variables: u.searchParams.get('variables') || '' };
      } else {
        parsed = JSON.parse(req.requestBody);
      }
      if (!parsed || typeof parsed.query !== 'string') return null;
      // Extract operation type and name from the query string
      const queryStr = parsed.query.trim();
      let operationType = 'query';
      let operationName = parsed.operationName || '';
      // Match: query FooBar, mutation DoThing, subscription OnUpdate
      const opMatch = queryStr.match(/^\s*(query|mutation|subscription)\s+(\w+)/);
      if (opMatch) {
        operationType = opMatch[1];
        if (!operationName) operationName = opMatch[2];
      } else if (queryStr.startsWith('mutation')) {
        operationType = 'mutation';
      } else if (queryStr.startsWith('subscription')) {
        operationType = 'subscription';
      }
      if (!operationName) {
        // Try to extract from the query body: first field name
        const fieldMatch = queryStr.match(/{\s*(\w+)/);
        if (fieldMatch) operationName = fieldMatch[1];
      }
      const result = {
        isGraphQL: true,
        operationName: operationName || 'anonymous',
        operationType,
        variables: parsed.variables || null
      };
      req._gqlParsed = result;
      return result;
    } catch {
      req._gqlParsed = null;
      return null;
    }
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
