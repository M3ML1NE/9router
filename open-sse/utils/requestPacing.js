/**
 * Behavioral Request Pacing & Per-Account Soft RPM Limiter
 *
 * Inspired by ytkoka/impersonate-proxy and KarpelesLab/teamclaude:
 * - Breaks robotic 10ms agent burst patterns with configurable human-timing jitter.
 * - Spaces consecutive requests on the same subscription account to respect
 *   a configurable per-account soft RPM ceiling (capped to MAX_PACING_WAIT_MS).
 */

const MAX_PACING_WAIT_MS = 5000;
const lastRequestAtByAccount = new Map();
const MAX_TRACKED_ACCOUNTS = 500;

function abortableSleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(signal.reason || new DOMException("Aborted", "AbortError"));

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function computeJitterDelayMs(minMs = 0, maxMs = 0) {
  const min = Math.max(0, Number(minMs) || 0);
  const max = Math.max(min, Number(maxMs) || 0);
  if (max <= 0) return 0;
  if (min === max) return Math.min(max, MAX_PACING_WAIT_MS);
  const raw = Math.floor(min + Math.random() * (max - min + 1));
  return Math.min(raw, MAX_PACING_WAIT_MS);
}

export function computeRpmSpacingDelayMs(accountKey, maxRpm = 0, now = Date.now()) {
  const rpm = Number(maxRpm) || 0;
  if (!accountKey || rpm <= 0) return 0;

  const minIntervalMs = Math.floor(60_000 / rpm);
  const prevAt = lastRequestAtByAccount.get(accountKey) || 0;
  const targetAt = Math.max(now, prevAt + minIntervalMs);
  const waitMs = Math.min(targetAt - now, MAX_PACING_WAIT_MS);

  if (lastRequestAtByAccount.size >= MAX_TRACKED_ACCOUNTS && !lastRequestAtByAccount.has(accountKey)) {
    const oldest = lastRequestAtByAccount.keys().next().value;
    lastRequestAtByAccount.delete(oldest);
  }
  lastRequestAtByAccount.set(accountKey, now + waitMs);
  return waitMs;
}

/**
 * Apply human-timing jitter + per-account RPM spacing before firing upstream.
 */
export async function applyAccountPacing({ accountKey, fingerprintConfig, signal }) {
  if (!fingerprintConfig || !fingerprintConfig.enabled) return 0;

  const jitterMs = computeJitterDelayMs(fingerprintConfig.jitterMinMs, fingerprintConfig.jitterMaxMs);
  const rpmWaitMs = computeRpmSpacingDelayMs(accountKey, fingerprintConfig.maxRpmPerAccount);
  const totalWaitMs = Math.min(jitterMs + rpmWaitMs, MAX_PACING_WAIT_MS);

  if (totalWaitMs > 0) {
    await abortableSleep(totalWaitMs, signal);
  }
  return totalWaitMs;
}
