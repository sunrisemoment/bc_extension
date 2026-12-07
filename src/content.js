(function initBCCrashCollector(root) {
  const BRIDGE_SOURCE = "BC_CRASH_LAB_BRIDGE";
  const HISTORY_TABLE_SELECTORS = [
    "#game-full-container table tbody",
    "#game-full-container [role='table'] [role='rowgroup']",
    "table tbody",
    "[role='table'] [role='rowgroup']",
  ];
  const HISTORY_ROW_SELECTORS = [
    "#game-full-container table tbody tr",
    "#game-full-container [role='rowgroup'] [role='row']",
    "table tbody tr",
    "[role='rowgroup'] [role='row']",
  ];
  // Exact hash-cell selector confirmed against the live BC.Game markup (see
  // Documents/extension/analysis.js HASH_SELECTOR). Network sniffing doesn't
  // catch this site's crash data, so this direct DOM lookup is the reliable path.
  const PROVEN_HASH_CELL_SELECTOR =
    "#game-full-container > div.flex.flex-col.max-w-\\[1216px\\].mx-auto > div.pb-4.relative > div.tabs-content > div > div.mt-2 > div > div.relative.w-full.overflow-auto.max-h-\\[40rem\\].rounded-xl.sm\\:max-h-\\[30rem\\] > table > tbody > tr:nth-child(1) > td.first\\:rounded-l-lg.last\\:rounded-r-lg.py-2\\.5.px-2.sm\\:px-4.align-middle.\\[\\&\\:has\\(\\[role\\=checkbox\\]\\)\\]\\:pr-0.dark\\:text-zinc-50.text-right.text-secondary.max-w-\\[10rem\\].truncate";
  const HASH_POLL_INTERVAL_MS = 1500;

  const state = {
    liveSnapshot: {
      hash: null,
      crashValue: null,
      source: "pending",
      channel: null,
      endpoint: null,
      capturedAt: null,
    },
    refreshTimer: null,
    refreshing: false,
  };

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function findFirstElement(selectors) {
    for (const selector of selectors) {
      const match = document.querySelector(selector);
      if (match) {
        return match;
      }
    }
    return null;
  }

  function findElements(selectors) {
    for (const selector of selectors) {
      const matches = Array.from(document.querySelectorAll(selector));
      if (matches.length) {
        return matches;
      }
    }
    return [];
  }

  function findHistoryButton() {
    const primaryButtons = Array.from(
      document.querySelectorAll("#game-full-container button, #game-full-container [role='tab']")
    );
    const fallbackButtons = Array.from(document.querySelectorAll("button, [role='tab']"));
    return [...primaryButtons, ...fallbackButtons].find((button) =>
      /history/i.test(button.textContent || "")
    );
  }

  async function openHistoryTab() {
    const button = findHistoryButton();
    if (!button) {
      return false;
    }

    const isActive =
      button.getAttribute("aria-selected") === "true" ||
      /active|selected/i.test(button.className);

    if (!isActive) {
      button.click();
      await wait(350);
    }

    return true;
  }

  function parseRowSnapshot(row) {
    if (!row) {
      return {};
    }

    const cells = Array.from(row.querySelectorAll("td, [role='cell']"))
      .map((cell) => cell.innerText.trim())
      .filter(Boolean);
    const joined = [row.innerText, ...cells].join(" | ");

    let hash = root.BCCrashCore.normalizeHash(joined);
    let crashValue = null;

    for (const text of cells) {
      if (!hash) {
        hash = root.BCCrashCore.normalizeHash(text);
      }

      if (crashValue == null) {
        crashValue = root.BCCrashCore.parseCrashValue(text);
      }

      if (hash && crashValue != null) {
        break;
      }
    }

    if (crashValue == null) {
      crashValue = root.BCCrashCore.parseCrashValue(joined);
    }

    return { hash, crashValue };
  }

  function scanDocumentForHash() {
    const gameContainer = document.querySelector("#game-full-container");
    const textSource = gameContainer ? gameContainer.innerText : document.body.innerText;
    const htmlSource = gameContainer ? gameContainer.innerHTML : document.body.innerHTML;

    return (
      root.BCCrashCore.normalizeHash(textSource) ||
      root.BCCrashCore.normalizeHash(htmlSource)
    );
  }

  function findFirstHistoryRow() {
    const rows = findElements(HISTORY_ROW_SELECTORS);
    return rows.find((row) => row.innerText && row.innerText.trim());
  }

  function findProvenHistoryRow() {
    try {
      const hashCell = document.querySelector(PROVEN_HASH_CELL_SELECTOR);
      return hashCell ? hashCell.closest("tr") : null;
    } catch {
      return null;
    }
  }

  async function scrapeDomSnapshot(options = {}) {
    if (options.allowOpenHistory) {
      await openHistoryTab();
    }

    const provenRow = findProvenHistoryRow();
    if (provenRow) {
      const rowSnapshot = parseRowSnapshot(provenRow);
      if (rowSnapshot.hash || rowSnapshot.crashValue != null) {
        return {
          hash: rowSnapshot.hash || scanDocumentForHash(),
          crashValue: rowSnapshot.crashValue,
          source: "dom/exact-row",
        };
      }
    }

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const table = findFirstElement(HISTORY_TABLE_SELECTORS);
      const row = findFirstHistoryRow();

      if (table && row) {
        const rowSnapshot = parseRowSnapshot(row);
        return {
          hash: rowSnapshot.hash || scanDocumentForHash(),
          crashValue: rowSnapshot.crashValue,
          source: "dom/table",
        };
      }

      await wait(250);
    }

    return {
      hash: scanDocumentForHash(),
      crashValue: null,
      source: "dom/fallback",
    };
  }

  async function reportSnapshot(snapshot) {
    try {
      await chrome.runtime.sendMessage({
        type: "BC_CRASH_LAB_STORE_SNAPSHOT",
        payload: snapshot,
      });
    } catch {
      // Ignore storage/report failures in the page collector.
    }
  }

  function mergeSnapshot(partial, source) {
    const nextSnapshot = {
      ...state.liveSnapshot,
      hash: partial.hash || state.liveSnapshot.hash,
      crashValue:
        partial.crashValue != null ? partial.crashValue : state.liveSnapshot.crashValue,
      channel: partial.channel || state.liveSnapshot.channel,
      endpoint: partial.endpoint || state.liveSnapshot.endpoint,
      source,
      capturedAt: partial.capturedAt || Date.now(),
    };

    const changed =
      nextSnapshot.hash !== state.liveSnapshot.hash ||
      nextSnapshot.crashValue !== state.liveSnapshot.crashValue ||
      nextSnapshot.source !== state.liveSnapshot.source;

    state.liveSnapshot = nextSnapshot;

    if (changed) {
      void reportSnapshot(nextSnapshot);
    }

    return nextSnapshot;
  }

  async function ensureBridge() {
    try {
      await chrome.runtime.sendMessage({ type: "BC_CRASH_LAB_ENSURE_BRIDGE" });
    } catch {
      // Continue with DOM scrape fallback only.
    }
  }

  async function refreshLiveData(reason, options = {}) {
    if (state.refreshing) {
      return state.liveSnapshot;
    }

    state.refreshing = true;
    try {
      const snapshot = await scrapeDomSnapshot(options);
      if (snapshot.hash || snapshot.crashValue != null) {
        return mergeSnapshot(snapshot, snapshot.source || `dom/${reason}`);
      }
      return state.liveSnapshot;
    } finally {
      state.refreshing = false;
    }
  }

  function scheduleRefresh(reason, delay = 350) {
    if (state.refreshTimer) {
      clearTimeout(state.refreshTimer);
    }

    state.refreshTimer = root.setTimeout(() => {
      state.refreshTimer = null;
      void refreshLiveData(reason);
    }, delay);
  }

  function handleBridgeMessage(event) {
    if (event.source !== window || !event.data || event.data.source !== BRIDGE_SOURCE) {
      return;
    }

    const payload = event.data.payload || {};
    if (!payload.hash && payload.crashValue == null) {
      return;
    }

    mergeSnapshot(
      {
        hash: payload.hash,
        crashValue: payload.crashValue,
        channel: payload.channel || null,
        endpoint: payload.endpoint || null,
        capturedAt: payload.capturedAt || Date.now(),
      },
      payload.channel ? `bridge/${payload.channel}` : "bridge"
    );
  }

  async function waitForBody() {
    if (document.body) {
      return;
    }

    await new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (document.body) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return undefined;
    }

    if (message.type === "BC_CRASH_LAB_GET_LIVE_SNAPSHOT") {
      sendResponse({ ok: true, snapshot: state.liveSnapshot });
      return undefined;
    }

    if (message.type === "BC_CRASH_LAB_COLLECT_NOW") {
      refreshLiveData("manual", { allowOpenHistory: true })
        .then((snapshot) => sendResponse({ ok: true, snapshot }))
        .catch((error) =>
          sendResponse({
            ok: false,
            error: error && error.message ? error.message : String(error),
          })
        );

      return true;
    }

    return undefined;
  });

  async function init() {
    await waitForBody();
    root.addEventListener("message", handleBridgeMessage);
    await ensureBridge();

    await wait(1200);
    await refreshLiveData("startup", { allowOpenHistory: false });

    const observer = new MutationObserver(() => {
      scheduleRefresh("mutation");
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    // Primary trigger: network sniffing doesn't catch this site's crash data,
    // so poll the confirmed hash cell directly at the same cadence proven to
    // work in the sibling extension (Documents/extension).
    root.setInterval(() => {
      void refreshLiveData("poll");
    }, HASH_POLL_INTERVAL_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      void init();
    });
  } else {
    void init();
  }
})(window);
