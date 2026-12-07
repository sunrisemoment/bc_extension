const GUI_SETTINGS_KEY = "bcCrashLabGuiSettings";
const PRESET_THRESHOLDS = [1, 2, 5, 10, 100, 1000];
const STREAK_THRESHOLDS = [1, 2, 3, 4, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
const PERCENT_WINDOW_SIZES = [100, 200, 500, 1000, 2000];
const PERCENT_WINDOW_OVERRIDES = {
    100: [1000, 2000, 5000, 10000, 20000],
    200: [2000, 5000, 10000, 20000, 40000],
    500: [5000, 10000, 20000, 50000, 100000],
    1000: [10000, 50000, 100000, 200000, 500000],
    2000: [20000, 40000, 100000, 200000, 500000],
};

function getPercentWindowSizes(threshold) {
    return PERCENT_WINDOW_OVERRIDES[threshold] || PERCENT_WINDOW_SIZES;
}
const DEFAULT_HISTORY_COUNT = 4000;
const ROLLING_WINDOW = 40;
const RECENT_GRID_COLUMNS = 20;
const RECENT_GRID_ROWS = 25;

const state = {
    selectedThreshold: 2,
    historyCount: DEFAULT_HISTORY_COUNT,
    salt: window.BCCrashCore ? window.BCCrashCore.DEFAULT_SALT : "",
    liveSnapshot: null,
    history: [],
    visibleStreakThresholds: [...STREAK_THRESHOLDS],
    rangeFrom: null,
    rangeTo: null,
    manualHashDirty: false,
    running: false,
    lastAnalyzedHash: null,
    elements: {},
};

document.addEventListener("DOMContentLoaded", () => {
    cacheElements();
    renderThresholdButtons();
    renderStreakThresholdFilters();
    bindEvents();
    void initializePage();
});

function cacheElements() {
    state.elements = {
        statusPill: document.getElementById("status-pill"),
        statusText: document.getElementById("status-text"),
        hashInput: document.getElementById("hash-input"),
        saltInput: document.getElementById("salt-input"),
        countInput: document.getElementById("count-input"),
        useLiveBtn: document.getElementById("use-live-btn"),
        refreshSourceBtn: document.getElementById("refresh-source-btn"),
        analyzeBtn: document.getElementById("analyze-btn"),
        thresholdButtons: document.getElementById("threshold-buttons"),
        customThresholdInput: document.getElementById("custom-threshold-input"),
        applyCustomThresholdBtn: document.getElementById("apply-custom-threshold"),
        rangeFromInput: document.getElementById("range-from-input"),
        rangeToInput: document.getElementById("range-to-input"),
        applyRangeBtn: document.getElementById("apply-range-btn"),
        rangeResult: document.getElementById("range-result"),
        liveCrash: document.getElementById("live-crash"),
        streakCaption: document.getElementById("streak-caption"),
        streakThresholdFilters: document.getElementById("streak-threshold-filters"),
        streakPanel: document.getElementById("streak-panel"),
        // overValueChart: document.getElementById("over-value-chart"),
        // underValueChart: document.getElementById("under-value-chart"),
        // underCountChart: document.getElementById("under-count-chart"),
        // overCountChart: document.getElementById("over-count-chart"),
        trendSummary: document.getElementById("trend-summary"),
        trendDepth: document.getElementById("trend-depth"),
        trendCaption: document.getElementById("trend-caption"),
        trendBoard: document.getElementById("trend-board"),
        recentCaption: document.getElementById("recent-caption"),
        // recentGrid: document.getElementById("recent-grid"),
    };
}

function bindEvents() {
    state.elements.hashInput.addEventListener("input", () => {
        state.manualHashDirty = true;
    });

    state.elements.saltInput.addEventListener("change", () => {
        state.salt = state.elements.saltInput.value.trim() || window.BCCrashCore.DEFAULT_SALT;
        persistSettings();
    });

    state.elements.countInput.addEventListener("change", () => {
        state.historyCount = clampHistoryCount(state.elements.countInput.value);
        state.elements.countInput.value = String(state.historyCount);
        persistSettings();
    });

    state.elements.useLiveBtn.addEventListener("click", () => {
        loadLiveHashIntoInput();
    });

    state.elements.refreshSourceBtn.addEventListener("click", () => {
        void refreshSource();
    });

    state.elements.analyzeBtn.addEventListener("click", () => {
        void runAnalysis("manual");
    });

    state.elements.applyCustomThresholdBtn.addEventListener("click", () => {
        const nextThreshold = Number.parseFloat(state.elements.customThresholdInput.value);
        if (!Number.isFinite(nextThreshold) || nextThreshold <= 0) {
            setStatus("error", "Enter a valid custom trend threshold.");
            return;
        }

        setSelectedThreshold(nextThreshold);
        state.elements.customThresholdInput.value = "";
        persistSettings();
    });

    state.elements.customThresholdInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            state.elements.applyCustomThresholdBtn.click();
        }
    });

    state.elements.applyRangeBtn.addEventListener("click", () => {
        const from = Number.parseFloat(state.elements.rangeFromInput.value);
        const to = Number.parseFloat(state.elements.rangeToInput.value);
        if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
            setStatus("error", "Enter a valid from/to range (from must be less than to).");
            return;
        }

        state.rangeFrom = from;
        state.rangeTo = to;
        renderRangeResult();
    });

    state.elements.rangeFromInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            state.elements.applyRangeBtn.click();
        }
    });

    state.elements.rangeToInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            state.elements.applyRangeBtn.click();
        }
    });

    chrome.runtime.onMessage.addListener((message) => {
        if (!message || message.type !== "BC_CRASH_LAB_LIVE_SNAPSHOT_UPDATED") {
            return undefined;
        }

        applyLiveSnapshot(message.snapshot || null, { autoAnalyze: true });
        return undefined;
    });
}

