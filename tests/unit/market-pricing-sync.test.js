import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getPricingForModel, ZERO_PRICING } from "../../open-sse/providers/pricing.js";
import { clearMarketPricingForTest } from "../../open-sse/providers/marketPricingStore.js";
import {
  MARKET_URLS,
  parseOpenRouterModels,
  parseModelsDevCatalog,
  parseLiteLLMPricing,
  syncMarketPricing,
  loadCachedMarketPricing,
} from "@/lib/pricing/marketSync.js";

afterEach(() => {
  clearMarketPricingForTest();
});

describe("Market pricing parsers", () => {
  it("parses OpenRouter $/token rates into $/1M and skips specialty suffixes", () => {
    const { buckets, count } = parseOpenRouterModels({
      data: [
        {
          id: "moonshotai/kimi-k3.1-pro",
          pricing: { prompt: "0.00000021", completion: "0.0000081", input_cache_read: "0.00000005" },
        },
        {
          id: "moonshotai/kimi-k3.1-pro:batch",
          pricing: { prompt: "0.00000037", completion: "0.00000558" },
        },
        {
          id: "meta/muse-ember-1.1:free",
          pricing: { prompt: "0", completion: "0" },
        },
      ],
    });
    expect(count).toBe(1);
    expect(buckets.byFull["moonshotai/kimi-k3.1-pro"]).toMatchObject({
      input: 0.21,
      output: 8.1,
      cached: 0.05,
      source: "openrouter",
    });
    expect(buckets.byBase["kimi-k3.1-pro"]).toMatchObject({ input: 0.21, output: 8.1 });
  });

  it("parses models.dev $/1M rates and maps provider aliases", () => {
    const { buckets, count } = parseModelsDevCatalog({
      moonshotai: {
        models: {
          "kimi-k3.1-pro": { cost: { input: 0.6, output: 15, cache_read: 0.1 } },
        },
      },
      nvidia: {
        models: {
          "nvidia/nemotron-3-ultra-550b-a55b": { cost: { input: 0.4, output: 1.2 } },
        },
      },
    });
    expect(count).toBe(2);
    expect(buckets.byProviderModel["kimi/kimi-k3.1-pro"]).toMatchObject({ input: 0.6, output: 15 });
    expect(buckets.byBase["nemotron-3-ultra-550b-a55b"]).toMatchObject({ input: 0.4, output: 1.2 });
  });

  it("parses LiteLLM $/token chat rates into $/1M", () => {
    const { buckets, count } = parseLiteLLMPricing({
      sample_spec: { input_cost_per_token: 0.001 },
      "poolside/laguna-xs-2.1": {
        mode: "chat",
        litellm_provider: "poolside",
        input_cost_per_token: 0.0000003,
        output_cost_per_token: 0.0000012,
      },
    });
    expect(count).toBe(1);
    expect(buckets.byFull["poolside/laguna-xs-2.1"]).toMatchObject({ input: 0.3, output: 1.2, source: "litellm" });
  });
});

describe("syncMarketPricing + getPricingForModel integration", () => {
  it("merges OpenRouter > models.dev > LiteLLM, persists cache, and resolves case-insensitive & vendor-prefixed models", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "market-pricing-"));
    const cacheFile = path.join(tmpDir, "market-pricing.json");
    try {
      const mockFetch = async (url) => {
        if (url === MARKET_URLS.openrouter) {
          return {
            ok: true,
            json: async () => ({
              data: [
                { id: "stepfun/step-5-preview", pricing: { prompt: "0.0000010", completion: "0.0000027" } },
                { id: "minimax/minimax-m3.1-flash", pricing: { prompt: "0.00000007", completion: "0.0000003" } },
              ],
            }),
          };
        }
        if (url === MARKET_URLS.modelsDev) {
          return {
            ok: true,
            json: async () => ({
              nvidia: {
                models: {
                  "nvidia/nemotron-3-ultra-550b-a55b": { cost: { input: 0.4, output: 1.2 } },
                },
              },
            }),
          };
        }
        if (url === MARKET_URLS.litellm) {
          return {
            ok: true,
            json: async () => ({
              "poolside/laguna-xs-2.1": {
                mode: "chat",
                litellm_provider: "poolside",
                input_cost_per_token: 0.0000003,
                output_cost_per_token: 0.0000012,
              },
            }),
          };
        }
        return { ok: false, status: 404 };
      };

      const res = await syncMarketPricing({ force: true, fetchFn: mockFetch, file: cacheFile });
      expect(res.sources.openrouter.ok).toBe(true);
      expect(res.sources.modelsDev.ok).toBe(true);
      expect(res.sources.litellm.ok).toBe(true);
      expect(fs.existsSync(cacheFile)).toBe(true);

      // Reload from disk into clean store
      clearMarketPricingForTest();
      loadCachedMarketPricing(cacheFile);

      expect(getPricingForModel("nvidia", "stepfun-ai/step-5-preview")).toMatchObject({ input: 1, output: 2.7 });
      expect(getPricingForModel("nvidia", "minimaxai/minimax-m3.1-flash")).toMatchObject({ input: 0.07, output: 0.3 });
      expect(getPricingForModel("nvidia", "nvidia/nemotron-3-ultra-550b-a55b")).toMatchObject({ input: 0.4, output: 1.2 });
      expect(getPricingForModel("nvidia", "poolside/laguna-xs-2.1")).toMatchObject({ input: 0.1, output: 0.2, cached: 0.05 });
      expect(getPricingForModel("openrouter", "meta/muse-ember-1.1:free")).toMatchObject({ input: 0.1, output: 0.5, cached: 0.004 });
      // :free suffix falls back to paid equivalent market rate
      expect(getPricingForModel("openrouter", "minimax/minimax-m3.1-flash:free")).toMatchObject({ input: 0.07, output: 0.3 });

      // Free namespaces stay $0
      expect(getPricingForModel("cline-free", "cline-free/deepseek-v4.1-flash")).toEqual(ZERO_PRICING);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
