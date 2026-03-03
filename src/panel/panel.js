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
  isPaused: false,
  isVisible: true,
  isCollapsed: false,

  // Drag state
  _drag: { active: false, startX: 0, startY: 0, startLeft: 0, startTop: 0 },
  // Resize state
  _resize: { active: false, startX: 0, startY: 0, startW: 0, startH: 0 },

  /**
   * Initialize the panel inside the given shadow root.
   */
  init(shadowRoot, cssText) {
    this.root = shadowRoot;
    this._cssText = cssText;
    this._buildPanel();
    this._bindEvents();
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

    // Resize handle
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'spotlight-resize';
    this.panel.appendChild(resizeHandle);

    // Title bar
    const titlebar = document.createElement('div');
    titlebar.className = 'spotlight-titlebar';
    titlebar.innerHTML = `
      <div class="spotlight-logo">S</div>
      <div class="spotlight-title">
        Spotlight
        <span class="request-count"></span>
      </div>
      <div class="spotlight-controls">
        <button class="btn-pause" title="Pause capture">&#9646;&#9646;</button>
        <button class="btn-clear" title="Clear all">&#10005;</button>
        <button class="btn-collapse" title="Minimize">&minus;</button>
      </div>
    `;
    this.panel.appendChild(titlebar);
    this._titlebar = titlebar;

    // Filter bar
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
    this._countEl = titlebar.querySelector('.request-count');
    this._filterCountEl = filters.querySelector('.filter-count');
    this._methodFilter = filters.querySelector('.filter-method');
    this._statusFilter = filters.querySelector('.filter-status');
    this._searchFilter = filters.querySelector('.filter-search');
    this._btnPause = titlebar.querySelector('.btn-pause');
    this._btnClear = titlebar.querySelector('.btn-clear');
    this._btnCollapse = titlebar.querySelector('.btn-collapse');
    this._resizeHandle = resizeHandle;
  },

  _bindEvents() {
    // Filter changes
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

    // Pause/resume
    this._btnPause.addEventListener('click', (e) => {
      e.stopPropagation();
      this.isPaused = !this.isPaused;
      this._btnPause.innerHTML = this.isPaused ? '&#9654;' : '&#9646;&#9646;';
      this._btnPause.title = this.isPaused ? 'Resume capture' : 'Pause capture';
      this._btnPause.classList.toggle('active', this.isPaused);
    });

    // Clear
    this._btnClear.addEventListener('click', (e) => {
      e.stopPropagation();
      this.requests = [];
      this.expanded.clear();
      this.activeTab = {};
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
    });

    // Expand from FAB
    this.fab.addEventListener('click', () => {
      this.isCollapsed = false;
      this.fab.classList.add('hidden');
      this.panel.classList.remove('hidden');
    });

    // Drag to reposition
    this._titlebar.addEventListener('mousedown', (e) => {
      if (e.target.closest('.spotlight-controls')) return;
      this._drag.active = true;
      this._drag.startX = e.clientX;
      this._drag.startY = e.clientY;
      const rect = this.panel.getBoundingClientRect();
      this._drag.startLeft = rect.left;
      this._drag.startTop = rect.top;
      e.preventDefault();
    });

    // Resize
    this._resizeHandle.addEventListener('mousedown', (e) => {
      this._resize.active = true;
      this._resize.startX = e.clientX;
      this._resize.startY = e.clientY;
      const rect = this.panel.getBoundingClientRect();
      this._resize.startW = rect.width;
      this._resize.startH = rect.height;
      this._resize.startLeft = rect.left;
      this._resize.startTop = rect.top;
      e.preventDefault();
    });

    // Shared mousemove/mouseup — attach to document so drag works outside panel
    const onMouseMove = (e) => {
      if (this._drag.active) {
        const dx = e.clientX - this._drag.startX;
        const dy = e.clientY - this._drag.startY;
        const newLeft = this._drag.startLeft + dx;
        const newTop = this._drag.startTop + dy;
        this.panel.style.left = newLeft + 'px';
        this.panel.style.top = newTop + 'px';
        this.panel.style.right = 'auto';
        this.panel.style.bottom = 'auto';
      }
      if (this._resize.active) {
        const dx = this._resize.startX - e.clientX;
        const dy = this._resize.startY - e.clientY;
        const newW = Math.max(320, this._resize.startW + dx);
        const newH = Math.max(200, this._resize.startH + dy);
        this.panel.style.width = newW + 'px';
        this.panel.style.maxHeight = newH + 'px';
        // Also move the panel position to account for the size change from top-left
        this.panel.style.left = (this._resize.startLeft - dx) + 'px';
        this.panel.style.top = (this._resize.startTop - dy) + 'px';
        this.panel.style.right = 'auto';
        this.panel.style.bottom = 'auto';
      }
    };

    const onMouseUp = () => {
      this._drag.active = false;
      this._resize.active = false;
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  },

  /**
   * Add or update a request.
   */
  addRequest(data) {
    if (this.isPaused && !data.pending) {
      // If paused, still update pending→complete for existing entries
      const idx = this.requests.findIndex(r => r.id === data.id);
      if (idx !== -1 && this.requests[idx].pending) {
        this.requests[idx] = data;
        this.renderList();
      }
      return;
    }

    if (this.isPaused) return;

    const existing = this.requests.findIndex(r => r.id === data.id);
    if (existing !== -1) {
      this.requests[existing] = data;
    } else {
      this.requests.push(data);
      // Enforce circular buffer
      while (this.requests.length > this.maxRequests) {
        const removed = this.requests.shift();
        this.expanded.delete(removed.id);
        delete this.activeTab[removed.id];
      }
    }

    this.renderList();
    this._updateCount();
    this._updateFabBadge();
  },

  _updateCount() {
    const total = this.requests.length;
    const filtered = SpotlightFilters.apply(this.requests).length;
    this._countEl.textContent = `(${total})`;

    if (filtered !== total) {
      this._filterCountEl.textContent = `${filtered}/${total}`;
    } else {
      this._filterCountEl.textContent = '';
    }

    // Notify background
    try {
      chrome.runtime?.sendMessage({ type: 'spotlight:request_count', count: total });
    } catch { /* ignore */ }
  },

  _updateFabBadge() {
    const badge = this.fab.querySelector('.fab-badge');
    if (!badge) return;
    const count = this.requests.length;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.style.display = count > 0 ? '' : 'none';
  },

  /**
   * Render the filtered request list.
   */
  renderList() {
    const filtered = SpotlightFilters.apply(this.requests);
    this._updateCount();

    if (filtered.length === 0) {
      const msg = this.requests.length === 0
        ? '<div class="empty-icon">\u{1F50D}</div>Waiting for API calls...'
        : '<div class="empty-icon">\u{1F50E}</div>No requests match filters';
      this.requestList.innerHTML = `<div class="spotlight-empty">${msg}</div>`;
      return;
    }

    // Build list — most recent at top
    const fragment = document.createDocumentFragment();
    for (let i = filtered.length - 1; i >= 0; i--) {
      fragment.appendChild(this._buildRow(filtered[i]));
    }

    this.requestList.innerHTML = '';
    this.requestList.appendChild(fragment);
  },

  _buildRow(req) {
    const isExpanded = this.expanded.has(req.id);
    const row = document.createElement('div');
    row.className = 'request-row' + (isExpanded ? ' expanded' : '') + (req.pending ? ' pending' : '');
    row.dataset.id = req.id;

    // Summary row
    const summary = document.createElement('div');
    summary.className = 'request-summary';

    // Type icon (F for fetch, X for XHR)
    const typeIcon = document.createElement('span');
    typeIcon.className = 'request-type-icon';
    typeIcon.textContent = req.type === 'fetch' ? 'F' : 'X';
    typeIcon.title = req.type === 'fetch' ? 'fetch()' : 'XMLHttpRequest';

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

    summary.appendChild(typeIcon);
    summary.appendChild(method);
    summary.appendChild(urlEl);
    summary.appendChild(status);
    summary.appendChild(duration);

    summary.addEventListener('click', () => {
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

    // Copy button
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

      // Copy as cURL (for request tab)
      if (type === 'request') {
        const curlBtn = document.createElement('button');
        curlBtn.className = 'btn-copy';
        curlBtn.textContent = 'cURL';
        curlBtn.style.marginRight = '4px';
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
      }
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
    let curl = `curl '${req.url}'`;
    if (req.method !== 'GET') {
      curl += ` -X ${req.method}`;
    }
    const headers = req.requestHeaders || {};
    Object.keys(headers).forEach(k => {
      curl += ` -H '${k}: ${headers[k]}'`;
    });
    if (req.requestBody && req.requestBody !== '[FormData]' && req.requestBody !== '[Binary data]') {
      curl += ` --data-raw '${req.requestBody.replace(/'/g, "'\\''")}'`;
    }
    return curl;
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