async function initializePage() {
    await loadSettings();
    applySettingsToInputs();
    renderEmptyState();

    const snapshot = await requestStoredLiveState();
    if (snapshot) {
        applyLiveSnapshot(snapshot, { autoAnalyze: false });
    }

    if (!state.liveSnapshot || !state.liveSnapshot.hash) {
        await refreshSource();
        return;
    }

    if (!state.manualHashDirty) {
        state.elements.hashInput.value = state.liveSnapshot.hash;
    }

    await runAnalysis("startup");
}

function clampHistoryCount(value) {
    return Math.max(100, Math.min(1000000, Number.parseInt(value, 10) || DEFAULT_HISTORY_COUNT));
}

async function loadSettings() {
    try {
        const stored = await chrome.storage.local.get(GUI_SETTINGS_KEY);
        const saved = stored[GUI_SETTINGS_KEY];
        if (!saved) {
            return;
        }

        if (Number.isFinite(saved.selectedThreshold) && saved.selectedThreshold > 0) {
            state.selectedThreshold = saved.selectedThreshold;
        }
        if (saved.salt) {
            state.salt = saved.salt;
        }
        state.historyCount = clampHistoryCount(saved.historyCount);
        if (Array.isArray(saved.visibleStreakThresholds)) {
            state.visibleStreakThresholds = normalizeVisibleStreakThresholds(saved.visibleStreakThresholds);
        }
    } catch {
        // Ignore optional settings failures.
    }
}

function persistSettings() {
    void chrome.storage.local.set({
        [GUI_SETTINGS_KEY]: {
            selectedThreshold: state.selectedThreshold,
            historyCount: state.historyCount,
            salt: state.salt,
            visibleStreakThresholds: state.visibleStreakThresholds,
        },
    });
}

function applySettingsToInputs() {
    state.elements.saltInput.value = state.salt || window.BCCrashCore.DEFAULT_SALT;
    state.elements.countInput.value = String(clampHistoryCount(state.historyCount));
    syncThresholdButtonState();
    syncStreakThresholdFilterState();
}

function setStatus(kind, message) {
    state.elements.statusPill.className = "status-pill";
    if (kind === "running") {
        state.elements.statusPill.classList.add("status-pill--running");
        state.elements.statusPill.textContent = "Working";
    } else if (kind === "error") {
        state.elements.statusPill.classList.add("status-pill--error");
        state.elements.statusPill.textContent = "Error";
    } else if (kind === "ready") {
        state.elements.statusPill.textContent = "Ready";
    } else {
        state.elements.statusPill.textContent = "Idle";
    }

    state.elements.statusText.textContent = message;
}

function renderThresholdButtons() {
    state.elements.thresholdButtons.innerHTML = PRESET_THRESHOLDS
        .map(
            (threshold) => `
                <button
                    class="threshold-btn"
                    type="button"
                    data-threshold="${threshold}"
                >
                    ${threshold}x
                </button>
            `
        )
        .join("");

    state.elements.thresholdButtons
        .querySelectorAll("[data-threshold]")
        .forEach((button) => {
            button.addEventListener("click", () => {
                setSelectedThreshold(Number.parseFloat(button.dataset.threshold));
                persistSettings();
            });
        });

    syncThresholdButtonState();
}

function syncThresholdButtonState() {
    state.elements.thresholdButtons
        .querySelectorAll("[data-threshold]")
        .forEach((button) => {
            const buttonThreshold = Number.parseFloat(button.dataset.threshold);
            button.classList.toggle("is-active", buttonThreshold === state.selectedThreshold);
        });
}

function renderStreakThresholdFilters() {
    state.elements.streakThresholdFilters.innerHTML = STREAK_THRESHOLDS
        .map(
            (threshold) => `
                <button
                    class="streak-filter-btn"
                    type="button"
                    data-streak-threshold="${threshold}"
                >
                    ${threshold}x
                </button>
            `
        )
        .join("");

    state.elements.streakThresholdFilters
        .querySelectorAll("[data-streak-threshold]")
        .forEach((button) => {
            button.addEventListener("click", () => {
                toggleVisibleStreakThreshold(Number.parseFloat(button.dataset.streakThreshold));
            });
        });

    syncStreakThresholdFilterState();
}

function toggleVisibleStreakThreshold(threshold) {
    const nextVisible = new Set(state.visibleStreakThresholds);
    if (nextVisible.has(threshold)) {
        nextVisible.delete(threshold);
    } else {
        nextVisible.add(threshold);
    }

    state.visibleStreakThresholds = normalizeVisibleStreakThresholds([...nextVisible]);
    syncStreakThresholdFilterState();
    persistSettings();
    renderDerivedViews();
}

function syncStreakThresholdFilterState() {
    state.elements.streakThresholdFilters
        .querySelectorAll("[data-streak-threshold]")
        .forEach((button) => {
            const buttonThreshold = Number.parseFloat(button.dataset.streakThreshold);
            const isVisible = state.visibleStreakThresholds.includes(buttonThreshold);
            button.classList.toggle("is-active", isVisible);
            button.setAttribute("aria-pressed", String(isVisible));
        });
}

function normalizeVisibleStreakThresholds(values) {
    return STREAK_THRESHOLDS.filter((threshold) => values.includes(threshold));
}

function setSelectedThreshold(threshold) {
    state.selectedThreshold = threshold;
    syncThresholdButtonState();
    renderDerivedViews();
}

async function requestStoredLiveState() {
    try {
        const response = await chrome.runtime.sendMessage({
            type: "BC_CRASH_LAB_GET_LIVE_STATE",
        });
        if (response && response.ok) {
            return response.snapshot || null;
        }
    } catch {
        // Ignore startup fetch failures.
    }
    return null;
}

