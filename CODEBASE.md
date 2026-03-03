# Spotlight — Codebase Documentation

Complete technical documentation of every file in the extension, what it does, and how the pieces connect.

---

## Project Structure

```
Spotlight/
├── manifest.json                 # Extension manifest (Manifest V3)
├── README.md                     # Project overview and installation guide
├── plan.md                       # Implementation plan and architecture decisions
├── CODEBASE.md                   # This file
├── icons/
│   ├── icon16.png                # Toolbar icon (16x16)
│   ├── icon48.png                # Extensions page icon (48x48)
│   └── icon128.png               # Web Store / install icon (128x128)
├── src/
│   ├── interceptor.js            # Injected into page MAIN world
│   ├── content.js                # Content script — orchestrator
│   ├── background.js             # Service worker
│   └── panel/
│       ├── panel.js              # Floating overlay UI logic
│       ├── panel.css             # Overlay styles (dark theme)
│       ├── filters.js            # Request filtering engine
│       └── json-formatter.js     # JSON syntax highlighting + collapsible tree
└── popup/
    ├── popup.html                # Toolbar popup markup
    ├── popup.css                 # Popup styles
    └── popup.js                  # Popup settings logic
```

---

## Data Flow

```
┌──────────────────────────────────────────────────────────────┐
│  MAIN WORLD (page context)                                   │
│                                                              │
│  interceptor.js                                              │
│  ├─ Wraps window.fetch() and XMLHttpRequest                  │
│  ├─ Captures: URL, method, headers, request body,            │
│  │   response body, status, timing                           │
│  └─ Dispatches CustomEvent('__spotlight_request__')          │
└──────────────────────┬───────────────────────────────────────┘
                       │ CustomEvent on window
┌──────────────────────▼───────────────────────────────────────┐
│  ISOLATED WORLD (content script context)                     │
│                                                              │
│  filters.js        → SpotlightFilters (filtering engine)     │
│  json-formatter.js → SpotlightJSON (JSON tree renderer)      │
│  panel.js          → SpotlightPanel (overlay UI manager)     │
│  content.js        → Orchestrator                            │
│  ├─ Injects interceptor.js via <script> tag                  │
│  ├─ Creates Shadow DOM host on document.body                 │
│  ├─ Loads panel.css from extension resources                 │
│  ├─ Calls SpotlightPanel.init(shadowRoot, css)               │
│  └─ Relays CustomEvents → SpotlightPanel.addRequest()        │
└──────────────────────┬───────────────────────────────────────┘
                       │ chrome.runtime.sendMessage
┌──────────────────────▼───────────────────────────────────────┐
│  SERVICE WORKER (background)                                 │
│                                                              │
│  background.js                                               │
│  ├─ Tracks per-tab state (visible, request count)            │
│  ├─ Updates toolbar badge with request count                 │
│  ├─ Handles Ctrl+Shift+Q toggle command                      │
│  └─ Cleans up state when tabs close                          │
└──────────────────────────────────────────────────────────────┘
```

---

## File-by-File Breakdown

### `manifest.json`

The Manifest V3 extension configuration.

**Key declarations:**

| Field | Value | Why |
|---|---|---|
| `manifest_version` | `3` | Required for new Chrome extensions |
| `permissions` | `activeTab`, `storage`, `scripting` | Tab awareness, settings persistence, script injection |
| `host_permissions` | `<all_urls>` | Run on every website |
| `content_scripts.run_at` | `document_start` | Inject before page scripts execute (critical for interception) |
| `content_scripts.all_frames` | `true` | Capture requests from iframes too |
| `content_scripts.js` | 4 files in order | `filters.js` → `json-formatter.js` → `panel.js` → `content.js` |
| `web_accessible_resources` | `interceptor.js`, `panel.css` | Must be accessible from page context for injection |
| `commands` | `toggle-spotlight` | `Ctrl+Shift+Q` keyboard shortcut |

**Content script load order matters** — `filters.js`, `json-formatter.js`, and `panel.js` define globals (`SpotlightFilters`, `SpotlightJSON`, `SpotlightPanel`) that `content.js` depends on. Chrome loads them in the declared array order within the same isolated world, so the globals are shared.

---

### `src/interceptor.js`

