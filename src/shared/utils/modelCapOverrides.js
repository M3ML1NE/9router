export const CONTEXT_WINDOW_MIN = 1024;
export const CONTEXT_WINDOW_MAX = 10_000_000;
export const MAX_OUTPUT_MIN = 256;
export const MAX_OUTPUT_MAX = 2_000_000;

function parseLimitField(raw, min, max) {
  if (raw === null) return { present: true, value: null };
  if (raw === undefined || raw === "") return { present: false };
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) return { present: false };
  const rounded = Math.round(num);
  if (rounded < min || rounded > max) return { present: false };
  return { present: true, value: rounded };
}

/**
 * Validate and normalize custom model capability overrides.
 * Accepts boolean keys from validBooleanKeys plus positive integer limits
 * (or null to explicitly clear a limit override).
 */
export function sanitizeCustomCaps(caps, validBooleanKeys = []) {
  if (!caps || typeof caps !== "object" || Array.isArray(caps)) return null;
  const clean = {};

  for (const key of validBooleanKeys) {
    if (typeof caps[key] === "boolean") clean[key] = caps[key];
  }

  const cw = parseLimitField(caps.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX);
  if (cw.present) clean.contextWindow = cw.value;

  const mo = parseLimitField(caps.maxOutput, MAX_OUTPUT_MIN, MAX_OUTPUT_MAX);
  if (mo.present) clean.maxOutput = mo.value;

  return Object.keys(clean).length ? clean : null;
}

/**
 * Merge partial capability overrides onto previously stored caps.
 * Keys set to null/undefined are removed so limits can be reset cleanly.
 */
export function mergeStoredCaps(prevCaps, patchCaps) {
  if (!patchCaps && !prevCaps) return undefined;
  const next = {
    ...(prevCaps && typeof prevCaps === "object" ? prevCaps : {}),
    ...(patchCaps && typeof patchCaps === "object" ? patchCaps : {}),
  };
  for (const [key, value] of Object.entries(next)) {
    if (value === null || value === undefined) delete next[key];
  }
  return Object.keys(next).length ? next : undefined;
}

/**
 * Apply custom capability overrides onto resolved base capabilities.
 * When limitsOnly is true, only positive finite contextWindow/maxOutput values
 * are overridden so colliding custom rows cannot clobber registry booleans.
 */
export function applyCustomCapsOverride(baseCaps, customCaps, { limitsOnly = false } = {}) {
  const next = baseCaps && typeof baseCaps === "object" ? { ...baseCaps } : {};
  if (customCaps && typeof customCaps === "object") {
    if (!limitsOnly) {
      for (const [key, value] of Object.entries(customCaps)) {
        if (typeof value === "boolean") next[key] = value;
      }
    }
    if (Number.isFinite(customCaps.contextWindow) && customCaps.contextWindow > 0) {
      next.contextWindow = customCaps.contextWindow;
    }
    if (Number.isFinite(customCaps.maxOutput) && customCaps.maxOutput > 0) {
      next.maxOutput = customCaps.maxOutput;
    }
  }
  return Object.keys(next).length ? next : null;
}

/**
 * Format a token count compactly for model pills (e.g. 1000000 -> "1M", 128000 -> "128K").
 */
export function formatTokenLimit(tokens) {
  if (!Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    const formatted = Number.isInteger(millions) ? String(millions) : millions.toFixed(2).replace(/\.?0+$/, "");
    return `${formatted}M`;
  }
  if (tokens >= 1000) {
    const k = Math.round(tokens / 1000);
    return `${k}K`;
  }
  return String(tokens);
}