function applyLiveSnapshot(snapshot, options = {}) {
    if (!snapshot) {
        renderLiveMetrics();
        return;
    }

    const previousHash = state.liveSnapshot && state.liveSnapshot.hash;
    state.liveSnapshot = snapshot;

    if (!state.manualHashDirty && snapshot.hash) {
        state.elements.hashInput.value = snapshot.hash;
    }

    renderLiveMetrics();

    if (
        options.autoAnalyze &&
        snapshot.hash &&
        snapshot.hash !== previousHash &&
        !state.running &&
        !state.manualHashDirty
    ) {
        void runAnalysis("live-update");
    }
}

function renderLiveMetrics() {
    const snapshot = state.liveSnapshot;
    state.elements.liveCrash.textContent =
        snapshot && snapshot.crashValue != null
            ? formatMultiplier(snapshot.crashValue)
            : "--";
}

function loadLiveHashIntoInput() {
    if (!state.liveSnapshot || !state.liveSnapshot.hash) {
        setStatus("error", "No live hash captured yet.");
        return;
    }

    state.manualHashDirty = false;
    state.elements.hashInput.value = state.liveSnapshot.hash;
    setStatus("ready", "Loaded the latest live hash into the analysis input.");
}

async function refreshSource() {
    setStatus("running", "Refreshing the BC.Game crash tab.");

    try {
        const response = await chrome.runtime.sendMessage({
            type: "BC_CRASH_LAB_REFRESH_SOURCE",
        });

        if (!response || !response.ok) {
            throw new Error(response && response.error ? response.error : "Refresh failed.");
        }

        applyLiveSnapshot(response.snapshot || null, { autoAnalyze: true });
        setStatus("ready", "Live crash data refreshed from the source tab.");
    } catch (error) {
        setStatus(
            "error",
            error && error.message ? error.message : "Could not refresh the source tab."
        );
    }
}

async function canAppendLatestRound(hash) {
    if (!state.history.length || !state.lastAnalyzedHash) {
        return false;
    }

    const derivedPreviousHash = await window.BCCrashCore.sha256Hex(hash);
    return derivedPreviousHash === state.lastAnalyzedHash;
}

async function appendLatestRound(hash) {
    const crashValue = await window.BCCrashCore.calculateCrashValue(hash, state.salt);
    const previous = state.history[state.history.length - 1];
    state.history.push({
        hash,
        crashValue,
        historyIndex: previous.historyIndex + 1,
        roundsAgo: 0,
    });

    if (state.history.length > state.historyCount) {
        state.history.shift();
    }

    state.lastAnalyzedHash = hash;
    state.manualHashDirty = false;
    renderDerivedViews();

    const mismatch = getValidationMessage();
    setStatus("ready", mismatch || `Appended 1 new round (${state.history.length} total).`);
}

async function runAnalysis(reason) {
    const hash = window.BCCrashCore.normalizeHash(state.elements.hashInput.value.trim());
    if (!hash) {
        setStatus("error", "A valid 64-character hash is required.");
        return;
    }

    state.running = true;
    state.historyCount = clampHistoryCount(state.elements.countInput.value);
    state.salt = state.elements.saltInput.value.trim() || window.BCCrashCore.DEFAULT_SALT;
    state.elements.countInput.value = String(state.historyCount);
    persistSettings();

    try {
        if (reason === "live-update" && (await canAppendLatestRound(hash))) {
            await appendLatestRound(hash);
            return;
        }

        setStatus("running", `Rebuilding ${state.historyCount} rounds from the ${reason} hash.`);
        state.history = await window.BCCrashCore.generateHistory(hash, state.salt, state.historyCount, {
            chunkSize: 200,
        });
        state.lastAnalyzedHash = hash;
        state.manualHashDirty = false;
        renderDerivedViews();

        const mismatch = getValidationMessage();
        setStatus("ready", mismatch || `Rebuilt ${state.history.length} rounds successfully.`);
    } catch (error) {
        setStatus(
            "error",
            error && error.message ? error.message : "History rebuild failed."
        );
    } finally {
        state.running = false;
    }
}

function getValidationMessage() {
    if (
        !state.liveSnapshot ||
        state.liveSnapshot.crashValue == null ||
        !state.history.length
    ) {
        return "";
    }

    const generatedLatest = state.history[state.history.length - 1].crashValue;
    const diff = Math.abs(generatedLatest - state.liveSnapshot.crashValue);
    if (diff <= 0.01) {
        return `Live crash matches the rebuilt latest value at ${formatMultiplier(generatedLatest)}.`;
    }

    return `Live crash ${formatMultiplier(
        state.liveSnapshot.crashValue
    )} does not match rebuilt latest value ${formatMultiplier(generatedLatest)}.`;
}

function renderDerivedViews() {
    if (!state.history.length) {
        renderEmptyState();
        return;
    }

    const values = state.history.map((entry) => entry.crashValue);
    renderStreakPanel(values);
    // renderCharts(values);
    renderTrendBoard(values);
    renderRangeResult();
    // renderRecentGrid(values);
}

function renderEmptyState() {
    const emptyMarkup = `<div class="empty-state">Rebuild a history to populate this section.</div>`;
    state.elements.streakPanel.innerHTML = emptyMarkup;
    // state.elements.overValueChart.innerHTML = emptyMarkup;
    // state.elements.underValueChart.innerHTML = emptyMarkup;
    // state.elements.underCountChart.innerHTML = emptyMarkup;
    // state.elements.overCountChart.innerHTML = emptyMarkup;
    state.elements.trendSummary.innerHTML = buildTrendSummaryMarkup();
    state.elements.trendDepth.textContent = "Max depth --";
    state.elements.trendCaption.textContent = `Threshold ${state.selectedThreshold}x`;
    state.elements.trendBoard.innerHTML = emptyMarkup;
    state.elements.rangeResult.innerHTML = emptyMarkup;
    // state.elements.recentGrid.innerHTML = emptyMarkup;
}