**Purpose:** Monkey-patches `fetch()` and `XMLHttpRequest` in the page's main JavaScript world to intercept all API calls.

**Injection:** Loaded as a `<script src="...">` tag pointing to the extension's URL. Runs in the MAIN world (same context as the page's own JavaScript).

**Guard:** `window.__spotlightInterceptorActive__` prevents double-injection.

**Constants:**
- `MAX_BODY_SIZE = 102400` (100KB) — response/request bodies are truncated beyond this

**fetch() patch:**
```
originalFetch = window.fetch
window.fetch = async function(...args) {
  1. Parse request: URL, method, headers, body
     - Handles Request objects, plain URL strings, FormData, URLSearchParams, ArrayBuffer, Blob
  2. Dispatch "pending" event immediately (so UI shows the request before it completes)
  3. Call originalFetch()
  4. On success: clone response, read body as text (skip binary content types)
  5. Dispatch "complete" event with full data
  6. On error: dispatch "error" event, re-throw the error
  Return: the original Response object (untouched)
}
```

**XMLHttpRequest patch:**
- `open()` — captures method and URL, creates `__spotlight__` metadata object on the XHR instance
- `setRequestHeader()` — accumulates headers into the metadata object
- `send()` — captures request body, dispatches "pending" event, attaches load/error/abort/timeout listeners
- On completion: reads `responseText` or `JSON.stringify(response)`, parses `getAllResponseHeaders()`, dispatches "complete" event

**Anti-detection:** Patches `.toString()` on all wrapped functions to return `function X() { [native code] }`.

**Event payload shape:**
```js
{
  id: string,           // "sp_1_1709456789000"
  type: 'fetch' | 'xhr',
  method: string,       // "GET", "POST", etc.
  url: string,
  requestHeaders: {},
  requestBody: string | null,
  status: number,       // 0 while pending
  statusText: string,
  responseHeaders: {},
  responseBody: string | null,
  startTime: number,    // performance.now() timestamp
  duration: number,     // milliseconds
  pending: boolean,
  error: string | null
}
```

**Binary detection:** Skips reading response bodies for content types matching `image/*`, `audio/*`, `video/*`, `font/*`, or `octet-stream`. Displays `[Binary response — type]` instead.

---

### `src/content.js`

**Purpose:** Orchestrator script that wires everything together.

**Execution context:** Runs in Chrome's isolated content script world.

**Guard:** `window.__spotlightContentActive__` prevents double execution.

**Sequence:**

1. **Inject interceptor** — Creates a `<script src="chrome-extension://[id]/src/interceptor.js">` tag, appends to `<head>` or `<html>`. The `src` URL is obtained via `chrome.runtime.getURL()`. Script tag is removed after load.

2. **Wait for `document.body`** — Uses a `MutationObserver` on `document.documentElement` since the script runs at `document_start` (body may not exist yet).

3. **Create Shadow DOM host** — Creates a `<div id="__spotlight-root__">` with aggressive style reset (`all:initial !important`, `position:fixed`, `z-index:2147483647`, `pointer-events:none`). Attaches a **closed** shadow root (`mode: 'closed'`) so the page's JavaScript cannot access or manipulate the overlay.

4. **Load CSS** — Fetches `src/panel/panel.css` from extension resources via `chrome.runtime.getURL()` + `fetch()`.

5. **Initialize panel** — Calls `SpotlightPanel.init(shadow, cssText)`.

6. **Listen for intercepted requests** — Listens for `__spotlight_request__` CustomEvents on `window`, forwards `event.detail` to `SpotlightPanel.addRequest()`.

7. **Listen for background messages** — Handles `spotlight:set_visibility` messages from the background service worker (triggered by keyboard shortcut or popup toggle).

8. **Check initial state** — Sends `spotlight:get_state` to background to check if the panel should start hidden.

---

### `src/panel/filters.js`

**Purpose:** Provides filtering logic for the request list.

**Defines:** `const SpotlightFilters` (global in isolated world)

**State:**
```js
{
  method: 'ALL',    // 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS'
  status: 'ALL',    // 'ALL' | '2xx' | '3xx' | '4xx' | '5xx' | 'ERR'
  search: ''        // Free text — matches against URL, request body, response body
}
```

