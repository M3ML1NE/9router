import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

const dbState = { get: vi.fn(), all: vi.fn() };
vi.mock("../../src/lib/db/driver.js", () => ({
  getAdapter: vi.fn(async () => dbState),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { USAGE_SUPPORTED_PROVIDERS, USAGE_APIKEY_PROVIDERS } from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

// creditUsagePercent is the weekly shared-pool usage in percent USED.
const BILLING = {
  config: {
    creditUsagePercent: 34.6,
    currentPeriod: {
      type: "USAGE_PERIOD_TYPE_WEEKLY",
      start: "2026-07-08T00:00:00+00:00",
      end: "2026-07-15T00:00:00+00:00",
    },
  },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** proxyAwareFetch mock: billing JSON for the billing URL, empty user for the rest. */
function mockBilling(body = BILLING, status = 200) {
  proxyAwareFetch.mockImplementation(async (url) =>
    String(url).includes("/billing") ? jsonResponse(body, status) : jsonResponse({}),
  );
}

function setLocalUsage({ tokens = 0, requests = 0, models = [] } = {}) {
  dbState.get.mockReturnValue({ tokens, requests });
  dbState.all.mockReturnValue(models);
}

beforeEach(() => {
  vi.clearAllMocks();
  setLocalUsage();
});

describe("xai registry usage flags", () => {
  it("is listed as usage-supported for oauth and apikey connections", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("xai");
    expect(USAGE_APIKEY_PROVIDERS).toContain("xai");
  });
});

describe("getUsageForProvider(xai)", () => {
  it("reports the live weekly pool plus self-tracked totals and models", async () => {
    mockBilling();
    setLocalUsage({
      tokens: 1200,
      requests: 7,
      models: [
        { model: "grok-4.7", tokens: 900, requests: 5 },
        { model: "grok-code-fast-1", tokens: 300, requests: 2 },
      ],
    });

    const usage = await getUsageForProvider({
      id: "conn-1",
      provider: "xai",
      authType: "oauth",
      accessToken: "token",
    });

    expect(proxyAwareFetch.mock.calls.some(([url]) => String(url).includes("cli-chat-proxy.grok.com/v1/billing"))).toBe(true);
    expect(usage.quotas["Weekly SuperGrok"]).toMatchObject({
      used: 34.6,
      total: 100,
      remainingPercentage: 65.4,
      resetAt: "2026-07-15T00:00:00.000Z",
    });
    expect(usage.quotas["Tokens (month, 9router)"]).toMatchObject({ used: 1200, unlimited: true });
    expect(usage.quotas["Requests (month, 9router)"]).toMatchObject({ used: 7, unlimited: true });
    expect(usage.quotas["grok-4.7"]).toMatchObject({ used: 900, unlimited: true });
    expect(usage.quotas["grok-code-fast-1"]).toMatchObject({ used: 300, unlimited: true });
    expect(usage.note).toMatch(/xAI's own credit usage/);
    expect(usage.models).toHaveLength(2);
    // A message here would hide the table and trigger an OAuth force-refresh retry.
    expect(usage.message).toBeUndefined();
  });

  it("falls back to self-tracked totals when the billing endpoint rejects the token", async () => {
    mockBilling({ error: "forbidden" }, 403);
    setLocalUsage({ tokens: 42, requests: 1, models: [{ model: "grok-4", tokens: 42, requests: 1 }] });

    const usage = await getUsageForProvider({
      id: "conn-1",
      provider: "xai",
      authType: "oauth",
      accessToken: "token",
    });

    expect(usage.quotas["Weekly SuperGrok"]).toBeUndefined();
    expect(usage.quotas["Tokens (month, 9router)"]).toMatchObject({ used: 42, unlimited: true });
    expect(usage.quotas["grok-4"]).toMatchObject({ used: 42 });
    expect(usage.note).toMatch(/no quota API/);
    expect(usage.message).toBeUndefined();
  });

  it("never calls the billing endpoint for API-key connections", async () => {
    const usage = await getUsageForProvider({
      id: "conn-2",
      provider: "xai",
      authType: "apikey",
      apiKey: "xai-key",
    });

    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(usage.quotas["Weekly SuperGrok"]).toBeUndefined();
    expect(usage.plan).toBe("xAI");
  });

  it("degrades to zero totals when the usage database is unavailable", async () => {
    mockBilling();
    dbState.get.mockImplementation(() => {
      throw new Error("no such table: usageHistory");
    });
    dbState.all.mockImplementation(() => {
      throw new Error("no such table: usageHistory");
    });

    const usage = await getUsageForProvider({
      id: "conn-1",
      provider: "xai",
      authType: "oauth",
      accessToken: "token",
    });

    expect(usage.quotas["Tokens (month, 9router)"]).toMatchObject({ used: 0, unlimited: true });
    expect(usage.quotas["Weekly SuperGrok"]).toMatchObject({ used: 34.6 });
  });
});

describe("parseQuotaData(xai)", () => {
  it("keeps live percentage rows and unlimited self-tracked rows", () => {
    const rows = parseQuotaData("xai", {
      quotas: {
        "Weekly SuperGrok": { used: 35, total: 100, remainingPercentage: 65, resetAt: "2026-07-15T00:00:00.000Z" },
        "Tokens (month, 9router)": { used: 1200, total: 0, remainingPercentage: 100, unlimited: true },
        "grok-4.7": { used: 900, total: 0, remainingPercentage: 100, unlimited: true, description: "5 requests this month" },
      },
    });

    const weekly = rows.find((r) => r.name === "Weekly SuperGrok");
    expect(weekly).toMatchObject({ used: 35, total: 100, remainingPercentage: 65 });
    expect(weekly.remaining).toBeUndefined();
    expect(rows.find((r) => r.name === "grok-4.7")).toMatchObject({
      unlimited: true,
      used: 900,
      description: "5 requests this month",
    });
  });
});