function buildRangeWindowMarkup(values, from, to) {
    const items = PERCENT_WINDOW_SIZES.map((windowSize) => {
        const windowValues = values.slice(-windowSize);
        const hits = windowValues.filter((value) => value >= from && value < to).length;
        const percent = windowValues.length > 0 ? (hits / windowValues.length) * 100 : 0;
        return `
            <span
                class="streak-line__percent"
                title="${hits}/${windowValues.length} rounds in [${from}, ${to}) in the last ${windowSize}"
            >
                <span class="streak-line__percent-label">${windowSize}:</span>
                <span class="streak-line__percent-value">${formatWindowPercent(percent)}</span>
            </span>
        `;
    }).join("");

    return `<span class="streak-line__percents">${items}</span>`;
}

function renderRangeResult() {
    const { rangeFrom: from, rangeTo: to } = state;
    if (from == null || to == null) {
        state.elements.rangeResult.innerHTML = "";
        return;
    }

    if (!state.history.length) {
        state.elements.rangeResult.innerHTML = `<div class="empty-state">Rebuild a history to populate this section.</div>`;
        return;
    }

    const values = state.history.map((entry) => entry.crashValue);
    state.elements.rangeResult.innerHTML = `
        <article class="streak-line">
            <div class="streak-line__meta">
                <span class="streak-line__threshold">${from}x&ndash;${to}x</span>
                <span class="streak-line__hint">${from} &le; x &lt; ${to}</span>
                ${buildRangeWindowMarkup(values, from, to)}
            </div>
        </article>
    `;
}

function renderStreakPanel(values) {
    const activeThresholds = normalizeVisibleStreakThresholds(state.visibleStreakThresholds);
    if (!activeThresholds.length) {
        state.elements.streakCaption.textContent = "No thresholds selected";
        state.elements.streakPanel.innerHTML = `
            <div class="empty-state">Enable one or more thresholds above to show streak depth.</div>
        `;
        return;
    }

    state.elements.streakCaption.textContent =
        `${activeThresholds.length} thresholds shown, ${values.length} rounds`;
    state.elements.streakPanel.innerHTML = activeThresholds
        .map((threshold) => renderStreakLine(values, threshold))
        .join("");
}

function getStreakDisplayMode(threshold) {
    if (threshold === 1) {
        return "above";
    }
    if (threshold > 5) {
        return "below";
    }
    return "dual";
}

function renderStreakLine(values, threshold) {
    const mode = getStreakDisplayMode(threshold);
    if (mode === "dual") {
        return renderDualStreakLine(buildDepthSequence(values, threshold), values);
    }
    return renderExceedStreakLine(buildExceedStreaks(values, threshold, mode), values);
}

const PERCENT_RED_CUTOFFS = {
    1: 2,
    10: 10,
    50: 2,
    100: 1,
    200: 0.05,
    500: 0.02,
    1000: 0.01,
};

function formatWindowPercent(percent) {
    if (percent === 0) {
        return "0.00%";
    }
    const decimals = percent < 1 ? 4 : 2;
    return `${percent.toFixed(decimals)}%`;
}

function buildPercentWindowMarkup(values, compareThreshold, threshold) {
    const useBelow = threshold === 1;
    const redCutoff = PERCENT_RED_CUTOFFS[threshold];
    const comparisonLabel = useBelow ? "&lt;" : "&ge;";

    const windows = getPercentWindowSizes(threshold).map((windowSize) => ({
        label: `${windowSize}:`,
        windowValues: values.slice(-windowSize),
        detail: `in the last ${windowSize}`,
    }));
    windows.push({
        label: "Total:",
        windowValues: values,
        detail: `across the current ${values.length}-round history`,
    });

    const items = windows
        .map(({ label, windowValues, detail }) => {
            const hits = windowValues.filter((value) =>
                useBelow ? value < compareThreshold : value >= compareThreshold
            ).length;
            const percent = windowValues.length > 0 ? (hits / windowValues.length) * 100 : 0;
            const isDanger = redCutoff !== undefined && percent < redCutoff;
            return `
                <span
                    class="streak-line__percent"
                    title="${hits}/${windowValues.length} rounds ${comparisonLabel} ${formatThresholdHint(compareThreshold)}x ${detail}"
                >
                    <span class="streak-line__percent-label">${label}</span>
                    <span class="streak-line__percent-value${isDanger ? " streak-line__percent-value--danger" : ""}">${formatWindowPercent(percent)}</span>
                </span>
            `;
        })
        .join("");

    return `<span class="streak-line__percents">${items}</span>`;
}

function renderDualStreakLine(row, values) {
    return `
        <article class="streak-line">
            <div class="streak-line__meta">
                <span class="streak-line__threshold">${row.threshold}x</span>
                <span class="streak-line__hint">
                    below &lt; ${formatThresholdHint(row.compareThreshold)} / above &ge; ${formatThresholdHint(row.compareThreshold)}
                </span>
                ${buildPercentWindowMarkup(values, row.compareThreshold, row.threshold)}
            </div>
            <div class="streak-line__segments">
                ${[...row.runs]
                    .reverse()
                    .map(
                        (run) => `
                            <span
                                class="streak-pill streak-pill--${run.kind}"
                                title="${run.kind === "under" ? "below" : "above"} ${formatThresholdHint(row.compareThreshold)}x for ${run.count} rounds"
                            >
                                ${run.count}
                            </span>
                        `
                    )
                    .join("")}
            </div>
        </article>
    `;
}

function getExceedStreakTier(threshold, count) {
    const lowMax = threshold === 1 ? 50 : threshold;
    const highMin = threshold === 1 ? 100 : threshold * 2;
    if (count >= highMin) {
        return "high";
    }
    if (count >= lowMax) {
        return "mid";
    }
    return "low";
}

