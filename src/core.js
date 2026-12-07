(function initBCCrashCore(root) {
  const DEFAULT_SALT =
    "0000000000000000000301e2801a9a9598bfb114e574a91a887f2132f33047e6";
  const DEFAULT_THRESHOLDS = [1, 2, 3, 5, 10, 100, 1000];
  const DEFAULT_WINDOWS = [10, 25, 50, 100, 500, 1000];
  const nodeCrypto =
    typeof require === "function"
      ? (() => {
          try {
            return require("node:crypto");
          } catch {
            return null;
          }
        })()
      : null;
  const subtle =
    root.crypto && root.crypto.subtle
      ? root.crypto.subtle
      : nodeCrypto && nodeCrypto.webcrypto
      ? nodeCrypto.webcrypto.subtle
      : null;
  const encoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

  function normalizeHash(value) {
    if (typeof value !== "string") {
      return null;
    }

    const match = value.trim().toLowerCase().match(/[a-f0-9]{64}/);
    return match ? match[0] : null;
  }

  function roundToTwo(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function parseCrashValue(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 0 && value < 100000) {
        return roundToTwo(value);
      }
      return null;
    }

    if (typeof value !== "string") {
      return null;
    }

    const normalized = value.replace(/,/g, " ").trim();
    const multiplierMatch = normalized.match(/(\d+(?:\.\d+)?)\s*x\b/i);
    const numericMatch = normalized.match(/\b(\d+(?:\.\d+)?)\b/);
    const parsed = Number.parseFloat(
      (multiplierMatch || numericMatch || [])[1] || Number.NaN
    );

    if (!Number.isFinite(parsed) || parsed <= 0 || parsed >= 100000) {
      return null;
    }

    return roundToTwo(parsed);
  }

  function uniqueSortedNumbers(values) {
    const numericValues = values
      .map((value) => Number.parseFloat(value))
      .filter((value) => Number.isFinite(value) && value > 0)
      .map((value) => roundToTwo(value));

    return [...new Set(numericValues)].sort((left, right) => left - right);
  }

  function hexToBytes(hex) {
    const normalized = normalizeHash(hex);
    if (!normalized) {
      throw new Error("Expected a 64-character hex string.");
    }

    const bytes = new Uint8Array(normalized.length / 2);
    for (let index = 0; index < normalized.length; index += 2) {
      bytes[index / 2] = Number.parseInt(normalized.slice(index, index + 2), 16);
    }
    return bytes;
  }

  function bytesToHex(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function utf8Bytes(text) {
    if (encoder) {
      return encoder.encode(String(text));
    }

    if (typeof Buffer !== "undefined") {
      return Uint8Array.from(Buffer.from(String(text), "utf8"));
    }

    throw new Error("No UTF-8 encoder available.");
  }

  async function sha256Hex(text) {
    if (subtle) {
      const digest = await subtle.digest("SHA-256", utf8Bytes(text));
      return bytesToHex(digest);
    }

    if (nodeCrypto) {
      return nodeCrypto.createHash("sha256").update(String(text), "utf8").digest("hex");
    }

    throw new Error("No SHA-256 implementation available.");
  }

  async function createHmacSigner(salt) {
    if (!salt) {
      return async (seedHex) => normalizeHash(seedHex);
    }

    if (subtle) {
      const key = await subtle.importKey(
        "raw",
        utf8Bytes(salt),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );

      return async (seedHex) => {
        const signature = await subtle.sign("HMAC", key, hexToBytes(seedHex));
        return bytesToHex(signature);
      };
    }

    if (nodeCrypto) {
      return async (seedHex) =>
        nodeCrypto
          .createHmac("sha256", Buffer.from(String(salt), "utf8"))
          .update(Buffer.from(normalizeHash(seedHex), "hex"))
          .digest("hex");
    }

    throw new Error("No HMAC implementation available.");
  }

  async function calculateCrashValue(seedHex, salt, houseEdge = 1, signer) {
    const normalizedSeed = normalizeHash(seedHex);
    if (!normalizedSeed) {
      throw new Error("Invalid seed hash.");
    }

    let currentSeed = normalizedSeed;
    const activeSigner = signer || (await createHmacSigner(salt));

    if (salt) {
      currentSeed = await activeSigner(currentSeed);
    }

    const nBits = 52;
    const truncatedSeed = currentSeed.slice(0, nBits / 4);
    const r = Number.parseInt(truncatedSeed, 16);

    let x = r / Math.pow(2, nBits);
    x = Number.parseFloat(x.toPrecision(9));
    x = (100 - houseEdge) / (1 - x);

    return Math.max(1, Math.floor(x) / 100);
  }

  async function yieldControl() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  async function generateHistory(lastHash, salt, count = 4000, options = {}) {
    const normalizedHash = normalizeHash(lastHash);
    if (!normalizedHash) {
      throw new Error("A valid 64-character hash is required.");
    }

    const safeCount = Math.max(
      1,
      Math.min(1000000, Number.parseInt(count, 10) || 4000)
    );
    const chunkSize = Math.max(25, Number.parseInt(options.chunkSize, 10) || 200);
    const signer = await createHmacSigner(salt);
    const history = new Array(safeCount);

    let currentHash = normalizedHash;
    for (let index = safeCount - 1; index >= 0; index -= 1) {
      const crashValue = await calculateCrashValue(
        currentHash,
        salt,
        options.houseEdge ?? 1,
        signer
      );

      history[index] = {
        hash: currentHash,
        crashValue,
        historyIndex: index,
        roundsAgo: safeCount - 1 - index,
      };

      if (index > 0) {
        currentHash = await sha256Hex(currentHash);
      }

      const processed = safeCount - index;
      if (typeof options.onProgress === "function") {
        if (processed === safeCount || processed % chunkSize === 0) {
          options.onProgress({
            processed,
            total: safeCount,
            percent: Math.round((processed / safeCount) * 100),
          });
        }
      }

      if (processed < safeCount && processed % chunkSize === 0) {
        await yieldControl();
      }
    }

    return history;
  }

  function computeMedian(values) {
    if (!values.length) {
      return 0;
    }

    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) {
      return roundToTwo((sorted[middle - 1] + sorted[middle]) / 2);
    }
    return roundToTwo(sorted[middle]);
  }

  function computeStreak(values, predicate) {
    let current = 0;
    let longest = 0;
    for (const value of values) {
      if (predicate(value)) {
        current += 1;
        longest = Math.max(longest, current);
      } else {
        current = 0;
      }
    }
    return longest;
  }

  function computeCurrentStreakFromEnd(values, predicate) {
    let current = 0;
    for (let index = values.length - 1; index >= 0; index -= 1) {
      if (predicate(values[index])) {
        current += 1;
      } else {
        break;
      }
    }
    return current;
  }

  function summarizeHistory(history) {
    const values = history.map((record) => record.crashValue);
    const count = values.length;
    const total = values.reduce((sum, value) => sum + value, 0);
    const over2Count = values.filter((value) => value >= 2).length;
    const over10Count = values.filter((value) => value >= 10).length;
    const over100Count = values.filter((value) => value >= 100).length;

    return {
      count,
      average: count ? roundToTwo(total / count) : 0,
      median: computeMedian(values),
      minimum: count ? Math.min(...values) : 0,
      maximum: count ? Math.max(...values) : 0,
      latest: count ? values[count - 1] : 0,
      over2Rate: count ? roundToTwo((over2Count / count) * 100) : 0,
      over10Rate: count ? roundToTwo((over10Count / count) * 100) : 0,
      over100Rate: count ? roundToTwo((over100Count / count) * 100) : 0,
      currentOver2Streak: computeCurrentStreakFromEnd(values, (value) => value >= 2),
      currentUnder2Streak: computeCurrentStreakFromEnd(values, (value) => value < 2),
      longestOver2Streak: computeStreak(values, (value) => value >= 2),
      longestUnder2Streak: computeStreak(values, (value) => value < 2),
    };
  }

  function buildThresholdStats(history, thresholds, windows = DEFAULT_WINDOWS, recentLimit = 6) {
    const latestFirst = [...history].reverse();
    const safeWindows = uniqueSortedNumbers(windows).map((value) => Math.round(value));

    return thresholds.map((threshold) => {
      let hits = 0;
      let currentGap = 0;
      let longestGap = 0;
      let activeGap = 0;
      let foundLatestHit = false;
      let lastHitAgo = null;
      const recentHits = [];

      latestFirst.forEach((record, offset) => {
        const hit = record.crashValue >= threshold;

        if (hit) {
          hits += 1;
          if (!foundLatestHit) {
            foundLatestHit = true;
            lastHitAgo = offset;
          }
          if (recentHits.length < recentLimit) {
            recentHits.push({
              roundsAgo: offset,
              value: record.crashValue,
              hash: record.hash,
            });
          }
          longestGap = Math.max(longestGap, activeGap);
          activeGap = 0;
        } else {
          activeGap += 1;
          if (!foundLatestHit) {
            currentGap += 1;
          }
        }
      });

      longestGap = Math.max(longestGap, activeGap);

      const windowHits = safeWindows.map((windowSize) => {
        let hitCount = 0;
        const limit = Math.min(windowSize, latestFirst.length);
        for (let index = 0; index < limit; index += 1) {
          if (latestFirst[index].crashValue >= threshold) {
            hitCount += 1;
          }
        }
        return {
          window: windowSize,
          count: hitCount,
        };
      });

      return {
        threshold,
        hits,
        hitRate: history.length ? roundToTwo((hits / history.length) * 100) : 0,
        currentGap,
        longestGap,
        lastHitAgo,
        recentHits,
        windowHits,
      };
    });
  }

  function buildDistribution(history) {
    const buckets = [
      { label: "<2x", test: (value) => value < 2 },
      { label: "2x-3x", test: (value) => value >= 2 && value < 3 },
      { label: "3x-5x", test: (value) => value >= 3 && value < 5 },
      { label: "5x-10x", test: (value) => value >= 5 && value < 10 },
      { label: "10x-50x", test: (value) => value >= 10 && value < 50 },
      { label: "50x+", test: (value) => value >= 50 },
    ];

    return buckets.map((bucket) => {
      const count = history.reduce(
        (sum, record) => sum + (bucket.test(record.crashValue) ? 1 : 0),
        0
      );
      return {
        label: bucket.label,
        count,
        percent: history.length ? roundToTwo((count / history.length) * 100) : 0,
      };
    });
  }

  function downsample(values, maxPoints = 120) {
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

  function buildRollingRate(history, threshold, windowSize, comparator, maxPoints = 120) {
    if (!history.length) {
      return [];
    }

    const flags = history.map((record) =>
      comparator === "lt" ? record.crashValue < threshold : record.crashValue >= threshold
    );
    const safeWindow = Math.max(3, Math.min(windowSize, flags.length));
    const series = [];
    let rollingTotal = 0;

    for (let index = 0; index < flags.length; index += 1) {
      rollingTotal += flags[index] ? 1 : 0;
      if (index >= safeWindow) {
        rollingTotal -= flags[index - safeWindow] ? 1 : 0;
      }
      if (index >= safeWindow - 1) {
        series.push(roundToTwo((rollingTotal / safeWindow) * 100));
      }
    }

    return downsample(series, maxPoints);
  }

  function buildRawSeries(history, maxPoints = 120) {
    return downsample(history.map((record) => record.crashValue), maxPoints);
  }

  function analyzeHistory(history, options = {}) {
    const thresholds = uniqueSortedNumbers([
      ...(options.thresholds || DEFAULT_THRESHOLDS),
      ...(options.customThreshold ? [options.customThreshold] : []),
    ]);

    return {
      summary: summarizeHistory(history),
      thresholdStats: buildThresholdStats(
        history,
        thresholds,
        options.windows || DEFAULT_WINDOWS,
        options.recentLimit || 6
      ),
      distribution: buildDistribution(history),
      charts: {
        raw: buildRawSeries(history, options.maxChartPoints || 120),
        over2: buildRollingRate(
          history,
          2,
          options.rollingWindow || 25,
          "gte",
          options.maxChartPoints || 120
        ),
        under2: buildRollingRate(
          history,
          2,
          options.rollingWindow || 25,
          "lt",
          options.maxChartPoints || 120
        ),
      },
    };
  }

  const api = {
    DEFAULT_SALT,
    DEFAULT_THRESHOLDS,
    DEFAULT_WINDOWS,
    normalizeHash,
    parseCrashValue,
    sha256Hex,
    calculateCrashValue,
    generateHistory,
    analyzeHistory,
    roundToTwo,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  root.BCCrashCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
