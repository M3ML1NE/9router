import { describe, expect, it, vi, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  BUNDLED_CODEX_CLI_VERSION,
  getCodexCliVersion,
  getCodexUserAgent,
  setCodexCliVersion,
  resetCodexCliVersionForTest,
} from "../../open-sse/config/codexIdentity.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { CLI_FINGERPRINTS } from "../../open-sse/config/cliFingerprints.js";
import { normalizeLiveCodexModels } from "../../open-sse/services/codexModels.js";
import { syncCodexCliVersion, loadCachedCodexCliVersion } from "@/lib/codexIdentitySync.js";

const apiKeysRepoMock = vi.hoisted(() => ({
  getApiKeyByKey: vi.fn(),
}));
const machineIdMock = vi.hoisted(() => ({
  getConsistentMachineId: vi.fn(async () => "trusted-machine-cli-token"),
}));

vi.mock("@/lib/db/repos/apiKeysRepo.js", () => apiKeysRepoMock);
vi.mock("@/lib/db/repos/combosRepo.js", () => ({
  getCombos: vi.fn(async () => []),
}));
vi.mock("@/shared/utils/machineId", () => machineIdMock);

const { getKeyAccessContext } = await import("../../src/sse/services/keyAccess.js");

afterEach(() => {
  resetCodexCliVersionForTest();
  vi.clearAllMocks();
});

describe("Codex CLI identity auto-sync", () => {
  it("bumps Codex version across executor headers and fingerprint profiles without allowing downgrades or prereleases", () => {
    expect(getCodexCliVersion()).toBe(BUNDLED_CODEX_CLI_VERSION);
    expect(setCodexCliVersion("0.167.1")).toBe(false);
    expect(setCodexCliVersion("0.180.0-alpha.1")).toBe(false);

    expect(setCodexCliVersion("0.177.4")).toBe(true);
    expect(getCodexCliVersion()).toBe("0.177.4");
    expect(getCodexUserAgent()).toBe("codex_cli_rs/0.177.4");
    expect(CLI_FINGERPRINTS.codex.profiles.cli.extraHeaders.version).toBe("0.177.4");

    const headers = new CodexExecutor().buildHeaders({ accessToken: "tok" }, true, null, "gpt-6.3-astra");
    expect(headers["User-Agent"]).toBe("codex_cli_rs/0.177.4");
    expect(headers.version).toBe("0.177.4");
    expect(headers["x-openai-internal-codex-responses-lite"]).toBe("true");
  });

  it("syncs newer stable version from npm and persists cache to disk", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-id-"));
    const cacheFile = path.join(tmpDir, "codex-cli-version.json");
    try {
      const result = await syncCodexCliVersion({
        force: true,
        file: cacheFile,
        fetchFn: async () => ({
          ok: true,
          json: async () => ({ version: "0.179.0" }),
        }),
      });
      expect(result).toEqual({ version: "0.179.0", updated: true });
      expect(JSON.parse(fs.readFileSync(cacheFile, "utf8")).version).toBe("0.179.0");

      resetCodexCliVersionForTest();
      expect(loadCachedCodexCliVersion(cacheFile)).toBe("0.179.0");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Live Codex model discovery & future Lite fallback", () => {
  it("prepends newly discovered visible models with contextWindow & reasoning levels while preserving static entries", () => {
    const merged = normalizeLiveCodexModels({
      models: [
        {
          slug: "gpt-6.4-astra",
          display_name: "GPT 6.4 Astra",
          visibility: "list",
          context_window: 384000,
          supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }, { effort: "max" }],
        },
        {
          slug: "internal-hidden-test",
          visibility: "hide",
          context_window: 128000,
        },
      ],
    });

    const discovered = merged.find((m) => m.id === "gpt-6.4-astra");
    expect(discovered).toMatchObject({
      id: "gpt-6.4-astra",
      name: "GPT 6.4 Astra",
      capabilities: expect.objectContaining({ contextWindow: 384000, maxOutput: 128000 }),
      thinking_levels: ["low", "medium", "high", "max"],
    });
    expect(merged.find((m) => m.id === "internal-hidden-test")).toBeUndefined();
    expect(merged.find((m) => m.id === "gpt-6.3-astra[1m]")).toBeDefined();
    expect(merged.find((m) => m.id === "transcribe")).toBeDefined();

    // Future gpt-6.4-* model automatically uses Lite wire header
    const headers = new CodexExecutor().buildHeaders({ accessToken: "tok" }, true, null, "gpt-6.4-astra");
    expect(headers["x-openai-internal-codex-responses-lite"]).toBe("true");
  });
});

describe("Dashboard internal test ACL bypass (x-9r-cli-token)", () => {
  it("bypasses API key ACL when request carries a valid x-9r-cli-token", async () => {
    apiKeysRepoMock.getApiKeyByKey.mockResolvedValue({
      id: "k1",
      name: "restricted-key",
      access: { restricted: true, allow: ["nvidia/stepfun-ai/step-5-preview"] },
    });

    const internalReq = new Request("http://127.0.0.1:20128/api/v1/chat/completions", {
      headers: {
        Authorization: "Bearer sk-restricted",
        "x-9r-cli-token": "trusted-machine-cli-token",
      },
    });
    expect(await getKeyAccessContext(internalReq)).toBeNull();

    const externalReq = new Request("http://127.0.0.1:20128/api/v1/chat/completions", {
      headers: {
        Authorization: "Bearer sk-restricted",
        "x-9r-cli-token": "forged-token",
      },
    });
    const ctx = await getKeyAccessContext(externalReq);
    expect(ctx).toMatchObject({ keyId: "k1", keyName: "restricted-key" });
  });
});
