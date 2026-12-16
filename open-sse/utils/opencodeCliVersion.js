/**
 * Runtime-synced OpenCode v2 CLI version tracker.
 * Uses globalThis so instrumentation.js and API/executor bundles share one state.
 */
const GLOBAL_KEY = "__9routerOpencodeCliVersionState";
export const OPENCODE_CLI_VERSION_FALLBACK = "2.5.1";
const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
const RELEASES_URL = "https://api.github.com/repos/anomalyco/opencode/releases/latest";

function getState() {
  if (!globalThis[GLOBAL_KEY]) {
    globalThis[GLOBAL_KEY] = {
      version: OPENCODE_CLI_VERSION_FALLBACK,
      updatedAt: null,
      timer: null,
      inFlight: null,
    };
  }
  return globalThis[GLOBAL_KEY];
}

function parseSemverTag(tag) {
  const m = String(tag || "").trim().match(/^v?(\d+\.\d+\.\d+)$/);
  if (!m) return null;
  const major = parseInt(m[1].split(".")[0], 10);
  if (!Number.isFinite(major) || major < 2) return null;
  return m[1];
}

export function getOpencodeCliVersion() {
  return getState().version || OPENCODE_CLI_VERSION_FALLBACK;
}

export function getOpencodeUserAgent(client = "cli") {
  return `opencode/latest/${getOpencodeCliVersion()}/${client}`;
}

export async function refreshOpencodeCliVersion() {
  const state = getState();
  if (state.inFlight) return state.inFlight;
  state.inFlight = (async () => {
    try {
      const res = await fetch(RELEASES_URL, {
        headers: { "User-Agent": "9router-opencode-sync", Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return state.version;
      const data = await res.json();
      const parsed = parseSemverTag(data?.tag_name || data?.name);
      if (parsed) {
        state.version = parsed;
        state.updatedAt = new Date().toISOString();
      }
    } catch {
      // Keep fallback/cached version on network errors
    } finally {
      state.inFlight = null;
    }
    return state.version;
  })();
  return state.inFlight;
}

export function startOpencodeVersionSync() {
  const state = getState();
  if (state.timer) return;
  refreshOpencodeCliVersion().catch(() => {});
  state.timer = setInterval(() => {
    refreshOpencodeCliVersion().catch(() => {});
  }, REFRESH_INTERVAL_MS);
  if (state.timer.unref) state.timer.unref();
}
