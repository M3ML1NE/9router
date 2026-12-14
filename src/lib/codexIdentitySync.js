// Server-only auto-sync for the Codex CLI identity version.
// Polls npm (`@openai/codex/latest`) on startup and every 6 hours, persisting
// the highest stable semver to DATA_DIR/codex-cli-version.json so new OpenAI
// Codex models gated behind newer client_version values work automatically.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "@/lib/dataDir.js";
import {
  BUNDLED_CODEX_CLI_VERSION,
  getCodexCliVersion,
  setCodexCliVersion,
  isStableSemver,
  compareSemver,
} from "open-sse/config/codexIdentity.js";

export const CODEX_NPM_LATEST_URL = "https://registry.npmjs.org/@openai/codex/latest";
export const CODEX_VERSION_FILE = path.join(DATA_DIR, "codex-cli-version.json");
export const CODEX_IDENTITY_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const STARTUP_DELAY_MS = 5000;

let lastSyncAt = 0;
let inflight = null;
let timer = null;
let loadedFromDisk = false;

export function loadCachedCodexCliVersion(file = CODEX_VERSION_FILE) {
  loadedFromDisk = true;
  try {
    if (!fs.existsSync(file)) return getCodexCliVersion();
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed?.version && isStableSemver(parsed.version)) {
      setCodexCliVersion(parsed.version);
    }
  } catch { /* ignore corrupt or missing cache */ }
  return getCodexCliVersion();
}

function writeAtomic(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch { /* best effort */ }
}

export async function syncCodexCliVersion({ force = false, fetchFn = fetch, file = CODEX_VERSION_FILE } = {}) {
  if (!loadedFromDisk) loadCachedCodexCliVersion(file);
  if (!force && lastSyncAt > 0 && Date.now() - lastSyncAt < CODEX_IDENTITY_SYNC_INTERVAL_MS) {
    return { version: getCodexCliVersion(), updated: false, cached: true };
  }
  if (inflight && !force) return inflight;

  const run = (async () => {
    try {
      const res = await fetchFn(CODEX_NPM_LATEST_URL, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        return { version: getCodexCliVersion(), updated: false, error: `HTTP ${res.status}` };
      }
      const data = await res.json();
      const candidate = typeof data?.version === "string" ? data.version.trim() : "";
      lastSyncAt = Date.now();
      if (!isStableSemver(candidate)) {
        return { version: getCodexCliVersion(), updated: false };
      }
      const updated = setCodexCliVersion(candidate);
      if (updated || compareSemver(candidate, BUNDLED_CODEX_CLI_VERSION) >= 0) {
        writeAtomic(file, {
          version: getCodexCliVersion(),
          updatedAt: new Date().toISOString(),
          source: "npm:@openai/codex",
        });
      }
      if (updated) {
        console.log(`[CODEX] Auto-updated CLI identity to ${getCodexCliVersion()} from npm @openai/codex`);
      }
      return { version: getCodexCliVersion(), updated };
    } catch (err) {
      return { version: getCodexCliVersion(), updated: false, error: err?.message || String(err) };
    } finally {
      inflight = null;
    }
  })();

  inflight = run;
  return run;
}

export function startCodexIdentitySync() {
  loadCachedCodexCliVersion();
  if (timer) return;
  const initial = setTimeout(() => {
    syncCodexCliVersion().catch(() => {});
  }, STARTUP_DELAY_MS);
  if (typeof initial.unref === "function") initial.unref();

  timer = setInterval(() => {
    syncCodexCliVersion().catch(() => {});
  }, CODEX_IDENTITY_SYNC_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
}
