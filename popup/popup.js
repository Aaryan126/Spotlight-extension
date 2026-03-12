document.addEventListener('DOMContentLoaded', () => {
  const toggleBtn = document.getElementById('toggle-btn');
  const themeBtn = document.getElementById('theme-btn');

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

  // Check current tab's visibility state
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      chrome.runtime.sendMessage({ type: 'spotlight:get_state', tabId: tabs[0].id }, (response) => {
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
        chrome.runtime.sendMessage({ type: 'spotlight:toggle', tabId: tabs[0].id }, (response) => {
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
});
