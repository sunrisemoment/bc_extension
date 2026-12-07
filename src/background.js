const BRIDGE_FILES = ["src/core.js", "src/page-bridge.js"];
const GUI_URL = chrome.runtime.getURL("gui/index.html");
const LIVE_STATE_KEY = "bcCrashLabLiveSnapshot";
const CRASH_PAGE_FILTER = ["https://bc.game/game/crash*"];

chrome.action.onClicked.addListener(() => {
  void (async () => {
    const existingTabs = await chrome.tabs.query({ url: [GUI_URL] });
    const existingTab = existingTabs.find((tab) => typeof tab.id === "number");

    if (existingTab && typeof existingTab.id === "number") {
      await chrome.tabs.update(existingTab.id, { active: true });
      if (typeof existingTab.windowId === "number") {
        await chrome.windows.update(existingTab.windowId, { focused: true });
      }
      return;
    }

    await chrome.tabs.create({ url: GUI_URL });
  })();
});

async function ensureBridgeInTab(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    files: BRIDGE_FILES,
    injectImmediately: true,
    world: "MAIN",
  });
}

async function storeSnapshot(payload, sender) {
  const snapshot = {
    ...(payload || {}),
    tabId: sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null,
    tabUrl: sender.tab && sender.tab.url ? sender.tab.url : null,
    updatedAt: Date.now(),
  };

  await chrome.storage.local.set({
    [LIVE_STATE_KEY]: snapshot,
  });

  broadcastLiveSnapshot(snapshot);

  return snapshot;
}

function broadcastLiveSnapshot(snapshot) {
  chrome.runtime.sendMessage({
    type: "BC_CRASH_LAB_LIVE_SNAPSHOT_UPDATED",
    snapshot,
  }).catch(() => {
    // No listeners open (e.g. the GUI tab isn't open) - ignore.
  });
}

async function getLiveState() {
  const stored = await chrome.storage.local.get(LIVE_STATE_KEY);
  return stored[LIVE_STATE_KEY] || null;
}

async function findCrashTab(preferredTabId) {
  if (typeof preferredTabId === "number") {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab && /^https:\/\/bc\.game\/game\/crash/i.test(tab.url || "")) {
        return tab;
      }
    } catch {
      // Ignore stale tab ids.
    }
  }

  const liveState = await getLiveState();
  if (liveState && typeof liveState.tabId === "number") {
    try {
      const tab = await chrome.tabs.get(liveState.tabId);
      if (tab && /^https:\/\/bc\.game\/game\/crash/i.test(tab.url || "")) {
        return tab;
      }
    } catch {
      // Ignore stale tab ids.
    }
  }

  const tabs = await chrome.tabs.query({ url: CRASH_PAGE_FILTER });
  return tabs.find((tab) => typeof tab.id === "number") || null;
}

async function refreshFromCrashTab(preferredTabId) {
  const tab = await findCrashTab(preferredTabId);
  if (!tab || typeof tab.id !== "number") {
    throw new Error("Open https://bc.game/game/crash in another tab first.");
  }

  await ensureBridgeInTab(tab.id);

  const response = await chrome.tabs.sendMessage(tab.id, {
    type: "BC_CRASH_LAB_COLLECT_NOW",
  });

  if (!response || !response.ok) {
    throw new Error(
      response && response.error ? response.error : "Failed to collect live data."
    );
  }

  return response.snapshot || null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }

  if (message.type === "BC_CRASH_LAB_ENSURE_BRIDGE") {
    const tabId = sender.tab && sender.tab.id;
    if (typeof tabId !== "number") {
      sendResponse({ ok: false, error: "Missing tab context." });
      return undefined;
    }

    ensureBridgeInTab(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((error) =>
        sendResponse({
          ok: false,
          error: error && error.message ? error.message : String(error),
        })
      );

    return true;
  }

  if (message.type === "BC_CRASH_LAB_STORE_SNAPSHOT") {
    storeSnapshot(message.payload, sender)
      .then((snapshot) => sendResponse({ ok: true, snapshot }))
      .catch((error) =>
        sendResponse({
          ok: false,
          error: error && error.message ? error.message : String(error),
        })
      );

    return true;
  }

  if (message.type === "BC_CRASH_LAB_GET_LIVE_STATE") {
    getLiveState()
      .then((snapshot) => sendResponse({ ok: true, snapshot }))
      .catch((error) =>
        sendResponse({
          ok: false,
          error: error && error.message ? error.message : String(error),
        })
      );

    return true;
  }

  if (message.type === "BC_CRASH_LAB_REFRESH_SOURCE") {
    refreshFromCrashTab(message.tabId)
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
