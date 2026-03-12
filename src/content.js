/**
 * Spotlight Content Script
 * - Injects the interceptor into the page's main world
 * - Creates a Shadow DOM container
 * - Initializes the panel UI
 * - Relays intercepted request events to the panel
 *
 * Depends on (loaded before this via manifest):
 *   - SpotlightFilters  (src/panel/filters.js)
 *   - SpotlightJSON     (src/panel/json-formatter.js)
 *   - SpotlightPanel    (src/panel/panel.js)
 */

(function () {
  'use strict';

  // Guard against double execution
  if (window.__spotlightContentActive__) return;
  window.__spotlightContentActive__ = true;

  // ─── 1. Inject interceptor into MAIN world ────────────────────────

  try {
    const scriptUrl = chrome.runtime.getURL('src/interceptor.js');
    const script = document.createElement('script');
    script.src = scriptUrl;
    script.onload = () => script.remove();
    (document.head || document.documentElement).appendChild(script);
  } catch (err) {
    console.warn('[Spotlight] Could not inject interceptor:', err);
  }

  // ─── 2. Initialize panel once body is ready ───────────────────────

  function onBodyReady() {
    // Create Shadow DOM host
    const host = document.createElement('div');
    host.id = '__spotlight-root__';
    host.style.cssText = 'all:initial !important; position:fixed !important; z-index:2147483647 !important; top:0 !important; left:0 !important; width:0 !important; height:0 !important; pointer-events:none !important;';
    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: 'closed' });

    // Load CSS from extension resources
    const cssUrl = chrome.runtime.getURL('src/panel/panel.css');
    fetch(cssUrl)
      .then(r => r.text())
      .then(cssText => {
        // Initialize the panel
        SpotlightPanel.init(shadow, cssText);

        // ─── 3. Listen for intercepted requests ──────────────────
        window.addEventListener('__spotlight_request__', (e) => {
          if (e.detail) {
            SpotlightPanel.addRequest(e.detail);
          }
        });

        // ─── 3b. Listen for intercepted console entries ────────
        window.addEventListener('__spotlight_console__', (e) => {
          if (e.detail) {
            SpotlightPanel.addConsoleEntry(e.detail);
          }
        });

        // ─── 3c. Listen for WebSocket events ─────────────────
        window.addEventListener('__spotlight_ws__', (e) => {
          if (e.detail) {
            SpotlightPanel.addWebSocket(e.detail);
          }
        });

        window.addEventListener('__spotlight_ws_message__', (e) => {
          if (e.detail) {
            SpotlightPanel.addWebSocketMessage(e.detail);
          }
        });

        // ─── 3d. Listen for storage data from interceptor ───────
        window.addEventListener('__spotlight_storage_data__', (e) => {
          if (e.detail) {
            SpotlightPanel._handleStorageData(e.detail);
          }
        });

        // ─── 4. Listen for messages from background/popup ─────────
        chrome.runtime?.onMessage?.addListener((message) => {
          if (message.type === 'spotlight:set_visibility') {
            SpotlightPanel.setVisibility(message.visible);
          }
          if (message.type === 'spotlight:set_theme') {
            SpotlightPanel.setTheme(message.dark);
          }
        });

        // Check initial visibility state
        try {
          chrome.runtime?.sendMessage({ type: 'spotlight:get_state' }, (response) => {
            if (response && response.visible === false) {
              SpotlightPanel.setVisibility(false);
            }
          });
        } catch { /* ignore */ }
      })
      .catch(err => {
        console.warn('[Spotlight] Failed to load panel CSS:', err);
      });
  }

  // Wait for document.body
  if (document.body) {
    onBodyReady();
  } else {
    const observer = new MutationObserver(() => {
      if (document.body) {
        observer.disconnect();
        onBodyReady();
      }
    });
    observer.observe(document.documentElement, { childList: true });
  }
})();
