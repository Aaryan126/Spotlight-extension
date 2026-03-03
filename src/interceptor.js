/**
 * Spotlight Interceptor — injected into page MAIN world.
 * Monkey-patches fetch() and XMLHttpRequest to capture all API calls.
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
})();
