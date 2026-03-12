/**
 * Spotlight Filters
 * Handles filtering logic for the request list.
 */

const SpotlightFilters = {
  state: {
    method: 'ALL',
    status: 'ALL',
    search: ''
  },

  _searchRegex: null,
  _searchRegexSource: null,

  /**
   * Update a filter value.
   */
  set(key, value) {
    this.state[key] = value;
    if (key === 'search') {
      this._searchRegex = null;
      this._searchRegexSource = null;
      if (value) {
        // Detect /pattern/flags syntax
        const m = value.match(/^\/(.+)\/([gimsuy]*)$/);
        if (m) {
          try {
            this._searchRegex = new RegExp(m[1], m[2] || undefined);
            this._searchRegexSource = value;
          } catch { /* invalid regex — fall back to plain text */ }
        }
      }
    }
  },

  /**
   * Test if a haystack string matches the current search.
   * Supports plain text (case-insensitive) and /regex/flags syntax.
   */
  searchMatches(haystack) {
    if (!this.state.search) return true;
    if (this._searchRegex) {
      return this._searchRegex.test(haystack);
    }
    return haystack.toLowerCase().includes(this.state.search.toLowerCase());
  },

  /**
   * Test if a request passes all active filters.
   * @param {object} req - The request object
   * @returns {boolean}
   */
  matches(req) {
    // Method filter
    if (this.state.method !== 'ALL') {
      if (this.state.method === 'WS') { if (req.type !== 'ws') return false; }
      else if (this.state.method === 'GQL') {
        // GQL detection: request body has a 'query' field
        if (!req.requestBody) return false;
        try { const p = JSON.parse(req.requestBody); if (typeof p.query !== 'string') return false; } catch { return false; }
      }
      else if (req.method !== this.state.method) return false;
    }

    // Status filter (skip for WS)
    if (this.state.status !== 'ALL' && req.type !== 'ws') {
      const s = req.status;
      switch (this.state.status) {
        case '2xx': if (s < 200 || s > 299) return false; break;
        case '3xx': if (s < 300 || s > 399) return false; break;
        case '4xx': if (s < 400 || s > 499) return false; break;
        case '5xx': if (s < 500 || s > 599) return false; break;
        case 'ERR': if (s !== 0 && !req.error) return false; break;
      }
    }

    // Search filter (URL, request body, response body)
    if (this.state.search) {
      const haystack = [
        req.url,
        req.requestBody,
        req.responseBody
      ].filter(Boolean).join(' ');

      if (!this.searchMatches(haystack)) return false;
    }

    return true;
  },

  /**
   * Filter an array of requests.
   * @param {Array} requests
   * @returns {Array} filtered requests
   */
  apply(requests) {
    return requests.filter(req => this.matches(req));
  },

  /**
   * Test if a haystack matches an arbitrary search string.
   * Supports plain text (case-insensitive) and /regex/flags syntax.
   * Use this for non-network searches (console, etc.).
   */
  testSearch(searchStr, haystack) {
    if (!searchStr) return true;
    const m = searchStr.match(/^\/(.+)\/([gimsuy]*)$/);
    if (m) {
      try { return new RegExp(m[1], m[2] || undefined).test(haystack); } catch { /* invalid regex */ }
    }
    return haystack.toLowerCase().includes(searchStr.toLowerCase());
  }
};
