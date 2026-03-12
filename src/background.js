/**
 * Spotlight Background Service Worker
 * Handles badge updates, toggle commands, and settings management.
 */

// Track panel visibility and request counts per tab
const tabState = new Map();

function getTabState(tabId) {
  if (!tabState.has(tabId)) {
    tabState.set(tabId, { visible: false, count: 0 });
  }
  return tabState.get(tabId);
}

// Update the badge for a tab
function updateBadge(tabId) {
  const state = getTabState(tabId);
  if (!state.visible) {
    chrome.action.setBadgeText({ text: 'OFF', tabId }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: '#999', tabId }).catch(() => {});
  } else {
    const text = state.count > 0 ? String(state.count) : '';
    chrome.action.setBadgeText({ text, tabId }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: '#1a1a1a', tabId }).catch(() => {});
  }
}

// Set default OFF badge on extension load
chrome.action.setBadgeText({ text: 'OFF' }).catch(() => {});
chrome.action.setBadgeBackgroundColor({ color: '#999' }).catch(() => {});

// One-time onboarding on first install
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.storage.local.set({ spotlightOnboarded: false });
  }
});

// Listen for messages from content scripts and popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id || message.tabId;

  switch (message.type) {
    case 'spotlight:request_count': {
      if (!tabId) return;
      const state = getTabState(tabId);
      state.count = message.count || 0;
      updateBadge(tabId);
      break;
    }
    case 'spotlight:get_state': {
      if (!tabId) { sendResponse({ visible: false }); return true; }
      const state = getTabState(tabId);
      sendResponse({ visible: state.visible });
      return true;
    }
    case 'spotlight:toggle': {
      if (!tabId) { sendResponse({ visible: false }); return true; }
      const state = getTabState(tabId);
      state.visible = !state.visible;
      updateBadge(tabId);
      sendResponse({ visible: state.visible });
      return true;
    }
    case 'spotlight:check_onboarding': {
      chrome.storage.local.get(['spotlightOnboarded'], (data) => {
        if (data.spotlightOnboarded === false) {
          chrome.storage.local.set({ spotlightOnboarded: true });
          sendResponse({ showOnboarding: true });
        } else {
          sendResponse({ showOnboarding: false });
        }
      });
      return true;
    }
    case 'spotlight:get_cookies': {
      const tab = sender.tab;
      if (tab?.url) {
        chrome.cookies.getAll({ url: tab.url }, (cookies) => {
          sendResponse({ cookies: cookies || [] });
        });
        return true;
      }
      sendResponse({ cookies: [] });
      return true;
    }
    case 'spotlight:delete_cookie': {
      const { name, url } = message;
      if (name && url) {
        chrome.cookies.remove({ name, url }, () => {
          sendResponse({ success: true });
        });
        return true;
      }
      sendResponse({ success: false });
      return true;
    }
  }
});

// Handle keyboard shortcut command
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'toggle-spotlight' && tab?.id) {
    const state = getTabState(tab.id);
    state.visible = !state.visible;
    updateBadge(tab.id);
    chrome.tabs.sendMessage(tab.id, {
      type: 'spotlight:set_visibility',
      visible: state.visible
    }).catch(() => {});
  }
});

// Clean up when tabs are closed
chrome.tabs.onRemoved.addListener((tabId) => {
  tabState.delete(tabId);
});

// Reset count on navigation, keep visibility state
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    const state = getTabState(tabId);
    state.count = 0;
    updateBadge(tabId);
  }
});