function renderExceedStreakLine(row, values) {
    const pillKind = row.mode === "above" ? "over" : "under";
    const hint =
        row.mode === "above"
            ? `${row.delimiterCount} < ${formatThresholdHint(row.compareThreshold)}x`
            : `${row.delimiterCount} > ${formatThresholdHint(row.compareThreshold)}x`;

    return `
        <article class="streak-line">
            <div class="streak-line__meta">
                <span class="streak-line__threshold">${row.threshold}x</span>
                <span class="streak-line__hint">${hint}</span>
                ${buildPercentWindowMarkup(values, row.compareThreshold, row.threshold)}
            </div>
            <div class="streak-line__segments">
                ${row.streaks
                    .map((streak) => {
                        const tier = getExceedStreakTier(row.threshold, streak.count);
                        const tierClass = tier === "mid" ? "" : ` streak-pill--tier-${tier}`;
                        return `
                            <span
                                class="streak-pill streak-pill--${pillKind}${tierClass}${streak.ongoing ? " streak-pill--counting" : ""}"
                                title="${streak.ongoing ? "currently counting: " : ""}${streak.count} rounds until ${row.mode === "above" ? "a bust" : `crash exceeded ${formatThresholdHint(row.compareThreshold)}x`}"
                            >
                                ${streak.count}
                            </span>
                        `;
                    })
                    .join("")}
            </div>
        </article>
    `;
}

function buildDepthSequence(values, threshold) {
    const compareThreshold = getCompareThreshold(threshold);
    const runs = [];
    let activeRun = null;

    values.forEach((value) => {
        const kind = value < compareThreshold ? "under" : "over";
        if (!activeRun || activeRun.kind !== kind) {
            activeRun = {
                kind,
                count: 1,
            };
            runs.push(activeRun);
            return;
        }

        activeRun.count += 1;
    });

    return {
        threshold,
        compareThreshold,
        runs,
    };
}

function buildExceedStreaks(values, threshold, mode) {
    const compareThreshold = getCompareThreshold(threshold);
    const streaks = [];
    let counter = 0;
    let delimiterCount = 0;

    values.forEach((value) => {
        counter += 1;
        const isOver = value >= compareThreshold;
        const isBoundary = mode === "above" ? !isOver : isOver;
        if (isBoundary) {
            delimiterCount += 1;
            streaks.push({ count: counter, ongoing: false });
            counter = 0;
        }
    });

    if (counter > 0) {
        streaks.push({ count: counter, ongoing: true });
    }

    return {
        threshold,
        compareThreshold,
        mode,
        delimiterCount,
        streaks: [...streaks].reverse(),
    };
}

function renderCharts(values) {
    const overValueSeries = buildFilteredValueSeries(values, (value) => value >= 2);
    const underValueSeries = buildFilteredValueSeries(values, (value) => value < 2);
    const underCountSeries = buildRollingCount(values, (value) => value < 2, ROLLING_WINDOW, 120);
    const overCountSeries = buildRollingCount(values, (value) => value >= 2, ROLLING_WINDOW, 120);

    renderLineChart(state.elements.overValueChart, overValueSeries, {
        id: "over-value-2",
        lineColor: "#75d9a3",
        fillColor: "rgba(117, 217, 163, 0.16)",
        label: "x >= 2 values",
        marksMode: "value",
        formatValue: formatChartExactValue,
        emptyMessage: "No x >= 2 values in this history.",
        scrollable: true,
        visiblePoints: 25,
        showPointLabels: true,
        labelEvery: 1,
        dynamicFrameScale: true,
    });

    renderLineChart(state.elements.underValueChart, underValueSeries, {
        id: "under-value-2",
        lineColor: "#f2b44d",
        fillColor: "rgba(242, 180, 77, 0.16)",
        label: "x < 2 values",
        marksMode: "value",
        formatValue: formatChartExactValue,
        emptyMessage: "No x < 2 values in this history.",
        scrollable: true,
        visiblePoints: 25,
        showPointLabels: true,
        labelEvery: 1,
        dynamicFrameScale: true,
    });

    renderLineChart(state.elements.underCountChart, underCountSeries, {
        id: "under-count-2",
        lineColor: "#f2b44d",
        fillColor: "rgba(242, 180, 77, 0.16)",
        label: "< 2x count",
        marksMode: "count",
        formatValue: formatChartCountValue,
    });

    renderLineChart(state.elements.overCountChart, overCountSeries, {
        id: "over-count-2",
        lineColor: "#75d9a3",
        fillColor: "rgba(117, 217, 163, 0.16)",
        label: ">= 2x count",
        marksMode: "count",
        formatValue: formatChartCountValue,
    });
}

function buildFilteredValueSeries(values, predicate) {
    return values.filter((value) => predicate(value));
}

function buildRollingCount(values, predicate, windowSize, maxPoints) {
    if (!values.length) {
        return [];
    }

    const flags = values.map((value) => (predicate(value) ? 1 : 0));
    const safeWindow = Math.max(3, Math.min(windowSize, values.length));
    const series = [];
    let rollingTotal = 0;

    for (let index = 0; index < flags.length; index += 1) {
        rollingTotal += flags[index];
        if (index >= safeWindow) {
            rollingTotal -= flags[index - safeWindow];
        }
        if (index >= safeWindow - 1) {
            series.push(rollingTotal);
        }
    }

    return downsampleSeries(series, maxPoints);
}

function downsampleSeries(values, maxPoints) {
    if (values.length <= maxPoints) {
        return values;
    }

    const step = values.length / maxPoints;
    const sampled = [];
    for (let index = 0; index < maxPoints; index += 1) {
        sampled.push(values[Math.min(values.length - 1, Math.floor(index * step))]);
    }
    return sampled;
}

function renderLineChart(host, series, options) {
    host.classList.toggle("chart-host--scrollable", Boolean(options.scrollable));
    host.onscroll = null;

    if (!series.length) {
        host.innerHTML = `<div class="empty-state">${options.emptyMessage || "Not enough rounds yet."}</div>`;
        host.scrollLeft = 0;
        return;
    }

    if (options.scrollable && options.dynamicFrameScale) {
        renderFrameScaledLineChart(host, series, options);
        return;
    }

    renderStaticLineChart(host, series, options);
}

