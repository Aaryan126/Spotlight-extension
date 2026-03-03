# Spotlight — Implementation Plan

## Project Structure

```
Spotlight/
├── manifest.json              # MV3 manifest
├── README.md                  # Project readme
├── plan.md                    # This file
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── src/
│   ├── background.js          # Service worker
│   ├── content.js             # Content script — renders overlay, listens for events
│   ├── interceptor.js         # Injected into MAIN world — monkey-patches fetch/XHR
│   └── panel/
│       ├── panel.js           # Overlay panel UI logic (runs inside Shadow DOM)
│       ├── panel.css          # Overlay panel styles
│       ├── filters.js         # Filter/search logic
│       └── json-formatter.js  # JSON syntax highlighting + collapsible tree
└── popup/
    ├── popup.html             # Toolbar popup (simple toggle + settings)
    ├── popup.js
    └── popup.css
```

## Build Phases

### Phase 1: Foundation (Core Interception + Minimal Overlay)

**Goal**: Capture fetch/XHR calls and display them in a floating panel.

#### Step 1.1 — manifest.json
- Manifest V3
- Permissions: `activeTab`, `storage`, `scripting`
- Host permissions: `<all_urls>`
- Content script: `src/content.js` at `document_start`, all frames
- Background service worker: `src/background.js`
- Web accessible resources: `src/interceptor.js`
- Browser action with default popup

#### Step 1.2 — interceptor.js (Main World Script)
- Monkey-patch `window.fetch`:
  - Clone request, read body
  - Call original fetch
  - Clone response, read body
  - Dispatch CustomEvent `__spotlight_request__` with full data
- Monkey-patch `XMLHttpRequest`:
  - Override `open()` — capture method, URL
  - Override `setRequestHeader()` — capture headers
  - Override `send()` — capture request body
  - Listen to `load`, `error`, `abort` events — capture response
  - Dispatch CustomEvent with full data
- Data payload shape:
  ```js
  {
    id: string,           // unique ID (crypto.randomUUID or counter)
    type: 'fetch' | 'xhr',
    method: string,
    url: string,
    requestHeaders: object,
    requestBody: string | null,
    status: number,
    statusText: string,
    responseHeaders: object,
    responseBody: string | null,  // truncated if > 100KB
    responseType: string,
    startTime: number,
    duration: number,
    error: string | null
  }
  ```
- Patch `toString()` on wrapped functions to return native signatures

#### Step 1.3 — content.js (Content Script)
- On load: inject `interceptor.js` into main world via `chrome.scripting.executeScript` with `world: 'MAIN'`
  - Fallback: inject via `<script>` tag if scripting API unavailable
- Listen for `__spotlight_request__` CustomEvents on window
- Maintain requests array (circular buffer, max 500)
- Create Shadow DOM container:
  - `div#__spotlight-root__` appended to `document.body`
  - `attachShadow({ mode: 'closed' })`
- Mount panel UI inside shadow root
- Communicate with background.js via `chrome.runtime.sendMessage`

#### Step 1.4 — panel.js + panel.css (Floating Overlay UI)
- Panel structure:
  ```
  ┌─ Spotlight ──────────────────── _ □ ✕ ─┐
  │ [Filter bar: method | status | search ] │
  │──────────────────────────────────────────│
  │ GET  api.example.com/users    200  45ms │
  │ POST api.example.com/login    401  120ms│
  │ GET  api.example.com/data     200  89ms │
  │ ...                                     │
  │──────────────────────────────────────────│
  │ ▼ GET api.example.com/users   200  45ms │
  │   [Request] [Response] [Headers]        │
  │   {                                     │
  │     "users": [                          │
  │       { "id": 1, "name": "..." }        │
  │     ]                                   │
  │   }                                     │
  └──────────────────────────────────────────┘
  ```
- Fixed position: bottom-right by default
- Draggable via title bar
- Resizable via corner handle
- Collapsible to a small floating button
- Title bar controls: minimize, resize toggle, close (hides panel)
- Request list:
  - Each row: method badge, truncated URL, status code (color-coded), duration
  - Click to expand inline
  - Expanded view: tabs for Request Body, Response Body, Headers
- CSS:
  - Dark theme (developer-friendly)
  - Monospace font for JSON
  - Color coding: green 2xx, yellow 3xx, orange 4xx, red 5xx
  - Smooth expand/collapse animations
  - Max z-index: 2147483647
  - `all: initial` on host to reset inherited styles

#### Step 1.5 — background.js (Service Worker)
- Listen for `chrome.action.onClicked` — toggle panel visibility
- Update badge text with request count
- Store/retrieve settings from `chrome.storage.local`
- Handle messages from content script

### Phase 2: Filtering & Search

#### Step 2.1 — filters.js
- Filter controls in the panel header:
  - **Method dropdown**: ALL / GET / POST / PUT / PATCH / DELETE
  - **Status filter**: ALL / 2xx / 3xx / 4xx / 5xx / Failed
  - **URL search**: text input that filters by URL substring match
- Filters applied in real-time as requests stream in
- Filter state persisted across page navigation via chrome.storage

### Phase 3: JSON Formatting & Detail View

#### Step 3.1 — json-formatter.js
- Parse JSON responses and render as a collapsible tree
- Syntax highlighting:
  - Strings: green
  - Numbers: blue
  - Booleans: orange
  - Null: gray
  - Keys: default/white
- Click to collapse/expand objects and arrays
- Show array lengths and object key counts when collapsed
- Handle non-JSON responses: display as plain text with line wrapping
- Truncation indicator for large bodies ("> 100KB truncated")

### Phase 4: Polish & UX

#### Step 4.1 — Copy & Export
- "Copy as cURL" button on expanded request
- "Copy response" button (raw JSON)
- "Copy request body" button

#### Step 4.2 — Pause/Resume & Clear
- Pause button in title bar — stops capturing new requests (existing ones stay)
- Clear button — removes all captured requests
- Counter showing "X requests (Y filtered)"

#### Step 4.3 — Toolbar Popup
- popup.html: simple settings UI
  - Toggle Spotlight on/off for current tab
  - Max requests slider (100-1000)
  - Default panel position setting
  - Body truncation limit setting

#### Step 4.4 — Keyboard Shortcut
- Default: `Ctrl+Shift+Q` to toggle panel visibility
- Configurable in manifest via `commands`

### Phase 5: Icons & Branding
- Generate simple SVG-based icons at 16x16, 48x48, 128x128
- Spotlight beam / magnifying glass motif
- Badge shows live request count

---

## Implementation Order

1. **manifest.json** — get the extension loading
2. **interceptor.js** — fetch + XHR monkey-patching
3. **content.js** — injection + event listening + Shadow DOM setup
4. **panel.css** — full overlay styling
5. **panel.js** — request list rendering + expand/collapse
6. **json-formatter.js** — JSON tree view
7. **filters.js** — filter bar logic
8. **background.js** — badge, toggle, settings
9. **popup/** — settings UI
10. **Icons** — branding assets

## Key Design Decisions

- **Vanilla JS only** — no React/Preact/build step. Keeps the extension tiny (<50KB) and instantly loadable.
- **Shadow DOM (closed)** — complete style encapsulation. Host page CSS cannot leak in, our CSS cannot leak out.
- **Circular buffer** — cap at 500 requests by default. Old entries evicted automatically. Prevents memory leaks on long-running pages.
- **Body truncation at 100KB** — prevents memory issues with large API responses while still showing useful data.
- **Event-driven architecture** — interceptor dispatches events, content script listens. Clean separation of concerns. No polling.
