import { describe, expect, it, vi, beforeEach } from "vitest";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import {
  sanitizeCustomCaps,
  mergeStoredCaps,
  applyCustomCapsOverride,
  formatTokenLimit,
} from "@/shared/utils/modelCapOverrides.js";

const db = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getCombos: vi.fn(),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
}));

const modelsRepo = vi.hoisted(() => ({
  getModelAliases: vi.fn(async () => ({})),
  setModelAlias: vi.fn(),
  getCustomModels: vi.fn(async () => []),
  addCustomModel: vi.fn(async () => true),
  deleteCustomModel: vi.fn(async () => {}),
}));

vi.mock("@/lib/localDb", () => db);
vi.mock("@/models", () => modelsRepo);
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: vi.fn(async () => ({})),
}));

const { buildModelsList } = await import("../../src/app/api/v1/models/route.js");
const { GET: getDashboardModels } = await import("../../src/app/api/models/route.js");
const { POST: postCustomModel } = await import("../../src/app/api/models/custom/route.js");

describe("modelCapOverrides helpers", () => {
  it("sanitizes valid integer limits, reset nulls, and drops out-of-range values", () => {
    expect(
      sanitizeCustomCaps(
        { vision: true, contextWindow: 1000000, maxOutput: 64000, bogus: 123 },
        ["vision", "reasoning"]
      )
    ).toEqual({ vision: true, contextWindow: 1000000, maxOutput: 64000 });

    expect(
      sanitizeCustomCaps({ contextWindow: null, maxOutput: 10 }, ["vision"])
    ).toEqual({ contextWindow: null });

    expect(
      sanitizeCustomCaps({ contextWindow: 999999999, maxOutput: "abc" }, ["vision"])
    ).toBeNull();
  });

  it("merges stored caps and clears keys explicitly set to null", () => {
    expect(
      mergeStoredCaps({ vision: true, contextWindow: 128000 }, { contextWindow: 1000000, maxOutput: 64000 })
    ).toEqual({ vision: true, contextWindow: 1000000, maxOutput: 64000 });

    expect(
      mergeStoredCaps({ contextWindow: 1000000 }, { contextWindow: null })
    ).toBeUndefined();
  });

  it("applies limitsOnly without overwriting registry booleans", () => {
    const merged = applyCustomCapsOverride(
      { vision: true, reasoning: true, contextWindow: 128000, maxOutput: 8192 },
      { vision: false, contextWindow: 1000000 },
      { limitsOnly: true }
    );
    expect(merged).toEqual({
      vision: true,
      reasoning: true,
      contextWindow: 1000000,
      maxOutput: 8192,
    });
  });

  it("formats token limits compactly", () => {
    expect(formatTokenLimit(1000000)).toBe("1M");
    expect(formatTokenLimit(1048576)).toBe("1.05M");
    expect(formatTokenLimit(128000)).toBe("128K");
    expect(formatTokenLimit(64000)).toBe("64K");
  });
});

describe("nvidia stepfun-ai/step-5-preview capabilities", () => {
  it("defaults to 1M context window and 64K max output on nvidia", () => {
    const caps = getCapabilitiesForModel("nvidia", "stepfun-ai/step-5-preview");
    expect(caps.contextWindow).toBe(1000000);
    expect(caps.maxOutput).toBe(64000);
    expect(caps.vision).toBe(true);
    expect(caps.reasoning).toBe(true);
    expect(caps.thinkingFormat).toBe("openai");
  });
});

