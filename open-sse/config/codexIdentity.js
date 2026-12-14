// Shared, browser-safe runtime holder for the active Codex CLI identity version.
// Server startup (src/lib/codexIdentitySync.js) loads any cached newer version
// from disk and periodically polls npm (@openai/codex/latest), updating this
// module in place without requiring a redeploy when OpenAI bumps the minimum
// client_version gate for new models.

export const BUNDLED_CODEX_CLI_VERSION = "0.177.1";

let activeCodexCliVersion = BUNDLED_CODEX_CLI_VERSION;
const listeners = new Set();

export function isStableSemver(version) {
  return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version.trim());
}

export function compareSemver(a, b) {
  const pa = String(a || "0.0.0").trim().split(".").map(Number);
  const pb = String(b || "0.0.0").trim().split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function getCodexCliVersion() {
  return activeCodexCliVersion;
}

export function getCodexUserAgent() {
  return `codex_cli_rs/${activeCodexCliVersion}`;
}

export function onCodexCliVersionChange(listener) {
  if (typeof listener === "function") listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Update the active Codex CLI version if `version` is a valid stable semver
 * and is >= both the bundled floor and the current active version.
 * Returns true if the version changed.
 */
export function setCodexCliVersion(version, { allowDowngrade = false } = {}) {
  if (!isStableSemver(version)) return false;
  const clean = version.trim();
  if (!allowDowngrade) {
    if (compareSemver(clean, BUNDLED_CODEX_CLI_VERSION) < 0) return false;
    if (compareSemver(clean, activeCodexCliVersion) <= 0) return false;
  }
  if (clean === activeCodexCliVersion) return false;
  activeCodexCliVersion = clean;
  for (const listener of listeners) {
    try {
      listener(clean);
    } catch { /* ignore listener errors */ }
  }
  return true;
}

export function resetCodexCliVersionForTest() {
  setCodexCliVersion(BUNDLED_CODEX_CLI_VERSION, { allowDowngrade: true });
}
