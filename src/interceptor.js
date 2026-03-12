/**
 * Spotlight Interceptor — injected into page MAIN world.
 * Monkey-patches fetch(), XMLHttpRequest, and console methods to capture
 * all API calls and console output.
 * Communicates captured data back to content script via CustomEvents.
 */
(function () {
  'use strict';

  // Guard against double-injection
  if (window.__spotlightInterceptorActive__) return;
  window.__spotlightInterceptorActive__ = true;

  const MAX_BODY_SIZE = 102400; // 100KB

  let requestCounter = 0;

  function generateId() {
    return 'sp_' + (++requestCounter) + '_' + Date.now();
  }

  function truncateBody(body) {
    if (body == null) return null;
    if (typeof body !== 'string') {
      try {
        body = String(body);
      } catch {
        return '[Unable to read body]';
      }
    }
    if (body.length > MAX_BODY_SIZE) {
      return body.substring(0, MAX_BODY_SIZE) + '\n\n--- Truncated at 100KB ---';
    }
    return body;
  }

  function safeHeaders(headers) {
    const result = {};
    try {
      if (headers instanceof Headers) {
        headers.forEach((value, key) => { result[key] = value; });
      } else if (typeof headers === 'object' && headers !== null) {
        Object.keys(headers).forEach(key => { result[key] = headers[key]; });
      }
    } catch { /* ignore */ }
    return result;
  }

  function dispatch(data) {
    try {
      window.dispatchEvent(new CustomEvent('__spotlight_request__', {
        detail: JSON.parse(JSON.stringify(data)) // deep clone to avoid reference issues
      }));
    } catch { /* ignore dispatch errors */ }
  }

  // ─── Console helpers ─────────────────────────────────────────────

  let consoleCounter = 0;

  function generateConsoleId() {
    return 'cl_' + (++consoleCounter) + '_' + Date.now();
  }

  function dispatchConsole(data) {
    try {
      // Data is already serialized (serializeArg produces plain strings/objects),
      // so we can pass directly without an expensive deep clone
      window.dispatchEvent(new CustomEvent('__spotlight_console__', {
        detail: data
      }));
    } catch { /* ignore dispatch errors */ }
  }

  const SERIALIZE_MAX = 10240; // 10KB per argument (not 100KB)

  function serializeArg(arg) {
    if (arg === null) return { type: 'null', value: 'null' };
    if (arg === undefined) return { type: 'undefined', value: 'undefined' };
    if (typeof arg === 'string') return { type: 'string', value: arg.length > SERIALIZE_MAX ? arg.substring(0, SERIALIZE_MAX) + '...' : arg };
    if (typeof arg === 'number' || typeof arg === 'boolean') return { type: typeof arg, value: String(arg) };
    if (arg instanceof Error) {
      return { type: 'error', value: arg.message, stack: arg.stack || '' };
    }
    // Skip DOM nodes — they're huge and circular
    if (typeof Node !== 'undefined' && arg instanceof Node) {
      return { type: 'string', value: `[${arg.nodeName || 'Node'}]` };
    }
    try {
      let charCount = 0;
      const json = JSON.stringify(arg, function (key, val) {
        charCount += (key.length + 4);
        if (charCount > SERIALIZE_MAX) return undefined; // bail early
        if (typeof val === 'string' && val.length > 500) return val.substring(0, 500) + '...';
        return val;
      }, 2);
      if (json === undefined) return { type: 'object', value: '[Unserializable]' };
      return { type: 'object', value: json.length > SERIALIZE_MAX ? json.substring(0, SERIALIZE_MAX) + '\n--- Truncated ---' : json };
    } catch {
      try {
        return { type: 'object', value: String(arg).substring(0, 200) };
      } catch {
        return { type: 'object', value: '[Unserializable]' };
      }
    }
  }

  function buildMessagePreview(args) {
    return args.map(a => {
      if (typeof a === 'string') return a;
      try { return String(a); } catch { return '[Object]'; }
    }).join(' ').substring(0, 200);
  }

  // ─── Patch fetch() ────────────────────────────────────────────────

  const originalFetch = window.fetch;

  window.fetch = async function (...args) {
    const id = generateId();
    const startTime = performance.now();
    let method = 'GET';
    let url = '';
    let requestHeaders = {};
    let requestBody = null;

    try {
      if (args[0] instanceof Request) {
        const req = args[0];
        method = req.method || 'GET';
        url = req.url;
        requestHeaders = safeHeaders(req.headers);
        try {
          requestBody = await req.clone().text();
        } catch { /* body may not be readable */ }
      } else {
        url = String(args[0]);
        const opts = args[1] || {};
        method = (opts.method || 'GET').toUpperCase();
        requestHeaders = safeHeaders(opts.headers || {});
        if (opts.body != null) {
          try {
            if (typeof opts.body === 'string') {
              requestBody = opts.body;
            } else if (opts.body instanceof FormData) {
              requestBody = '[FormData]';
            } else if (opts.body instanceof URLSearchParams) {
              requestBody = opts.body.toString();
            } else if (opts.body instanceof ArrayBuffer || opts.body instanceof Blob) {
              requestBody = '[Binary data]';
            } else {
              requestBody = String(opts.body);
            }
          } catch {
            requestBody = '[Unable to read body]';
          }
        }
      }
    } catch { /* ignore parsing errors */ }

    // Dispatch a "pending" entry immediately
    dispatch({
      id,
      type: 'fetch',
      method,
      url,
      requestHeaders,
      requestBody: truncateBody(requestBody),
      status: 0,
      statusText: 'Pending',
      responseHeaders: {},
      responseBody: null,
      startTime,
      duration: 0,
      pending: true,
      error: null
    });

    try {
      const response = await originalFetch.apply(this, args);
      const duration = performance.now() - startTime;

      let responseBody = null;
      const contentType = response.headers.get('content-type') || '';
      const isBinary = /^(image|audio|video|font)\//i.test(contentType) ||
        /octet-stream/i.test(contentType);

      if (!isBinary) {
        try {
          responseBody = await response.clone().text();
        } catch { /* streaming or unreadable */ }
      } else {
        responseBody = '[Binary response — ' + contentType + ']';
      }

      dispatch({
        id,
        type: 'fetch',
        method,
        url,
        requestHeaders,
        requestBody: truncateBody(requestBody),
        status: response.status,
        statusText: response.statusText,
        responseHeaders: safeHeaders(response.headers),
        responseBody: truncateBody(responseBody),
        startTime,
        duration: Math.round(duration),
        pending: false,
        error: null
      });

      return response;
    } catch (err) {
      const duration = performance.now() - startTime;
      dispatch({
        id,
        type: 'fetch',
        method,
        url,
        requestHeaders,
        requestBody: truncateBody(requestBody),
        status: 0,
        statusText: 'Failed',
        responseHeaders: {},
        responseBody: null,
        startTime,
        duration: Math.round(duration),
        pending: false,
        error: err.message || 'Network error'
      });
      throw err;
    }
  };

  // Preserve native toString appearance
  window.fetch.toString = () => 'function fetch() { [native code] }';
  Object.defineProperty(window.fetch, 'name', { value: 'fetch' });

  // ─── Patch XMLHttpRequest ─────────────────────────────────────────

  const XHRProto = XMLHttpRequest.prototype;
  const originalOpen = XHRProto.open;
  const originalSend = XHRProto.send;
  const originalSetRequestHeader = XHRProto.setRequestHeader;

  XHRProto.open = function (method, url, ...rest) {
    this.__spotlight__ = {
      id: generateId(),
      method: (method || 'GET').toUpperCase(),
      url: String(url),
      requestHeaders: {},
      requestBody: null,
      startTime: 0
    };
    return originalOpen.apply(this, [method, url, ...rest]);
  };

  XHRProto.setRequestHeader = function (name, value) {
    if (this.__spotlight__) {
      this.__spotlight__.requestHeaders[name] = value;
    }
    return originalSetRequestHeader.apply(this, arguments);
  };

  XHRProto.send = function (body) {
    if (this.__spotlight__) {
      const meta = this.__spotlight__;
      meta.startTime = performance.now();

      if (body != null) {
        try {
          if (typeof body === 'string') {
            meta.requestBody = body;
          } else if (body instanceof FormData) {
            meta.requestBody = '[FormData]';
          } else if (body instanceof ArrayBuffer || body instanceof Blob) {
            meta.requestBody = '[Binary data]';
          } else {
            meta.requestBody = String(body);
          }
        } catch {
          meta.requestBody = '[Unable to read body]';
        }
      }

      // Dispatch pending
      dispatch({
        id: meta.id,
        type: 'xhr',
        method: meta.method,
        url: meta.url,
        requestHeaders: meta.requestHeaders,
        requestBody: truncateBody(meta.requestBody),
        status: 0,
        statusText: 'Pending',
        responseHeaders: {},
        responseBody: null,
        startTime: meta.startTime,
        duration: 0,
        pending: true,
        error: null
      });

      const handleComplete = (isError) => {
        const duration = performance.now() - meta.startTime;
        let responseBody = null;
        let responseHeaders = {};

        try {
          const allHeaders = this.getAllResponseHeaders() || '';
          allHeaders.split('\r\n').forEach(line => {
            const idx = line.indexOf(':');
            if (idx > 0) {
              responseHeaders[line.substring(0, idx).trim().toLowerCase()] =
                line.substring(idx + 1).trim();
            }
          });
        } catch { /* ignore */ }

        const contentType = responseHeaders['content-type'] || '';
        const isBinary = /^(image|audio|video|font)\//i.test(contentType) ||
          /octet-stream/i.test(contentType);

        if (!isBinary && !isError) {
          try {
            if (this.responseType === '' || this.responseType === 'text') {
              responseBody = this.responseText;
            } else if (this.responseType === 'json') {
              responseBody = JSON.stringify(this.response);
            } else {
              responseBody = '[Response type: ' + this.responseType + ']';
            }
          } catch {
            responseBody = '[Unable to read response]';
          }
        } else if (isBinary) {
          responseBody = '[Binary response — ' + contentType + ']';
        }

        dispatch({
          id: meta.id,
          type: 'xhr',
          method: meta.method,
          url: meta.url,
          requestHeaders: meta.requestHeaders,
          requestBody: truncateBody(meta.requestBody),
          status: this.status,
          statusText: this.statusText || (isError ? 'Error' : ''),
          responseHeaders,
          responseBody: truncateBody(responseBody),
          startTime: meta.startTime,
          duration: Math.round(duration),
          pending: false,
          error: isError ? 'Request failed' : null
        });
      };

      this.addEventListener('load', () => handleComplete(false));
      this.addEventListener('error', () => handleComplete(true));
      this.addEventListener('abort', () => handleComplete(true));
      this.addEventListener('timeout', () => handleComplete(true));
    }

    return originalSend.apply(this, arguments);
  };

  // Preserve native toString appearance
  XHRProto.open.toString = () => 'function open() { [native code] }';
  XHRProto.send.toString = () => 'function send() { [native code] }';
  XHRProto.setRequestHeader.toString = () => 'function setRequestHeader() { [native code] }';

  // ─── Patch console methods ──────────────────────────────────────

  const originalConsole = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    info: console.info
  };

  ['log', 'warn', 'error', 'info'].forEach(level => {
    console[level] = function (...args) {
      // Always call original first
      originalConsole[level].apply(console, args);

      try {
        const serializedArgs = args.map(serializeArg);
        dispatchConsole({
          id: generateConsoleId(),
          type: 'console',
          level: level,
          args: serializedArgs,
          message: buildMessagePreview(args),
          timestamp: performance.now(),
          stack: null,
          source: null
        });
      } catch { /* never break the app */ }
    };

    console[level].toString = () => `function ${level}() { [native code] }`;
    Object.defineProperty(console[level], 'name', { value: level });
  });

  // ─── Catch uncaught errors ──────────────────────────────────────

  window.addEventListener('error', (event) => {
    try {
      dispatchConsole({
        id: generateConsoleId(),
        type: 'console',
        level: 'exception',
        args: [serializeArg(event.error || event.message)],
        message: event.message || 'Uncaught error',
        timestamp: performance.now(),
        stack: event.error?.stack || null,
        source: {
          file: event.filename || null,
          line: event.lineno || null,
          column: event.colno || null
        }
      });
    } catch { /* never interfere with error propagation */ }
  });

  window.addEventListener('unhandledrejection', (event) => {
    try {
      const reason = event.reason;
      const message = reason instanceof Error ? reason.message : String(reason);
      dispatchConsole({
        id: generateConsoleId(),
        type: 'console',
        level: 'exception',
        args: [serializeArg(reason)],
        message: 'Unhandled Promise Rejection: ' + message.substring(0, 200),
        timestamp: performance.now(),
        stack: reason instanceof Error ? reason.stack : null,
        source: null
      });
    } catch { /* never interfere */ }
  });

  // ─── Patch WebSocket ──────────────────────────────────────────────

  const OriginalWebSocket = window.WebSocket;

  let wsCounter = 0;

  function generateWsId() {
    return 'ws_' + (++wsCounter) + '_' + Date.now();
  }

  function dispatchWs(data) {
    try {
      window.dispatchEvent(new CustomEvent('__spotlight_ws__', {
        detail: JSON.parse(JSON.stringify(data))
      }));
    } catch { /* ignore */ }
  }

  function dispatchWsMessage(data) {
    try {
      window.dispatchEvent(new CustomEvent('__spotlight_ws_message__', {
        detail: JSON.parse(JSON.stringify(data))
      }));
    } catch { /* ignore */ }
  }

  window.WebSocket = function (url, protocols) {
    const wsId = generateWsId();
    const startTime = performance.now();
    const wsUrl = String(url);

    // Create the real WebSocket
    const ws = protocols !== undefined
      ? new OriginalWebSocket(url, protocols)
      : new OriginalWebSocket(url);

    // Dispatch "connecting" event
    dispatchWs({
      id: wsId,
      type: 'ws',
      url: wsUrl,
      readyState: 0,
      startTime,
      event: 'connecting',
      protocols: protocols ? (Array.isArray(protocols) ? protocols : [protocols]) : []
    });

    ws.addEventListener('open', () => {
      dispatchWs({
        id: wsId,
        type: 'ws',
        url: wsUrl,
        readyState: 1,
        startTime,
        event: 'open',
        protocol: ws.protocol || ''
      });
    });

    ws.addEventListener('close', (e) => {
      dispatchWs({
        id: wsId,
        type: 'ws',
        url: wsUrl,
        readyState: 3,
        startTime,
        duration: Math.round(performance.now() - startTime),
        event: 'close',
        code: e.code,
        reason: e.reason || '',
        wasClean: e.wasClean
      });
    });

    ws.addEventListener('error', () => {
      dispatchWs({
        id: wsId,
        type: 'ws',
        url: wsUrl,
        readyState: ws.readyState,
        startTime,
        event: 'error'
      });
    });

    ws.addEventListener('message', (e) => {
      let msgData = '';
      if (typeof e.data === 'string') {
        msgData = e.data.length > MAX_BODY_SIZE
          ? e.data.substring(0, MAX_BODY_SIZE) + '\n\n--- Truncated at 100KB ---'
          : e.data;
      } else if (e.data instanceof Blob) {
        msgData = `[Blob: ${e.data.size} bytes]`;
      } else if (e.data instanceof ArrayBuffer) {
        msgData = `[ArrayBuffer: ${e.data.byteLength} bytes]`;
      } else {
        msgData = '[Unknown data type]';
      }

      dispatchWsMessage({
        wsId,
        direction: 'received',
        data: msgData,
        timestamp: performance.now(),
        size: typeof e.data === 'string' ? e.data.length : (e.data?.size || e.data?.byteLength || 0)
      });
    });

    // Patch send to intercept outgoing messages
    const originalSend = ws.send.bind(ws);
    ws.send = function (data) {
      let msgData = '';
      let size = 0;
      if (typeof data === 'string') {
        size = data.length;
        msgData = data.length > MAX_BODY_SIZE
          ? data.substring(0, MAX_BODY_SIZE) + '\n\n--- Truncated at 100KB ---'
          : data;
      } else if (data instanceof Blob) {
        size = data.size;
        msgData = `[Blob: ${data.size} bytes]`;
      } else if (data instanceof ArrayBuffer) {
        size = data.byteLength;
        msgData = `[ArrayBuffer: ${data.byteLength} bytes]`;
      } else if (ArrayBuffer.isView(data)) {
        size = data.byteLength;
        msgData = `[${data.constructor.name}: ${data.byteLength} bytes]`;
      } else {
        msgData = '[Unknown data type]';
      }

      dispatchWsMessage({
        wsId,
        direction: 'sent',
        data: msgData,
        timestamp: performance.now(),
        size
      });

      return originalSend(data);
    };

    return ws;
  };

  // Copy static properties and prototype
  window.WebSocket.CONNECTING = 0;
  window.WebSocket.OPEN = 1;
  window.WebSocket.CLOSING = 2;
  window.WebSocket.CLOSED = 3;
  window.WebSocket.prototype = OriginalWebSocket.prototype;
  window.WebSocket.toString = () => 'function WebSocket() { [native code] }';
  Object.defineProperty(window.WebSocket, 'name', { value: 'WebSocket' });

  // ─── Listen for in-place replay requests ─────────────────────────

  window.addEventListener('__spotlight_replay_inplace__', async (event) => {
    try {
      const data = event.detail;
      if (!data || !data.url) return;

      const options = {
        method: data.method || 'GET',
        headers: data.headers || {}
      };

      if (data.body && data.body !== '[FormData]' && data.body !== '[Binary data]') {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(options.method)) {
          options.body = data.body;
        }
      }

      const startTime = performance.now();
      let result;

      try {
        // Use originalFetch to bypass interception (no duplicate entry)
        const response = await originalFetch(data.url, options);
        const duration = Math.round(performance.now() - startTime);

        let responseBody = null;
        const contentType = response.headers.get('content-type') || '';
        const isBinary = /^(image|audio|video|font)\//i.test(contentType) || /octet-stream/i.test(contentType);
        if (!isBinary) {
          try { responseBody = await response.clone().text(); } catch {}
        } else {
          responseBody = '[Binary response — ' + contentType + ']';
        }

        result = {
          status: response.status,
          statusText: response.statusText,
          responseHeaders: safeHeaders(response.headers),
          responseBody: truncateBody(responseBody),
          duration,
          error: null
        };
      } catch (err) {
        result = {
          status: 0,
          statusText: 'Failed',
          responseHeaders: {},
          responseBody: null,
          duration: Math.round(performance.now() - startTime),
          error: err.message || 'Network error'
        };
      }

      window.dispatchEvent(new CustomEvent('__spotlight_replay_result__', {
        detail: result
      }));
    } catch { /* ignore */ }
  });

  // ─── Listen for storage read requests ─────────────────────────

  window.addEventListener('__spotlight_read_storage__', () => {
    try {
      const readStorage = (store) => {
        const items = [];
        for (let i = 0; i < store.length; i++) {
          const key = store.key(i);
          items.push({ key, value: store.getItem(key) || '' });
        }
        return items.sort((a, b) => a.key.localeCompare(b.key));
      };
      window.dispatchEvent(new CustomEvent('__spotlight_storage_data__', {
        detail: {
          local: readStorage(localStorage),
          session: readStorage(sessionStorage)
        }
      }));
    } catch { /* ignore */ }
  });

  window.addEventListener('__spotlight_delete_storage__', (event) => {
    try {
      const { type, key } = event.detail;
      if (type === 'local') localStorage.removeItem(key);
      else sessionStorage.removeItem(key);
    } catch { /* ignore */ }
  });

  window.addEventListener('__spotlight_set_storage__', (event) => {
    try {
      const { type, key, value } = event.detail;
      if (type === 'local') localStorage.setItem(key, value);
      else sessionStorage.setItem(key, value);
    } catch { /* ignore */ }
  });
})();