describe("/api/models/custom & /api/models & /v1/models limit overrides", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.getProviderConnections.mockResolvedValue([]);
    db.getCombos.mockResolvedValue([]);
    db.getCustomModels.mockResolvedValue([]);
    db.getModelAliases.mockResolvedValue({});
    modelsRepo.getCustomModels.mockResolvedValue([]);
    modelsRepo.getModelAliases.mockResolvedValue({});
  });

  it("POST /api/models/custom forwards contextWindow and maxOutput", async () => {
    const req = new Request("http://localhost/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerAlias: "nvidia",
        id: "stepfun-ai/step-5-preview",
        type: "llm",
        caps: { contextWindow: 1000000, maxOutput: 64000 },
      }),
    });
    const res = await postCustomModel(req);
    expect(res.status).toBe(200);
    expect(modelsRepo.addCustomModel).toHaveBeenCalledWith(
      expect.objectContaining({
        providerAlias: "nvidia",
        id: "stepfun-ai/step-5-preview",
        type: "llm",
        caps: { contextWindow: 1000000, maxOutput: 64000 },
      })
    );
  });

  it("/v1/models and /api/models apply user-overridden contextWindow and maxOutput on nvidia models & combos", async () => {
    const savedCustom = [
      {
        providerAlias: "nvidia",
        id: "stepfun-ai/step-5-preview",
        type: "llm",
        name: "Step 5 Preview",
        caps: { vision: false, search: false, reasoning: false, contextWindow: 1500000, maxOutput: 96000 },
      },
      {
        providerAlias: "nvidia",
        id: "nvidia/nemotron-3.5-lightning-30b-a3b",
        type: "llm",
        caps: { contextWindow: 512000, maxOutput: 16384 },
      },
    ];
    modelsRepo.getCustomModels.mockResolvedValueOnce(savedCustom);
    db.getCustomModels.mockResolvedValueOnce(savedCustom);
    db.getProviderConnections.mockResolvedValueOnce([
      { id: 1, provider: "nvidia", isActive: true },
    ]);
    db.getCombos.mockResolvedValueOnce([
      { name: "step-combo", models: ["nvidia/stepfun-ai/step-5-preview"] },
    ]);

    const v1Models = await buildModelsList(["llm"]);
    const stepEntry = v1Models.find((m) => m.id === "nvidia/stepfun-ai/step-5-preview");
    expect(stepEntry).toMatchObject({
      context_length: 1500000,
      max_completion_tokens: 96000,
      capabilities: expect.objectContaining({
        contextWindow: 1500000,
        maxOutput: 96000,
      }),
    });

    const nemotronEntry = v1Models.find((m) => m.id === "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b");
    expect(nemotronEntry).toMatchObject({
      context_length: 512000,
      max_completion_tokens: 16384,
      capabilities: expect.objectContaining({
        reasoning: true,
        contextWindow: 512000,
        maxOutput: 16384,
      }),
    });

    const comboEntry = v1Models.find((m) => m.id === "step-combo");
    expect(comboEntry).toMatchObject({
      context_length: 1500000,
      max_completion_tokens: 96000,
    });

    const dashRes = await getDashboardModels();
    const dashBody = await dashRes.json();
    const dashStep = dashBody.models.find((m) => m.fullModel === "nvidia/stepfun-ai/step-5-preview");
    expect(dashStep.caps).toMatchObject({
      contextWindow: 1500000,
      maxOutput: 96000,
    });
    const dashNemotron = dashBody.models.find((m) => m.routedModel === "nvidia/nvidia/nemotron-3.5-lightning-30b-a3b");
    expect(dashNemotron.caps).toMatchObject({
      reasoning: true,
      contextWindow: 512000,
      maxOutput: 16384,
    });
  });

  it("/v1/models includes overridden limits for custom models even when no connections exist", async () => {
    db.getCustomModels.mockResolvedValueOnce([
      {
        providerAlias: "nvidia",
        id: "stepfun-ai/step-5-preview",
        type: "llm",
        caps: { contextWindow: 1000000, maxOutput: 64000 },
      },
    ]);

    const v1Models = await buildModelsList(["llm"]);
    const stepEntry = v1Models.find((m) => m.id === "nvidia/stepfun-ai/step-5-preview");
    expect(stepEntry).toMatchObject({
      context_length: 1000000,
      max_completion_tokens: 64000,
      capabilities: expect.objectContaining({
        contextWindow: 1000000,
        maxOutput: 64000,
      }),
    });
  });
});