**Methods:**
- `set(key, value)` — Update a filter field
- `matches(req)` — Test if a single request passes all active filters. Returns boolean.
- `apply(requests)` — Filter an array of requests, returns a new array of matches.

**Search behavior:** Case-insensitive substring match across URL + request body + response body concatenated together.

---

### `src/panel/json-formatter.js`

**Purpose:** Parses JSON strings and renders them as a collapsible, syntax-highlighted DOM tree.

**Defines:** `const SpotlightJSON` (global in isolated world)

**Main method:** `render(text)` — Takes a string. Attempts `JSON.parse()`. If valid JSON, renders as an interactive tree. If not, renders as plain preformatted text.

**Rendering approach:** Recursively builds DOM elements:
- **Strings** → `<span class="json-string">"value"</span>`
- **Numbers** → `<span class="json-number">42</span>`
- **Booleans** → `<span class="json-boolean">true</span>`
- **Null** → `<span class="json-null">null</span>`
- **Objects** → Collapsible `{...}` with click toggle. Shows `{ 5 keys }` when collapsed.
- **Arrays** → Collapsible `[...]` with click toggle. Shows `[ 10 items ]` when collapsed.

**Auto-collapse:** Arrays with >20 items or objects with >15 keys are automatically collapsed when nested (depth > 0).

**Color scheme:**
| Type | Color | CSS class |
|---|---|---|
| Keys | Purple `#c084fc` | `.json-key` |
| Strings | Light blue `#a5d6ff` | `.json-string` |
| Numbers | Blue `#79c0ff` | `.json-number` |
| Booleans | Orange `#ffa657` | `.json-boolean` |
| Null | Gray `#6b7280` | `.json-null` |
| Brackets/braces | Dim gray `#8b949e` | `.json-bracket` |

---

### `src/panel/panel.js`

**Purpose:** The main UI component. Builds and manages the entire floating overlay inside the Shadow DOM.

**Defines:** `const SpotlightPanel` (global in isolated world)

**State:**
```js
{
  requests: [],        // All captured requests (circular buffer, max 500)
  expanded: Set(),     // IDs of currently expanded request rows
  activeTab: {},       // Map of request ID → active detail tab ('response' | 'request' | 'headers')
  isPaused: false,     // Whether capture is paused
  isVisible: true,     // Whether the panel is visible at all
  isCollapsed: false   // Whether the panel is minimized to FAB button
}
```

**init(shadowRoot, cssText):**
1. Injects CSS into shadow root via `<style>` tag
2. Creates the floating action button (FAB) for collapsed state
3. Creates the main panel with:
   - Title bar (logo, title, request count, pause/clear/minimize buttons)
   - Filter bar (method dropdown, status dropdown, search input, filtered count)
   - Request list (scrollable container)
4. Binds all event handlers

**UI Structure:**
```
Shadow Root
├── <style> (panel.css)
├── <button class="spotlight-fab hidden"> (collapsed state)
│   └── <span class="fab-badge">
└── <div class="spotlight-panel"> (main panel)
    ├── <div class="spotlight-resize"> (top-left resize handle)
    ├── <div class="spotlight-titlebar"> (draggable)
    │   ├── Logo "S"
    │   ├── Title + request count
    │   └── Controls: [Pause] [Clear] [Minimize]
    ├── <div class="spotlight-filters">
    │   ├── <select> Method filter
    │   ├── <select> Status filter
    │   ├── <input> Search
    │   └── <span> Filter count
    └── <div class="spotlight-requests"> (scrollable list)
        └── Request rows...
```

**Request row structure (collapsed):**
```
[F/X] [METHOD] [domain][/path?query]  [STATUS]  [DURATION]
```
- `F` = fetch, `X` = XMLHttpRequest
- Method: color-coded badge (GET=blue, POST=green, PUT=yellow, PATCH=purple, DELETE=red)
- URL: domain is dimmed, path is bright
- Status: color-coded (2xx=green, 3xx=lime, 4xx=orange, 5xx=red, pending=blue animated)
- Duration: formatted as `45ms` or `1.2s`

**Request row structure (expanded):**
```
[Summary row]
├── Tab bar: [Response] [Request] [Headers]
└── Tab content:
    ├── Response tab: Copy button + JSON tree / plain text
    ├── Request tab: Copy + cURL buttons + JSON tree / plain text
    └── Headers tab: General info table + Request headers table + Response headers table
```