function renderStaticLineChart(host, series, options) {
    const geometry = getChartGeometry(Math.max(320, Math.round(host.clientWidth || 760)));
    const width = getScrollableChartWidth(series.length, geometry, options.visiblePoints, options.scrollable);
    const formatValue = options.formatValue || formatChartCountValue;
    const scale = buildChartScale(series, options.marksMode || "count", false);

    host.innerHTML = buildLineChartSvgMarkup(series, {
        ...options,
        width,
        geometry: {
            ...geometry,
            width,
            innerWidth: width - geometry.left - geometry.right,
        },
        scale,
        formatValue,
        svgClassName: options.scrollable ? "chart-svg chart-svg--scrollable" : "chart-svg",
    });

    if (options.scrollable) {
        window.requestAnimationFrame(() => {
            host.scrollLeft = Math.max(0, host.scrollWidth - host.clientWidth);
        });
    }
}

function renderFrameScaledLineChart(host, series, options) {
    const geometry = getChartGeometry(Math.max(320, Math.round(host.clientWidth || 760)));
    const visiblePoints = Math.max(2, Math.floor(options.visiblePoints || series.length));
    const pointSpacing = getChartPointSpacing(geometry, visiblePoints);
    const totalWidth = getFrameScrollWidth(series.length, geometry, pointSpacing);
    const maxStartIndex = Math.max(0, series.length - visiblePoints);
    const formatValue = options.formatValue || formatChartCountValue;
    let animationFrameId = 0;

    host.innerHTML = `
        <div class="chart-scroll-spacer" style="width:${Math.max(geometry.width, totalWidth)}px;height:${geometry.height}px;"></div>
        <div class="chart-frame-layer"></div>
    `;

    const layer = host.querySelector(".chart-frame-layer");

    const renderFrame = () => {
        const startIndex = getFrameStartIndex(host.scrollLeft, pointSpacing, maxStartIndex);
        const frameSeries = series.slice(startIndex, startIndex + visiblePoints);
        const scale = buildChartScale(frameSeries, options.marksMode || "count", true);

        layer.innerHTML = buildLineChartSvgMarkup(frameSeries, {
            ...options,
            width: geometry.width,
            geometry,
            scale,
            formatValue,
            svgClassName: "chart-svg chart-svg--frame",
        });
    };

    host.onscroll = () => {
        if (animationFrameId) {
            return;
        }
        animationFrameId = window.requestAnimationFrame(() => {
            animationFrameId = 0;
            renderFrame();
        });
    };

    window.requestAnimationFrame(() => {
        host.scrollLeft = Math.max(0, host.scrollWidth - host.clientWidth);
        renderFrame();
    });
}

function buildLineChartSvgMarkup(series, chart) {
    const {
        id,
        lineColor,
        fillColor,
        label,
        width,
        geometry,
        scale,
        formatValue,
        svgClassName,
    } = chart;
    const points = buildChartPoints(series, geometry, scale);
    const linePath = buildChartLinePath(points);
    const areaPath = buildChartAreaPath(points, geometry);
    const pointMarkup = buildChartPointMarkup(points, series, formatValue, chart, geometry.top);
    const gradientId = `chart-fill-${id}`;

    return `
        <svg class="${svgClassName}" viewBox="0 0 ${width} ${geometry.height}" width="${width}" height="${geometry.height}" preserveAspectRatio="none">
            <defs>
                <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="${fillColor}" />
                    <stop offset="100%" stop-color="rgba(255,255,255,0)" />
                </linearGradient>
            </defs>
            ${scale.marks.map((mark) => {
                const y = getChartY(mark, geometry, scale);
                return `
                    <line x1="${geometry.left}" y1="${y}" x2="${geometry.left + geometry.innerWidth}" y2="${y}" stroke="rgba(255,255,255,0.08)" stroke-dasharray="4 6" />
                    <text x="${width - 2}" y="${y + 4}" text-anchor="end">${formatValue(mark)}</text>
                `;
            }).join("")}
            <path d="${areaPath}" fill="url(#${gradientId})"></path>
            <path d="${linePath}" fill="none" stroke="${lineColor}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"></path>
            ${pointMarkup}
            <text x="${geometry.left}" y="${geometry.height - 6}" text-anchor="start">${label}</text>
            <text x="${width - 4}" y="${geometry.height - 6}" text-anchor="end">${formatValue(series[series.length - 1])}</text>
        </svg>
    `;
}

function getChartGeometry(width) {
    const height = 118;
    const left = 16;
    const right = 14;
    const top = 10;
    const bottom = 22;
    return {
        width,
        height,
        left,
        right,
        top,
        bottom,
        innerWidth: width - left - right,
        innerHeight: height - top - bottom,
    };
}

function buildChartScale(series, mode, frameScaled) {
    if (!series.length) {
        return { min: 0, max: 1, marks: [1] };
    }

    if (mode === "value" && frameScaled) {
        const minValue = Math.min(...series);
        const maxValue = Math.max(...series);
        const range = maxValue - minValue;
        const padding = range > 0 ? range * 0.14 : Math.max(0.25, maxValue * 0.08 || 0.25);
        const min = Math.max(0, roundChartValue(minValue - padding));
        const max = roundChartValue(maxValue + padding) || 1;
        return {
            min,
            max: max > min ? max : min + 1,
            marks: buildFrameValueMarks(min, max > min ? max : min + 1),
        };
    }

    const max = Math.max(...series, 1);
    return {
        min: 0,
        max,
        marks: buildChartMarks(max, mode),
    };
}

