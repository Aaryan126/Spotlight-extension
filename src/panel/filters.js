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

  /**
   * Update a filter value.
   */
  set(key, value) {
    this.state[key] = value;
  },

  /**
   * Test if a request passes all active filters.
   * @param {object} req - The request object
   * @returns {boolean}
   */
  matches(req) {
    // Method filter
    if (this.state.method !== 'ALL' && req.method !== this.state.method) {
      return false;
    }

    // Status filter
    if (this.state.status !== 'ALL') {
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
      const q = this.state.search.toLowerCase();
      const haystack = [
        req.url,
        req.requestBody,
        req.responseBody
      ].filter(Boolean).join(' ').toLowerCase();

      if (!haystack.includes(q)) return false;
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
  }
};
