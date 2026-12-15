// Server-only multi-market pricing sync.
// Fetches real $/1M-token pricing from:
//   1. OpenRouter (https://openrouter.ai/api/v1/models)
//   2. models.dev (https://models.dev/api.json)
//   3. LiteLLM   (https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json)
// Persists merged rates to DATA_DIR/market-pricing.json and populates the
// in-memory marketPricingStore used by open-sse/providers/pricing.js.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "@/lib/dataDir.js";
import {
  setMarketPricingData,
  getMarketPricingMeta,
} from "open-sse/providers/marketPricingStore.js";

export const MARKET_PRICING_FILE = path.join(DATA_DIR, "market-pricing.json");
export const MARKET_PRICING_SYNC_INTERVAL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const STARTUP_DELAY_MS = 10000;

export const MARKET_URLS = {
  openrouter: "https://openrouter.ai/api/v1/models",
  modelsDev: "https://models.dev/api.json",
  litellm: "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
};

// Map models.dev provider IDs to 9router provider IDs where names differ
const MODELS_DEV_TO_LOCAL_PROVIDER = {
  "github-copilot": "github",
  "zai": "glm",
  "zhipuai": "glm-cn",
  "anthropic": "claude",
  "google": "gemini",
  "moonshotai": "kimi",
  "moonshotai-cn": "kimi-cn",
  "alibaba": "qwen",
  "alibaba-cn": "qwen-cn",
  "tencent": "hunyuan",
  "volcengine": "doubao",
  "cloudflare-workers-ai": "cloudflare-ai",
};

// Routing/specialty suffixes in OpenRouter that shouldn't overwrite canonical base pricing
const OPENROUTER_SKIP_SUFFIX_RE = /:(?:free|batch|tee|nitro|floor|exacto|beta|extended)$/i;

let lastSyncAt = 0;
let inflight = null;
let timer = null;
let loadedFromDisk = false;

function roundRate(num) {
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 1000000) / 1000000;
}

function buildRate({ input, output, cached, reasoning, cache_creation, source }) {
  const inp = roundRate(input);
  const out = roundRate(output);
  if (inp === null || out === null) return null;
  if (inp === 0 && out === 0) return null; // Skip $0/$0 unpriced or free-only rows
  if (inp > 500 || out > 1000) return null; // Sanity cap against bogus per-M values

  const rate = {
    input: inp,
    output: out,
    cached: roundRate(cached) ?? roundRate(inp * 0.5) ?? inp,
    reasoning: roundRate(reasoning) ?? out,
    cache_creation: roundRate(cache_creation) ?? inp,
    source,
  };
  return rate;
}

function registerRate(buckets, { provider, fullId, baseId, rate, overwrite = false }) {
  if (!rate) return;
  if (provider && baseId) {
    const k = `${provider.toLowerCase()}/${baseId.toLowerCase()}`;
    if (overwrite || !buckets.byProviderModel[k]) buckets.byProviderModel[k] = rate;
  }
  if (fullId) {
    const k = fullId.toLowerCase();
    if (overwrite || !buckets.byFull[k]) buckets.byFull[k] = rate;
  }
  if (baseId) {
    const k = baseId.toLowerCase();
    if (overwrite || !buckets.byBase[k]) buckets.byBase[k] = rate;
  }
}

export function parseOpenRouterModels(payload) {
  const buckets = { byProviderModel: {}, byFull: {}, byBase: {} };
  const list = Array.isArray(payload?.data) ? payload.data : [];
  let count = 0;

  for (const m of list) {
    const id = typeof m?.id === "string" ? m.id.trim() : "";
    if (!id || OPENROUTER_SKIP_SUFFIX_RE.test(id)) continue;
    const p = m?.pricing;
    if (!p || typeof p !== "object") continue;

    const rate = buildRate({
      input: Number(p.prompt) * 1_000_000,
      output: Number(p.completion) * 1_000_000,
      cached: p.input_cache_read !== undefined ? Number(p.input_cache_read) * 1_000_000 : undefined,
      cache_creation: p.input_cache_write !== undefined ? Number(p.input_cache_write) * 1_000_000 : undefined,
      reasoning: p.internal_reasoning !== undefined && Number(p.internal_reasoning) > 0
        ? Number(p.internal_reasoning) * 1_000_000
        : undefined,
      source: "openrouter",
    });
    if (!rate) continue;
    count += 1;

    const cleanId = id.replace(/^~/, "");
    const baseId = cleanId.includes("/") ? cleanId.slice(cleanId.lastIndexOf("/") + 1) : cleanId;
    registerRate(buckets, { provider: "openrouter", fullId: cleanId, baseId, rate, overwrite: true });
  }

  return { buckets, count };
}

