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

  function showOnboardingToast(shadow) {
    const toast = document.createElement('div');
    toast.setAttribute('style', [
      'position: fixed',
      'bottom: 24px',
      'right: 24px',
      'background: #1a1a1a',
      'color: #fff',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      'font-size: 13px',
      'padding: 12px 18px',
      'border-radius: 10px',
      'box-shadow: 0 4px 20px rgba(0,0,0,0.25)',
      'z-index: 2147483647',
      'pointer-events: auto',
      'opacity: 0',
      'transform: translateY(10px)',
      'transition: opacity 0.3s ease, transform 0.3s ease',
      'max-width: 320px',
      'line-height: 1.5'
    ].join(';'));
    toast.innerHTML = `
      <div style="font-weight:600;margin-bottom:4px;">Spotlight is ready</div>
      <div style="color:#aaa;">Click the extension icon or press <kbd style="background:#333;padding:1px 5px;border-radius:3px;font-size:12px;">Ctrl+Shift+Q</kbd> to start monitoring.</div>
    `;
    shadow.appendChild(toast);

    // Animate in
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0)';
      });
    });

    // Auto-dismiss after 5 seconds
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      setTimeout(() => toast.remove(), 300);
    }, 5000);
  }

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
        // Initialize the panel (starts hidden by default)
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

        // Check initial visibility state (default is hidden)
        try {
          chrome.runtime?.sendMessage({ type: 'spotlight:get_state' }, (response) => {
            if (response && response.visible) {
              SpotlightPanel.setVisibility(true);
            }
          });
        } catch { /* ignore */ }

        // Show onboarding toast on first install (only once)
        try {
          chrome.runtime?.sendMessage({ type: 'spotlight:check_onboarding' }, (response) => {
            if (response && response.showOnboarding) {
              showOnboardingToast(shadow);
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
