# Spotlight — Live API Monitor

A Chrome extension that provides a **floating overlay** on any webpage showing real-time XHR/fetch API calls — no DevTools required.

## Why Spotlight?

Existing network monitoring tools require DevTools to be open, live inside a popup that closes on click-away, or are heavyweight request-modification suites. Spotlight fills the gap:

- **Always-visible overlay** — a small draggable panel that stays on screen while you interact with the page
- **Inline expandable bodies** — click any request to see headers, request body, and formatted JSON response
- **Smart filtering** — filter by domain, path, HTTP method, or status code in real time
- **Zero DevTools dependency** — works entirely with DevTools closed

## Features

- Real-time capture of all `fetch()` and `XMLHttpRequest` calls
- Floating, draggable, resizable panel with collapse/expand
- Color-coded status indicators (2xx green, 4xx orange, 5xx red)
- JSON syntax highlighting with collapsible nodes
- Filter bar: domain, URL path, method (GET/POST/PUT/DELETE/PATCH), status code
- Search across URLs, request bodies, and response bodies
- Request timing display
- Copy request/response as cURL or raw JSON
- Pause/resume capture
- Clear history
- Configurable max entry limit (circular buffer)
- Per-tab independent monitoring
- Toggle on/off via toolbar icon or keyboard shortcut

## Tech Stack

- **Manifest V3** Chrome Extension
- **Vanilla JavaScript** — no frameworks, minimal footprint
- **Shadow DOM** — fully encapsulated UI, zero CSS conflicts with host pages
- **Content Script + Main World Injection** — monkey-patches fetch/XHR for full body access

## Architecture

```
┌─────────────────────────────────────────────────┐
│  Page (Main World)                              │
│  interceptor.js                                 │
│  - Wraps fetch() and XMLHttpRequest             │
│  - Captures: URL, method, headers, req/res body │
│  - Dispatches CustomEvents to content script    │
└──────────────────┬──────────────────────────────┘
                   │ CustomEvent
┌──────────────────▼──────────────────────────────┐
│  Content Script (Isolated World)                │
│  content.js                                     │
│  - Listens for intercepted request events       │
│  - Renders Shadow DOM floating overlay panel    │
│  - Handles filtering, search, expand/collapse   │
│  - Sends data to background for persistence     │
└──────────────────┬──────────────────────────────┘
                   │ chrome.runtime messages
┌──────────────────▼──────────────────────────────┐
│  Service Worker (Background)                    │
│  background.js                                  │
│  - Manages extension icon badge (request count) │
│  - Stores settings in chrome.storage            │
│  - Handles toolbar icon click toggle            │
└─────────────────────────────────────────────────┘
```

## Installation (Development)

1. Clone this repository
2. Open `chrome://extensions/` in Chrome
3. Enable **Developer mode** (top right toggle)
4. Click **Load unpacked** and select the project root directory
5. Navigate to any webpage — the Spotlight panel appears in the bottom-right corner

## Permissions

| Permission | Why |
|---|---|
| `activeTab` | Know which tab is active for badge updates |
| `storage` | Persist user settings (filters, panel position, preferences) |
| `scripting` | Inject interceptor into page main world (bypasses CSP) |
| `host_permissions: <all_urls>` | Run on all websites to monitor API calls |

## Known Limitations

- Cannot intercept requests made inside **Web Workers** or the page's own **Service Worker**
- Cannot run on `chrome://` pages, the Chrome Web Store, or other extension pages
- Requests made before the interceptor script loads (very early in page lifecycle) may be missed
- Binary responses (images, files) are not displayed (detected and skipped)

## License

MIT
