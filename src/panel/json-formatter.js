/**
 * Spotlight JSON Formatter
 * Renders JSON as a collapsible, syntax-highlighted tree.
 */

const SpotlightJSON = {
  /**
   * Attempts to parse and render JSON, falls back to plain text.
   * @param {string} text - The text to render
   * @returns {HTMLElement} - The rendered element
   */
  render(text) {
    if (text == null || text === '') {
      const el = document.createElement('span');
      el.className = 'detail-empty';
      el.textContent = 'No content';
      return el;
    }

    // Try to parse as JSON
    try {
      const parsed = JSON.parse(text);
      const container = document.createElement('div');
      container.className = 'json-tree';
      container.appendChild(this._renderValue(parsed, 0, true));
      return container;
    } catch {
      // Not JSON — render as plain text
      const pre = document.createElement('div');
      pre.className = 'plain-text';
      pre.textContent = text;
      return pre;
    }
  },

  _renderValue(value, depth, isLast) {
    if (value === null) return this._renderNull(isLast);
    if (typeof value === 'string') return this._renderString(value, isLast);
    if (typeof value === 'number') return this._renderNumber(value, isLast);
    if (typeof value === 'boolean') return this._renderBoolean(value, isLast);
    if (Array.isArray(value)) return this._renderArray(value, depth, isLast);
    if (typeof value === 'object') return this._renderObject(value, depth, isLast);

    const span = document.createElement('span');
    span.textContent = String(value);
    return span;
  },

  _renderNull(isLast) {
    const span = document.createElement('span');
    span.innerHTML = `<span class="json-null">null</span>${isLast ? '' : '<span class="json-comma">,</span>'}`;
    return span;
  },

  _renderString(value, isLast) {
    const span = document.createElement('span');
    const escaped = this._escapeHtml(JSON.stringify(value));
    span.innerHTML = `<span class="json-string">${escaped}</span>${isLast ? '' : '<span class="json-comma">,</span>'}`;
    return span;
  },

  _renderNumber(value, isLast) {
    const span = document.createElement('span');
    span.innerHTML = `<span class="json-number">${value}</span>${isLast ? '' : '<span class="json-comma">,</span>'}`;
    return span;
  },

  _renderBoolean(value, isLast) {
    const span = document.createElement('span');
    span.innerHTML = `<span class="json-boolean">${value}</span>${isLast ? '' : '<span class="json-comma">,</span>'}`;
    return span;
  },

  _renderArray(arr, depth, isLast) {
    const container = document.createElement('span');

    if (arr.length === 0) {
      container.innerHTML = `<span class="json-bracket">[]</span>${isLast ? '' : '<span class="json-comma">,</span>'}`;
      return container;
    }

    const toggle = document.createElement('span');
    toggle.className = 'json-toggle';
    toggle.textContent = '\u25BC'; // ▼

    const openBracket = document.createElement('span');
    openBracket.className = 'json-bracket';
    openBracket.textContent = '[';

    const collapsedInfo = document.createElement('span');
    collapsedInfo.className = 'json-collapsed-info';
    collapsedInfo.textContent = ` ${arr.length} items `;
    collapsedInfo.style.display = 'none';

    const closeBracketCollapsed = document.createElement('span');
    closeBracketCollapsed.className = 'json-bracket';
    closeBracketCollapsed.textContent = ']';
    closeBracketCollapsed.style.display = 'none';

    const items = document.createElement('div');
    items.style.paddingLeft = '16px';

    arr.forEach((item, i) => {
      const line = document.createElement('div');
      line.appendChild(this._renderValue(item, depth + 1, i === arr.length - 1));
      items.appendChild(line);
    });

    const closeBracket = document.createElement('span');
    closeBracket.className = 'json-bracket';
    closeBracket.textContent = ']';

    const comma = document.createElement('span');
    comma.className = 'json-comma';
    comma.textContent = isLast ? '' : ',';

    container.appendChild(toggle);
    container.appendChild(openBracket);
    container.appendChild(collapsedInfo);
    container.appendChild(closeBracketCollapsed);
    container.appendChild(items);
    container.appendChild(closeBracket);
    container.appendChild(comma);

    let collapsed = false;
    toggle.addEventListener('click', () => {
      collapsed = !collapsed;
      toggle.textContent = collapsed ? '\u25B6' : '\u25BC'; // ▶ or ▼
      items.style.display = collapsed ? 'none' : '';
      closeBracket.style.display = collapsed ? 'none' : '';
      collapsedInfo.style.display = collapsed ? '' : 'none';
      closeBracketCollapsed.style.display = collapsed ? '' : 'none';
    });

    // Auto-collapse large arrays
    if (arr.length > 20 && depth > 0) {
      toggle.click();
    }

    return container;
  },

  _renderObject(obj, depth, isLast) {
    const keys = Object.keys(obj);
    const container = document.createElement('span');

    if (keys.length === 0) {
      container.innerHTML = `<span class="json-bracket">{}</span>${isLast ? '' : '<span class="json-comma">,</span>'}`;
      return container;
    }

    const toggle = document.createElement('span');
    toggle.className = 'json-toggle';
    toggle.textContent = '\u25BC';

    const openBrace = document.createElement('span');
    openBrace.className = 'json-bracket';
    openBrace.textContent = '{';

    const collapsedInfo = document.createElement('span');
    collapsedInfo.className = 'json-collapsed-info';
    collapsedInfo.textContent = ` ${keys.length} keys `;
    collapsedInfo.style.display = 'none';

    const closeBraceCollapsed = document.createElement('span');
    closeBraceCollapsed.className = 'json-bracket';
    closeBraceCollapsed.textContent = '}';
    closeBraceCollapsed.style.display = 'none';

    const items = document.createElement('div');
    items.style.paddingLeft = '16px';

    keys.forEach((key, i) => {
      const line = document.createElement('div');
      const keySpan = document.createElement('span');
      keySpan.innerHTML = `<span class="json-key">"${this._escapeHtml(key)}"</span>: `;
      line.appendChild(keySpan);
      line.appendChild(this._renderValue(obj[key], depth + 1, i === keys.length - 1));
      items.appendChild(line);
    });

    const closeBrace = document.createElement('span');
    closeBrace.className = 'json-bracket';
    closeBrace.textContent = '}';

    const comma = document.createElement('span');
    comma.className = 'json-comma';
    comma.textContent = isLast ? '' : ',';

    container.appendChild(toggle);
    container.appendChild(openBrace);
    container.appendChild(collapsedInfo);
    container.appendChild(closeBraceCollapsed);
    container.appendChild(items);
    container.appendChild(closeBrace);
    container.appendChild(comma);

    let collapsed = false;
    toggle.addEventListener('click', () => {
      collapsed = !collapsed;
      toggle.textContent = collapsed ? '\u25B6' : '\u25BC';
      items.style.display = collapsed ? 'none' : '';
      closeBrace.style.display = collapsed ? 'none' : '';
      collapsedInfo.style.display = collapsed ? '' : 'none';
      closeBraceCollapsed.style.display = collapsed ? '' : 'none';
    });

    // Auto-collapse large objects at depth
    if (keys.length > 15 && depth > 0) {
      toggle.click();
    }

    return container;
  },

  _escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
};