function buildFrameValueMarks(minValue, maxValue) {
    if (maxValue <= minValue) {
        return [roundChartValue(maxValue)];
    }

    const marks = [];
    const step = (maxValue - minValue) / 3;
    for (let index = 0; index <= 3; index += 1) {
        const mark = roundChartValue(minValue + step * index);
        if (!marks.includes(mark)) {
            marks.push(mark);
        }
    }
    return marks;
}

function buildChartPoints(series, geometry, scale) {
    return series.map((value, index) => ({
        x: geometry.left + (index / Math.max(series.length - 1, 1)) * geometry.innerWidth,
        y: getChartY(value, geometry, scale),
    }));
}

function getChartY(value, geometry, scale) {
    const range = Math.max(0.0001, scale.max - scale.min);
    const normalized = Math.min(1, Math.max(0, (value - scale.min) / range));
    return geometry.top + geometry.innerHeight - normalized * geometry.innerHeight;
}

function buildChartLinePath(points) {
    return points
        .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)},${point.y.toFixed(2)}`)
        .join(" ");
}

function buildChartAreaPath(points, geometry) {
    return `${buildChartLinePath(points)} L${points[points.length - 1].x.toFixed(2)},${(
        geometry.top + geometry.innerHeight
    ).toFixed(2)} L${points[0].x.toFixed(2)},${(geometry.top + geometry.innerHeight).toFixed(2)} Z`;
}

function getChartPointSpacing(geometry, visiblePoints) {
    return geometry.innerWidth / Math.max(visiblePoints - 1, 1);
}

function getFrameScrollWidth(seriesLength, geometry, pointSpacing) {
    return geometry.left + geometry.right + pointSpacing * Math.max(seriesLength - 1, 0);
}

function getFrameStartIndex(scrollLeft, pointSpacing, maxStartIndex) {
    if (pointSpacing <= 0) {
        return 0;
    }

    return Math.max(0, Math.min(maxStartIndex, Math.round(scrollLeft / pointSpacing)));
}

function getScrollableChartWidth(seriesLength, geometry, visiblePoints, scrollable) {
    if (!scrollable || seriesLength <= 1) {
        return geometry.width;
    }

    const safeVisiblePoints = Math.max(2, Math.floor(visiblePoints || seriesLength));
    if (seriesLength <= safeVisiblePoints) {
        return geometry.width;
    }

    return Math.max(
        geometry.width,
        Math.round(((seriesLength - 1) / (safeVisiblePoints - 1)) * geometry.width)
    );
}

function buildChartPointMarkup(points, series, formatValue, options, top) {
    const showPointLabels = Boolean(options.showPointLabels);
    const labelEvery = Math.max(1, Number.parseInt(options.labelEvery, 10) || 1);

    if (!showPointLabels) {
        const lastPoint = points[points.length - 1];
        return `
            <g class="chart-point">
                <title>${formatValue(series[series.length - 1])}</title>
                <circle class="chart-point__dot" cx="${lastPoint.x}" cy="${lastPoint.y}" r="4" fill="${options.lineColor}"></circle>
            </g>
        `;
    }

    return points
        .map((point, index) => {
            const label = formatValue(series[index]);
            const showLabel =
                showPointLabels && (index % labelEvery === 0 || index === points.length - 1);
            const prefersAbove = index % 2 === 0;
            const labelY =
                prefersAbove && point.y - 7 > top + 8
                    ? point.y - 7
                    : point.y + 11;

            return `
                <g class="chart-point">
                    <title>${label}</title>
                    <circle class="chart-point__dot" cx="${point.x}" cy="${point.y}" r="2.6" fill="${options.lineColor}"></circle>
                    ${
                        showLabel
                            ? `<text class="chart-point__label" x="${point.x}" y="${labelY}" text-anchor="middle">${label}</text>`
                            : ""
                    }
                </g>
            `;
        })
        .join("");
}

function buildChartMarks(maxValue, mode) {
    if (mode === "value") {
        const marks = [];
        const step = maxValue / 3;
        for (let index = 1; index <= 3; index += 1) {
            const mark = roundChartValue(step * index);
            if (!marks.includes(mark)) {
                marks.push(mark);
            }
        }
        return marks;
    }

    const step = Math.max(1, Math.ceil(maxValue / 3));
    const marks = [];
    for (let index = 1; index <= 3; index += 1) {
        const mark = Math.min(maxValue, step * index);
        if (!marks.includes(mark)) {
            marks.push(mark);
        }
    }
    return marks;
}

function renderTrendBoard(values) {
    const compareThreshold = getCompareThreshold(state.selectedThreshold);
    const columns = buildTrendColumns(values, compareThreshold);
    state.elements.trendSummary.innerHTML = buildTrendSummaryMarkup(values);
    const maxDepth = columns.reduce(
        (deepest, column) => Math.max(deepest, column.cells.length),
        0
    );
    state.elements.trendDepth.textContent = `Max depth ${maxDepth || "--"}`;
    state.elements.trendCaption.textContent = `Threshold ${state.selectedThreshold}x`;
    state.elements.trendCaption.title =
        compareThreshold === state.selectedThreshold
            ? "Recent right, old left."
            : `Compare threshold ${compareThreshold.toFixed(2)}x. Recent right, old left.`;

    if (!columns.length) {
        state.elements.trendBoard.innerHTML = `<div class="empty-state">No trend data.</div>`;
        return;
    }

    state.elements.trendBoard.innerHTML = columns
        .map((column) => {
            const dots = column.cells
                .map((cell) => {
                    const classes = `trend-dot trend-dot--${cell.kind}`;
                    return `
                        <div class="${classes}" title="${cell.value.toFixed(2)}x">
                            <span class="trend-dot__text">${formatTrendValue(cell.value)}</span>
                        </div>
                    `;
                })
                .join("");

            return `
                <div class="trend-column" title="${column.title}">
                    <span class="trend-col-depth">${column.cells.length}</span>
                    ${dots}
                </div>
            `;
        })
        .join("");

    const host = state.elements.trendBoard;
    host.scrollLeft = Math.max(0, host.scrollWidth - host.clientWidth);
}

function buildTrendSummaryMarkup(values = []) {
    const hasHistory = values.length > 0;
    const totalCount = values.length;
    const summary = [
        {
            label: "1x",
            count: values.filter((value) => value < 1.01).length,
            title: "1x bucket uses x < 1.01.",
        },
        {
            label: "10x",
            count: values.filter((value) => value >= 10).length,
            title: "10x bucket uses x >= 10.",
        },
        {
            label: "100x",
            count: values.filter((value) => value >= 100).length,
            title: "100x bucket uses x >= 100.",
        },
        {
            label: "1000x",
            count: values.filter((value) => value >= 1000).length,
            title: "1000x bucket uses x >= 1000.",
        },
        {
            label: "2x over",
            count: values.filter((value) => value >= 2).length,
            title: "2x over uses x >= 2 across the full history.",
            showPercent: true,
        },
        {
            label: "2x under",
            count: values.filter((value) => value < 2).length,
            title: "2x under uses x < 2 across the full history.",
            showPercent: true,
        },
    ];

    return summary
        .map(
            (item) => `
                <span class="trend-summary__item" title="${item.title}">
                    ${item.label} =
                    <strong>${hasHistory ? formatTrendSummaryValue(item.count, totalCount, item.showPercent) : "--"}</strong>
                </span>
            `
        )
        .join("");
}

function formatTrendSummaryValue(count, totalCount, showPercent) {
    if (!showPercent || totalCount <= 0) {
        return String(count);
    }

    const percent = ((count / totalCount) * 100).toFixed(2).replace(/\.00$/, "");
    return `${count}(${percent}%)`;
}

function buildTrendColumns(values, threshold) {
    const streaks = [];
    let activeStreak = null;

    values.forEach((value) => {
        const isOver = value >= threshold;
        if (!activeStreak || activeStreak.isOver !== isOver) {
            activeStreak = {
                isOver,
                values: [value],
            };
            streaks.push(activeStreak);
        } else {
            activeStreak.values.push(value);
        }
    });

    return streaks.map((streak) => ({
        title: `${streak.values.length} consecutive ${streak.isOver ? ">" : "<="}${threshold}x`,
        cells: streak.values.map((value) => ({
            value,
            kind: classifyTrendValue(value, threshold),
        })),
    }));
}

function classifyTrendValue(value, threshold) {
    if (value <= 1) {
        return "critical";
    }
    if (value >= 10) {
        return "hot";
    }
    if (value >= threshold) {
        return "over";
    }
    return "under";
}

function getCompareThreshold(threshold) {
    return threshold === 1 ? 1.01 : threshold;
}

function formatTrendValue(value) {
    if (value >= 1000) {
        return `${Math.round(value / 1000)}k`;
    }
    if (value >= 100) {
        return `${Math.round(value)}`;
    }
    if (value >= 10) {
        return value.toFixed(1).replace(/\.0$/, "");
    }
    return value.toFixed(2).replace(/0$/, "").replace(/\.$/, "");
}

function formatThresholdHint(value) {
    if (value >= 10) {
        return value.toFixed(0);
    }
    return value.toFixed(2).replace(/0$/, "").replace(/\.$/, "");
}

function renderRecentGrid(values) {
    const recentValues = [...values.slice(-(RECENT_GRID_COLUMNS * RECENT_GRID_ROWS))].reverse();
    while (recentValues.length < RECENT_GRID_COLUMNS * RECENT_GRID_ROWS) {
        recentValues.push(null);
    }

    state.elements.recentCaption.textContent = `${RECENT_GRID_COLUMNS} x ${RECENT_GRID_ROWS} newest-first grid`;
    state.elements.recentGrid.innerHTML = recentValues
        .map((value, index) => {
            if (value == null) {
                return `<div class="recent-cell"></div>`;
            }

            const kind = classifyRecentValue(value);
            const ordinal = index + 1;
            return `
                <div
                    class="recent-cell recent-cell--${kind}"
                    title="#${ordinal} newest value: ${value.toFixed(2)}x"
                >
                    ${formatCompactValue(value)}
                </div>
            `;
        })
        .join("");
}

function classifyRecentValue(value) {
    if (value <= 1) {
        return "critical";
    }
    if (value >= 10) {
        return "hot";
    }
    if (value >= 5) {
        return "high";
    }
    if (value > 2) {
        return "over";
    }
    return "under";
}

function formatCompactValue(value) {
    if (value >= 100) {
        return `${Math.round(value)}`;
    }
    if (value >= 10) {
        return value.toFixed(1).replace(/\.0$/, "");
    }
    return value.toFixed(2).replace(/0$/, "").replace(/\.$/, "");
}

function formatChartExactValue(value) {
    return roundChartValue(value).toFixed(2).replace(/0$/, "").replace(/\.$/, "");
}

function formatChartCountValue(value) {
    return `${Math.round(value)}`;
}

function roundChartValue(value) {
    return Math.round(value * 100) / 100;
}

function formatMultiplier(value) {
    return `${window.BCCrashCore.roundToTwo(value).toFixed(2)}x`;
}

function formatHash(hash) {
    return `${hash.slice(0, 10)}...${hash.slice(-8)}`;
}

function formatRelativeTime(timestamp) {
    const elapsedMs = Date.now() - timestamp;
    const elapsedSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
    if (elapsedSeconds < 60) {
        return `${elapsedSeconds}s ago`;
    }
    const elapsedMinutes = Math.floor(elapsedSeconds / 60);
    if (elapsedMinutes < 60) {
        return `${elapsedMinutes}m ago`;
    }
    const elapsedHours = Math.floor(elapsedMinutes / 60);
    if (elapsedHours < 24) {
        return `${elapsedHours}h ago`;
    }
    const elapsedDays = Math.floor(elapsedHours / 24);
    return `${elapsedDays}d ago`;
}