const FIRST_PARTY_PROVIDERS = new Set([
  "openai", "anthropic", "google", "deepseek", "xai", "mistral", "meta",
  "moonshotai", "minimax", "stepfun", "stepfun-ai", "poolside", "nvidia",
  "alibaba", "zhipuai", "zai", "cohere", "perplexity", "qwen",
]);

export function parseModelsDevCatalog(payload) {
  const buckets = { byProviderModel: {}, byFull: {}, byBase: {} };
  if (!payload || typeof payload !== "object") return { buckets, count: 0 };
  let count = 0;

  for (const [rawProvider, provData] of Object.entries(payload)) {
    const models = provData?.models;
    if (!models || typeof models !== "object") continue;
    const localProvider = MODELS_DEV_TO_LOCAL_PROVIDER[rawProvider] || rawProvider;
    const provLower = rawProvider.toLowerCase();

    for (const [modelId, m] of Object.entries(models)) {
      const c = m?.cost;
      if (!c || typeof c !== "object") continue;
      if (/:free$/i.test(modelId)) continue;

      const rate = buildRate({
        input: Number(c.input),
        output: Number(c.output),
        cached: c.cache_read !== undefined ? Number(c.cache_read) : undefined,
        cache_creation: c.cache_write !== undefined ? Number(c.cache_write) : undefined,
        reasoning: c.reasoning !== undefined ? Number(c.reasoning) : undefined,
        source: `models.dev:${rawProvider}`,
      });
      if (!rate) continue;
      count += 1;

      const fullId = modelId.includes("/") ? modelId : `${rawProvider}/${modelId}`;
      const baseId = modelId.includes("/") ? modelId.slice(modelId.lastIndexOf("/") + 1) : modelId;
      const vendorPrefix = modelId.includes("/") ? modelId.slice(0, modelId.indexOf("/")).toLowerCase() : "";
      // Official first-party provider rates override third-party resellers (e.g. vivgrid, ovhcloud).
      const isOfficial = FIRST_PARTY_PROVIDERS.has(provLower) || (vendorPrefix && vendorPrefix === provLower);
      registerRate(buckets, { provider: localProvider, fullId, baseId, rate, overwrite: isOfficial });
      if (rawProvider !== localProvider) {
        registerRate(buckets, { provider: rawProvider, fullId: null, baseId, rate, overwrite: isOfficial });
      }
    }
  }

  return { buckets, count };
}

export function parseLiteLLMPricing(payload) {
  const buckets = { byProviderModel: {}, byFull: {}, byBase: {} };
  if (!payload || typeof payload !== "object") return { buckets, count: 0 };
  let count = 0;

  for (const [rawKey, entry] of Object.entries(payload)) {
    if (!entry || typeof entry !== "object" || rawKey === "sample_spec") continue;
    if (entry.mode && entry.mode !== "chat" && entry.mode !== "completion" && entry.mode !== "responses") continue;
    if (/:free$/i.test(rawKey)) continue;

    const rate = buildRate({
      input: Number(entry.input_cost_per_token) * 1_000_000,
      output: Number(entry.output_cost_per_token) * 1_000_000,
      cached: entry.cache_read_input_token_cost !== undefined
        ? Number(entry.cache_read_input_token_cost) * 1_000_000
        : undefined,
      cache_creation: entry.cache_creation_input_token_cost !== undefined
        ? Number(entry.cache_creation_input_token_cost) * 1_000_000
        : undefined,
      source: "litellm",
    });
    if (!rate) continue;
    count += 1;

    const provider = typeof entry.litellm_provider === "string" ? entry.litellm_provider : null;
    const baseId = rawKey.includes("/") ? rawKey.slice(rawKey.lastIndexOf("/") + 1) : rawKey;
    const fullId = rawKey.includes("/") ? rawKey : (provider ? `${provider}/${rawKey}` : null);
    registerRate(buckets, { provider, fullId, baseId, rate, overwrite: false });
  }

  return { buckets, count };
}