**Drag:** Mousedown on titlebar starts drag. Tracks mouse delta from initial click position, updates panel `left`/`top` CSS. Clears `right`/`bottom` so positioning switches from bottom-right anchored to absolute.

**Resize:** Mousedown on top-left corner handle. Expands width/height while moving the panel position to keep the bottom-right corner anchored. Minimum size: 320x200px.

**Circular buffer:** When `requests.length > maxRequests` (default 500), oldest entries are shifted off. Their expanded/activeTab state is cleaned up.

**Pause behavior:** While paused, new requests are ignored. However, if a previously-pending request completes, it still gets updated (so you don't see stale "pending" entries).

**addRequest(data):** Called for every intercepted request event. Either inserts a new entry or updates an existing one (matched by `id`). The interceptor sends two events per request: one "pending" and one "complete". The `id` field links them.

**renderList():** Applies filters, builds DOM fragment in reverse order (newest first), replaces the request list innerHTML. Shows empty state messages when no requests exist or no requests match filters.

---

### `src/panel/panel.css`

**Purpose:** Complete styling for the floating overlay. Dark developer-friendly theme.

**Design tokens:**
| Token | Value | Usage |
|---|---|---|
| Background | `#1a1b26` | Main panel background (Tokyo Night inspired) |
| Surface | `#1e1f2e` | Title bar, filter bar |
| Deep surface | `#13141c` | Detail/expanded content area |
| Border | `#2d2f3d` | Dividers and borders |
| Text primary | `#e1e4e8` | Main text |
| Text secondary | `#c8ccd4` | Dimmer text |
| Text muted | `#6b7280` | Timestamps, counts, labels |
| Accent | `#6366f1` | Indigo — branding, active states, FAB |
| Success | `#4ade80` | 2xx status, POST method |
| Warning | `#fb923c` | 4xx status |
| Error | `#f87171` | 5xx status, DELETE method, ERR badge |

**Key CSS techniques:**
- `:host { all: initial }` — Resets all inherited styles from the host page
- `position: fixed; z-index: 2147483647` — Always on top (max 32-bit integer)
- `pointer-events: none` on host, `pointer-events: auto` on panel — Lets clicks pass through the zero-size host element
- Thin custom scrollbars via `::-webkit-scrollbar` and `scrollbar-width: thin`
- `@keyframes pulse` — Animated opacity on pending status badges
- Responsive: Panel goes full-width on viewports under 600px

**Method badge colors:**
| Method | Background | Text |
|---|---|---|
| GET | `#1e3a5f` | `#60a5fa` (blue) |
| POST | `#1a3a2a` | `#4ade80` (green) |
| PUT | `#3a2f1a` | `#fbbf24` (yellow) |
| PATCH | `#2d1f3a` | `#c084fc` (purple) |
| DELETE | `#3a1a1a` | `#f87171` (red) |
| OPTIONS | `#1a2f3a` | `#67e8f9` (cyan) |
| HEAD | `#2a2a2a` | `#9ca3af` (gray) |

---

### `src/background.js`

**Purpose:** Manifest V3 service worker. Manages per-tab state and handles cross-component communication.

**State:** `tabState` Map keyed by tab ID. Each entry: `{ visible: boolean, count: number }`.

**Message handlers:**

| Message type | Source | Action |
|---|---|---|
| `spotlight:request_count` | Content script | Updates badge text for the tab |
| `spotlight:get_state` | Content script / popup | Returns `{ visible }` for the tab |
| `spotlight:toggle` | Popup | Toggles visibility, returns new state |

**Command handler:** `toggle-spotlight` (Ctrl+Shift+Q) — Toggles visibility and sends `spotlight:set_visibility` message to the active tab's content script.

**Lifecycle handlers:**
- `tabs.onRemoved` — Cleans up `tabState` entry
- `tabs.onUpdated` (status=loading) — Resets request count to 0, updates badge

**Badge:** Indigo background (`#6366f1`), shows total request count as text. Empty string when count is 0 (hides badge).

---

### `popup/popup.html`

**Purpose:** Toolbar popup UI for quick settings.

**Layout:**
```
┌─────────────────────────┐
│ [S] Spotlight            │
├─────────────────────────┤
│ Enable on this tab [ON] │
├─────────────────────────┤
│ Max requests             │
│ ═══════════●═══  500    │
├─────────────────────────┤
│ Body truncation limit    │
│ ═══════════●═══  100KB  │
├─────────────────────────┤
│ v1.0.0    Ctrl+Shift+Q  │
└─────────────────────────┘
```

---

### `popup/popup.css`

**Purpose:** Styles for the popup. Matches the main panel's dark theme.

**Width:** Fixed at 280px (standard popup width).

**Slider styling:** Custom `-webkit-slider-thumb` with indigo circle, dark track.

---

### `popup/popup.js`

**Purpose:** Popup interactivity.

**On load:**
1. Reads saved settings from `chrome.storage.local` (`maxRequests`, `bodyLimitKB`)
2. Queries active tab, asks background for current visibility state
3. Updates toggle button appearance

**Toggle button:** Sends `spotlight:toggle` to background, then `spotlight:set_visibility` to the content script.

**Max requests slider:** Saves to `chrome.storage.local` and sends `spotlight:setting` message to the content script.

**Body limit slider:** Saves to `chrome.storage.local` (applied on next page load by the interceptor).

---

### `icons/icon16.png`, `icon48.png`, `icon128.png`

**Purpose:** Extension branding icons at required Chrome sizes.

**Design:** Purple circle (`#6366f1`) with white "S" letterform on transparent background. Anti-aliased edges. Generated programmatically as valid PNG files using raw RGBA pixel data + zlib compression.

---

## How Interception Works (Detailed)

### The Race Condition Problem

The interceptor must wrap `fetch`/`XHR` **before** the page's own JavaScript makes any API calls. This is solved by:

1. Content scripts declare `"run_at": "document_start"` in the manifest — they execute before the page's `<script>` tags are parsed.
2. The content script synchronously creates a `<script src="...interceptor.js">` tag as its first action.
3. The browser fetches the extension-local script (instant, no network) and executes it before continuing to parse the page's HTML.

### Communication Bridge

The interceptor runs in the **main world** (same as the page), while the panel runs in the **isolated world** (content script). They cannot share JavaScript variables. Communication uses `CustomEvent`:

```
Main world:   window.dispatchEvent(new CustomEvent('__spotlight_request__', { detail: data }))
                    │
                    ▼
Isolated world: window.addEventListener('__spotlight_request__', handler)
```

`CustomEvent.detail` is structured-cloned across worlds, so the data object is a clean copy (no reference sharing issues).

### Two-Phase Event Pattern

Each API call generates **two** events with the same `id`:

1. **Pending event** (`pending: true`) — dispatched immediately when `fetch()` or `xhr.send()` is called. Shows the request in the UI immediately with a pulsing "..." status.

2. **Complete event** (`pending: false`) — dispatched when the response arrives (or on error/abort/timeout). Updates the existing row in-place with status, response body, and duration.

`SpotlightPanel.addRequest()` matches events by `id` — if an entry with that `id` exists, it's updated rather than duplicated.

---

## Security Considerations

- **Closed Shadow DOM** — The page's JavaScript cannot access or manipulate the overlay via `document.querySelector()` or `shadowRoot` traversal.
- **No eval of page data** — Intercepted request/response bodies are rendered as text nodes or via safe DOM construction. HTML in response bodies is escaped (`_escapeHtml()`).
- **No cross-origin requests** — The extension only observes; it never makes its own network requests to external servers.
- **Minimal permissions** — Only `activeTab`, `storage`, `scripting`. No `webRequest`, `cookies`, or `tabs` (beyond `activeTab`).

---

## Limitations

| Limitation | Reason |
|---|---|
| Cannot intercept Web Worker requests | Workers have separate global scopes; main-world patching doesn't reach them |
| Cannot intercept page Service Worker fetches | SW fetch events go through the browser's network stack directly |
| Cannot run on `chrome://` pages | Chrome blocks all content scripts on privileged pages |
| Cannot run on Chrome Web Store | Chrome blocks extensions on `chrome.google.com/webstore` |
| Very early requests may be missed | Tiny window between page load and interceptor injection |
| Large binary responses not displayed | Intentionally skipped to avoid memory issues |
