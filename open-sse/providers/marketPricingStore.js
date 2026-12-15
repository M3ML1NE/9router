// Browser-safe in-memory store for market-synced model pricing
// (populated on the server by src/lib/pricing/marketSync.js from OpenRouter,
// models.dev, and LiteLLM). Stored on globalThis so Next.js instrumentation
// and API route webpack bundles share the exact same live pricing map.

const GLOBAL_KEY = "__9rMarketPricingData";

function emptyData() {
  return {
    updatedAt: null,
    sources: {},
    byProviderModel: {}, // lowercase "provider/model" -> rate
    byFull: {},          // lowercase "vendor/model" -> rate
    byBase: {},          // lowercase "base-model" -> rate
  };
}

function getStore() {
  if (!globalThis[GLOBAL_KEY]) {
    globalThis[GLOBAL_KEY] = emptyData();
  }
  return globalThis[GLOBAL_KEY];
}

export function setMarketPricingData(next) {
  if (!next || typeof next !== "object") return;
  globalThis[GLOBAL_KEY] = {
    updatedAt: next.updatedAt || null,
    sources: next.sources || {},
    byProviderModel: next.byProviderModel || {},
    byFull: next.byFull || {},
    byBase: next.byBase || {},
  };
}

export function getMarketPricingMeta() {
  const marketData = getStore();
  return {
    updatedAt: marketData.updatedAt,
    sources: marketData.sources,
    totalProviderModels: Object.keys(marketData.byProviderModel).length,
    totalFullModels: Object.keys(marketData.byFull).length,
    totalBaseModels: Object.keys(marketData.byBase).length,
  };
}

function normalizeCandidateKeys(model) {
  const raw = String(model || "").trim().toLowerCase();
  if (!raw) return [];

  const keys = new Set();
  const addVariants = (id) => {
    if (!id) return;
    keys.add(id);
    // Strip extended-context / effort / review suffixes
    const strippedBracket = id.replace(/\[[^\]]+\]$/g, "");
    if (strippedBracket && strippedBracket !== id) keys.add(strippedBracket);
    const strippedParen = strippedBracket.replace(/\([^()]+\)$/g, "").trim();
    if (strippedParen && strippedParen !== strippedBracket) keys.add(strippedParen);
    const strippedTag = strippedParen.replace(/:(?:free|extended|thinking|exacto|nitro|floor|online)$/g, "");
    if (strippedTag && strippedTag !== strippedParen) keys.add(strippedTag);
    const strippedReview = strippedTag.replace(/-(?:review|thinking|reasoning)$/g, "");
    if (strippedReview && strippedReview !== strippedTag) keys.add(strippedReview);
  };

  addVariants(raw);
  if (raw.includes("/")) {
    const base = raw.slice(raw.lastIndexOf("/") + 1);
    addVariants(base);
  }
  return Array.from(keys);
}

/**
 * Look up a synced market rate for (provider, model).
 * Returns `{ input, output, cached, reasoning, cache_creation, source }` or null.
 */
export function getMarketPricing(provider, model) {
  if (!model) return null;
  const marketData = getStore();
  const prov = provider ? String(provider).trim().toLowerCase() : "";
  const candidates = normalizeCandidateKeys(model);

  if (prov) {
    for (const key of candidates) {
      const hit = marketData.byProviderModel[`${prov}/${key}`];
      if (hit) return hit;
    }
  }

  for (const key of candidates) {
    if (key.includes("/") && marketData.byFull[key]) return marketData.byFull[key];
  }

  for (const key of candidates) {
    const base = key.includes("/") ? key.slice(key.lastIndexOf("/") + 1) : key;
    if (marketData.byBase[base]) return marketData.byBase[base];
  }

  return null;
}

export function clearMarketPricingForTest() {
  globalThis[GLOBAL_KEY] = emptyData();
}
