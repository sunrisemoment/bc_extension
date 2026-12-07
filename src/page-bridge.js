(function initBCCrashBridge(root) {
  if (root.__bcCrashLabBridgeInstalled) {
    return;
  }
  root.__bcCrashLabBridgeInstalled = true;

  const MESSAGE_SOURCE = "BC_CRASH_LAB_BRIDGE";
  const HASH_KEY_RE = /(hash|serverhash|gamehash|seed)/i;
  const CRASH_KEY_RE = /(crash|bust|multiplier|payout|result|odds)/i;
  const VISITED_LIMIT = 1500;

  function normalizeHash(value) {
    if (root.BCCrashCore && typeof root.BCCrashCore.normalizeHash === "function") {
      return root.BCCrashCore.normalizeHash(value);
    }

    if (typeof value !== "string") {
      return null;
    }

    const match = value.toLowerCase().match(/[a-f0-9]{64}/);
    return match ? match[0] : null;
  }

  function parseCrashValue(value) {
    if (root.BCCrashCore && typeof root.BCCrashCore.parseCrashValue === "function") {
      return root.BCCrashCore.parseCrashValue(value);
    }

    if (typeof value === "number" && Number.isFinite(value) && value > 0 && value < 100000) {
      return value;
    }

    if (typeof value !== "string") {
      return null;
    }

    const match = value.match(/(\d+(?:\.\d+)?)\s*x\b/i) || value.match(/\b(\d+(?:\.\d+)?)\b/);
    const parsed = Number.parseFloat((match || [])[1] || Number.NaN);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 100000 ? parsed : null;
  }

  function postSnapshot(payload) {
    root.postMessage(
      {
        source: MESSAGE_SOURCE,
        type: "SNAPSHOT",
        payload: {
          ...payload,
          capturedAt: Date.now(),
        },
      },
      "*"
    );
  }

  function shouldInspect(endpoint, contentType) {
    const haystack = `${endpoint || ""} ${contentType || ""}`.toLowerCase();
    return /(json|graphql|game|crash|history|verify|text)/.test(haystack);
  }

  function scanRawText(text) {
    if (typeof text !== "string" || text.length < 10) {
      return null;
    }

    const hash = normalizeHash(text);
    const crashMatch =
      text.match(/(?:crash|bust|multiplier|payout|result)["':\s]+(\d+(?:\.\d+)?)/i) ||
      text.match(/\b(\d+(?:\.\d+)?)\s*x\b/i);
    const crashValue = crashMatch ? parseCrashValue(crashMatch[1]) : null;

    if (!hash && crashValue == null) {
      return null;
    }

    return {
      hash,
      crashValue,
    };
  }

  function scanStructuredData(value, context, state = { visited: 0 }) {
    if (value == null || state.visited > VISITED_LIMIT) {
      return null;
    }

    state.visited += 1;

    if (Array.isArray(value)) {
      for (const item of value.slice(0, 40)) {
        const candidate = scanStructuredData(item, context, state);
        if (candidate && candidate.hash && candidate.crashValue != null) {
          return candidate;
        }
      }
      return null;
    }

    if (typeof value !== "object") {
      return null;
    }

    const entries = Object.entries(value);
    let hash = null;
    let crashValue = null;

    for (const [key, item] of entries) {
      if (!hash && HASH_KEY_RE.test(key)) {
        hash = normalizeHash(item);
      }
      if (crashValue == null && CRASH_KEY_RE.test(key)) {
        crashValue = parseCrashValue(item);
      }
    }

    if ((!hash || crashValue == null) && entries.length <= 20) {
      for (const [, item] of entries) {
        if (!hash) {
          hash = normalizeHash(item);
        }
        if (crashValue == null) {
          crashValue = parseCrashValue(item);
        }
        if (hash && crashValue != null) {
          break;
        }
      }
    }

    if (hash || crashValue != null) {
      return {
        hash,
        crashValue,
        channel: context.channel,
        endpoint: context.endpoint,
      };
    }

    for (const [, item] of entries) {
      const candidate = scanStructuredData(item, context, state);
      if (candidate && (candidate.hash || candidate.crashValue != null)) {
        return candidate;
      }
    }

    return null;
  }

  function handlePayload(rawPayload, context) {
    try {
      if (typeof rawPayload !== "string") {
        const candidate = scanStructuredData(rawPayload, context);
        if (candidate && (candidate.hash || candidate.crashValue != null)) {
          postSnapshot(candidate);
        }
        return;
      }

      const trimmed = rawPayload.trim();
      if (!trimmed) {
        return;
      }
      if (trimmed.length > 500000) {
        return;
      }

      try {
        const parsed = JSON.parse(trimmed);
        const candidate = scanStructuredData(parsed, context);
        if (candidate && (candidate.hash || candidate.crashValue != null)) {
          postSnapshot(candidate);
          return;
        }
      } catch {
        const candidate = scanRawText(trimmed);
        if (candidate && (candidate.hash || candidate.crashValue != null)) {
          postSnapshot({
            ...candidate,
            channel: context.channel,
            endpoint: context.endpoint,
          });
        }
      }
    } catch {
      // Avoid breaking the page if unexpected payloads appear.
    }
  }

  function patchFetch() {
    if (typeof root.fetch !== "function") {
      return;
    }

    const originalFetch = root.fetch;
    root.fetch = async function patchedFetch(...args) {
      const response = await originalFetch.apply(this, args);

      try {
        const url = typeof args[0] === "string" ? args[0] : args[0] && args[0].url;
        const contentType = response.headers.get("content-type") || "";
        if (!shouldInspect(url, contentType)) {
          return response;
        }
        const clone = response.clone();
        clone
          .text()
          .then((text) =>
            handlePayload(text, {
              channel: "fetch",
              endpoint: url || null,
            })
          )
          .catch(() => {});
      } catch {
        // Ignore clone failures.
      }

      return response;
    };
  }

  function patchXMLHttpRequest() {
    if (typeof root.XMLHttpRequest !== "function") {
      return;
    }

    const originalOpen = root.XMLHttpRequest.prototype.open;
    const originalSend = root.XMLHttpRequest.prototype.send;

    root.XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
      this.__bcCrashLabUrl = url;
      return originalOpen.call(this, method, url, ...rest);
    };

    root.XMLHttpRequest.prototype.send = function patchedSend(...args) {
      this.addEventListener(
        "load",
        () => {
          try {
            const contentType = this.getResponseHeader("content-type") || "";
            if (!shouldInspect(this.__bcCrashLabUrl, contentType)) {
              return;
            }
            handlePayload(this.responseText, {
              channel: "xhr",
              endpoint: this.__bcCrashLabUrl || null,
            });
          } catch {
            // Ignore non-text responses.
          }
        },
        { once: true }
      );
      return originalSend.apply(this, args);
    };
  }

  function patchWebSocket() {
    if (typeof root.WebSocket !== "function") {
      return;
    }

    const NativeWebSocket = root.WebSocket;

    function WrappedWebSocket(...args) {
      const socket = new NativeWebSocket(...args);
      const endpoint = args[0];

      socket.addEventListener("message", (event) => {
        handlePayload(event.data, {
          channel: "websocket",
          endpoint: endpoint || null,
        });
      });

      return socket;
    }

    WrappedWebSocket.prototype = NativeWebSocket.prototype;
    Object.setPrototypeOf(WrappedWebSocket, NativeWebSocket);
    root.WebSocket = WrappedWebSocket;
  }

  patchFetch();
  patchXMLHttpRequest();
  patchWebSocket();

  postSnapshot({
    channel: "bridge",
    endpoint: null,
  });
})(window);
