// Live Codex model catalog resolver (`https://chatgpt.com/backend-api/codex/models`).
// Uses the dynamically synced Codex CLI version (`getCodexCliVersion()`) so new
// models gated behind newer client_version values automatically surface in both
// `/v1/models` and `/dashboard/providers/codex`.

import { getCodexCliVersion, getCodexUserAgent } from "../config/codexIdentity.js";
import { getProviderModels } from "../config/providerModels.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { refreshProviderCredentials } from "./oauthCredentialManager.js";

export const CODEX_LIVE_MODELS_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;

const liveModelsCache = new Map();

function extractReasoningLevels(model) {
  if (!Array.isArray(model?.supported_reasoning_levels)) return null;
  const levels = model.supported_reasoning_levels
    .map((item) => (typeof item === "string" ? item : item?.effort))
    .filter((lvl) => typeof lvl === "string" && lvl.trim() !== "")
    .map((lvl) => lvl.trim());
  return levels.length > 0 ? Array.from(new Set(levels)) : null;
}

export function normalizeLiveCodexModels(data, staticModels = getProviderModels("cx")) {
  const rawList = Array.isArray(data)
    ? data
    : (data?.models || data?.data || data?.results || []);

  if (!Array.isArray(rawList) || rawList.length === 0) return [];

  const staticById = new Map((staticModels || []).map((m) => [m.id, m]));
  const liveById = new Map();
  const discoveredNew = [];

  for (const raw of rawList) {
    const id = String(raw?.slug || raw?.id || raw?.model || raw?.name || "").trim();
    if (!id) continue;
    const visibility = raw?.visibility;
    const isKnownStatic = staticById.has(id);
    if (visibility === "hide" && !isKnownStatic) continue;

    const contextWindow = Number.isFinite(raw?.context_window) && raw.context_window > 0
      ? raw.context_window
      : undefined;
    const thinkingLevels = extractReasoningLevels(raw);
    const displayName = raw?.display_name || raw?.displayName || staticById.get(id)?.name || id;

    const entry = {
      id,
      name: displayName,
      ...(contextWindow ? {
        capabilities: {
          vision: true,
          reasoning: true,
          search: true,
          tools: true,
          thinkingFormat: "openai",
          contextWindow,
          maxOutput: 128000,
        },
      } : {}),
      ...(thinkingLevels ? { thinking_levels: thinkingLevels } : {}),
    };

    liveById.set(id, entry);
    if (!isKnownStatic) discoveredNew.push(entry);
  }

  // Merge: prepend newly discovered live models (e.g. gpt-6.4-*) while keeping
  // all static models (including [1m], -review, image, stt) with live metadata
  // overlaid where present.
  const merged = [...discoveredNew];
  for (const sm of staticModels || []) {
    const live = liveById.get(sm.id);
    if (live) {
      merged.push({
        ...sm,
        ...live,
        name: sm.name || live.name,
      });
    } else {
      merged.push({ ...sm });
    }
  }

  return merged;
}

async function fetchCodexCatalogOnce(accessToken, proxyOptions) {
  const ver = getCodexCliVersion();
  const url = `https://chatgpt.com/backend-api/codex/models?client_version=${encodeURIComponent(ver)}`;
  return proxyAwareFetch(url, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "Authorization": `Bearer ${accessToken}`,
      "originator": "codex_cli_rs",
      "User-Agent": getCodexUserAgent(),
      "version": ver,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  }, proxyOptions);
}

export async function resolveCodexModels(connection, {
  forceRefresh = false,
  proxyOptions = null,
  onCredentialsRefreshed = null,
} = {}) {
  if (!connection?.accessToken) return null;

  const cacheKey = connection.id || connection.accessToken.slice(0, 16);
  const cached = liveModelsCache.get(cacheKey);
  if (!forceRefresh && cached && (Date.now() - cached.ts) < CODEX_LIVE_MODELS_TTL_MS) {
    return cached.value;
  }

  try {
    let token = connection.accessToken;
    let res = await fetchCodexCatalogOnce(token, proxyOptions);
    if (!res.ok && (res.status === 401 || res.status === 403) && connection.refreshToken) {
      const refreshed = await refreshProviderCredentials("codex", {
        refreshToken: connection.refreshToken,
        providerSpecificData: connection.providerSpecificData || {},
      });
      if (refreshed?.accessToken) {
        token = refreshed.accessToken;
        if (typeof onCredentialsRefreshed === "function") {
          await onCredentialsRefreshed(refreshed).catch(() => {});
        }
        res = await fetchCodexCatalogOnce(token, proxyOptions);
      }
    }
    if (!res.ok) return null;

    const data = await res.json();
    const models = normalizeLiveCodexModels(data);
    if (!models.length) return null;

    const value = { models };
    liveModelsCache.set(cacheKey, { ts: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}

export function clearCodexLiveModelsCache() {
  liveModelsCache.clear();
}
