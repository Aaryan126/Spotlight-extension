document.addEventListener('DOMContentLoaded', () => {
  const toggleBtn = document.getElementById('toggle-btn');
  const themeBtn = document.getElementById('theme-btn');
  const maxRequestsSlider = document.getElementById('max-requests');
  const maxRequestsValue = document.getElementById('max-requests-value');
  const bodyLimitSlider = document.getElementById('body-limit');
  const bodyLimitValue = document.getElementById('body-limit-value');

  // Load theme setting
  chrome.storage.local.get(['spotlightDarkMode'], (data) => {
    const isDark = data.spotlightDarkMode === true;
    document.body.classList.toggle('dark', isDark);
    themeBtn.textContent = isDark ? 'ON' : 'OFF';
    themeBtn.classList.toggle('active', isDark);
  });

  // Toggle dark mode
  themeBtn.addEventListener('click', () => {
    const isDark = !document.body.classList.contains('dark');
    document.body.classList.toggle('dark', isDark);
    themeBtn.textContent = isDark ? 'ON' : 'OFF';
    themeBtn.classList.toggle('active', isDark);
    chrome.storage.local.set({ spotlightDarkMode: isDark });
    // Notify all tabs
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, {
          type: 'spotlight:set_theme',
          dark: isDark
        }).catch(() => {});
      });
    });
  });

  // Load current settings
  chrome.storage.local.get(['maxRequests', 'bodyLimitKB'], (data) => {
    if (data.maxRequests) {
      maxRequestsSlider.value = data.maxRequests;
      maxRequestsValue.textContent = data.maxRequests;
    }
    if (data.bodyLimitKB) {
      bodyLimitSlider.value = data.bodyLimitKB;
      bodyLimitValue.textContent = data.bodyLimitKB + 'KB';
    }
  });

  // Check current tab's visibility state
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      chrome.runtime.sendMessage({ type: 'spotlight:get_state' }, (response) => {
        if (response) {
          const isActive = response.visible !== false;
          toggleBtn.textContent = isActive ? 'ON' : 'OFF';
          toggleBtn.classList.toggle('active', isActive);
        }
      });
    }
  });

  // Toggle visibility
  toggleBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.runtime.sendMessage({ type: 'spotlight:toggle' }, (response) => {
          if (response) {
            toggleBtn.textContent = response.visible ? 'ON' : 'OFF';
            toggleBtn.classList.toggle('active', response.visible);
            // Notify content script
            chrome.tabs.sendMessage(tabs[0].id, {
              type: 'spotlight:set_visibility',
              visible: response.visible
            });
          }
        });
      }
    });
  });

  // Max requests setting
  maxRequestsSlider.addEventListener('input', () => {
    const val = parseInt(maxRequestsSlider.value);
    maxRequestsValue.textContent = val;
    chrome.storage.local.set({ maxRequests: val });
    // Notify active tab
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, {
          type: 'spotlight:setting',
          key: 'maxRequests',
          value: val
        });
      }
    });
  });

  // Body limit setting
  bodyLimitSlider.addEventListener('input', () => {
    const val = parseInt(bodyLimitSlider.value);
    bodyLimitValue.textContent = val + 'KB';
    chrome.storage.local.set({ bodyLimitKB: val });
  });
});