function mergeBuckets(orderedSources) {
  const merged = { byProviderModel: {}, byFull: {}, byBase: {} };
  // Apply lowest-priority first, highest-priority last (or highest first with no overwrite).
  // Here orderedSources is highest-priority first: openrouter -> models.dev -> litellm.
  for (const src of orderedSources) {
    if (!src?.buckets) continue;
    for (const [k, v] of Object.entries(src.buckets.byProviderModel)) {
      if (!merged.byProviderModel[k]) merged.byProviderModel[k] = v;
    }
    for (const [k, v] of Object.entries(src.buckets.byFull)) {
      if (!merged.byFull[k]) merged.byFull[k] = v;
    }
    for (const [k, v] of Object.entries(src.buckets.byBase)) {
      if (!merged.byBase[k]) merged.byBase[k] = v;
    }
  }
  return merged;
}

function writeAtomic(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
    fs.renameSync(tmp, file);
  } catch { /* best effort */ }
}

export function loadCachedMarketPricing(file = MARKET_PRICING_FILE) {
  loadedFromDisk = true;
  try {
    if (!fs.existsSync(file)) return getMarketPricingMeta();
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.byBase) {
      setMarketPricingData(parsed);
    }
  } catch { /* ignore corrupt cache */ }
  return getMarketPricingMeta();
}

async function fetchJsonSafe(url, fetchFn) {
  const res = await fetchFn(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

export async function syncMarketPricing({
  force = false,
  fetchFn = fetch,
  file = MARKET_PRICING_FILE,
} = {}) {
  if (!loadedFromDisk) loadCachedMarketPricing(file);
  if (!force && lastSyncAt > 0 && Date.now() - lastSyncAt < MARKET_PRICING_SYNC_INTERVAL_MS) {
    return { ...getMarketPricingMeta(), cached: true };
  }
  if (inflight && !force) return inflight;

  const run = (async () => {
    const sources = {};
    const [orRes, mdRes, llRes] = await Promise.allSettled([
      fetchJsonSafe(MARKET_URLS.openrouter, fetchFn).then(parseOpenRouterModels),
      fetchJsonSafe(MARKET_URLS.modelsDev, fetchFn).then(parseModelsDevCatalog),
      fetchJsonSafe(MARKET_URLS.litellm, fetchFn).then(parseLiteLLMPricing),
    ]);

    const ordered = [];
    if (orRes.status === "fulfilled") {
      ordered.push(orRes.value);
      sources.openrouter = { ok: true, count: orRes.value.count };
    } else {
      sources.openrouter = { ok: false, error: orRes.reason?.message || "fetch failed" };
    }

    if (mdRes.status === "fulfilled") {
      ordered.push(mdRes.value);
      sources.modelsDev = { ok: true, count: mdRes.value.count };
    } else {
      sources.modelsDev = { ok: false, error: mdRes.reason?.message || "fetch failed" };
    }

    if (llRes.status === "fulfilled") {
      ordered.push(llRes.value);
      sources.litellm = { ok: true, count: llRes.value.count };
    } else {
      sources.litellm = { ok: false, error: llRes.reason?.message || "fetch failed" };
    }

    if (ordered.length > 0) {
      const merged = mergeBuckets(ordered);
      const payload = {
        updatedAt: new Date().toISOString(),
        sources,
        ...merged,
      };
      setMarketPricingData(payload);
      writeAtomic(file, payload);
      lastSyncAt = Date.now();
      console.log(
        `[PRICING] Synced market prices: base=${Object.keys(merged.byBase).length}, full=${Object.keys(merged.byFull).length} (openrouter=${sources.openrouter?.count || 0}, models.dev=${sources.modelsDev?.count || 0}, litellm=${sources.litellm?.count || 0})`
      );
    }

    return { ...getMarketPricingMeta(), sources, cached: false };
  })().finally(() => {
    inflight = null;
  });

  inflight = run;
  return run;
}

export function startMarketPricingSync() {
  loadCachedMarketPricing();
  if (timer) return;
  const initial = setTimeout(async () => {
    try {
      await syncMarketPricing();
      const { recalculateUsageCosts } = await import("@/lib/db/repos/usageRepo.js");
      const recalc = await recalculateUsageCosts({ onlyZero: true });
      if (recalc.updatedHistoryRows > 0) {
        console.log(
          `[PRICING] Auto-recalculated ${recalc.updatedHistoryRows} $0.00 usage rows across ${recalc.updatedDays} day(s)`
        );
      }
    } catch { /* fail open */ }
  }, STARTUP_DELAY_MS);
  if (typeof initial.unref === "function") initial.unref();

  timer = setInterval(() => {
    syncMarketPricing().catch(() => {});
  }, MARKET_PRICING_SYNC_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
}
