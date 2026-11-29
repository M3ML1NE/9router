import { describe, it, expect } from "vitest";
import {
  applyCliFingerprint,
  getCliFingerprintPreset,
  isCliFingerprintEnabled,
  orderHeaders,
  orderBodyFields,
} from "../../open-sse/config/cliFingerprints.js";
import {
  obfuscateBodySensitiveWords,
  applySystemPromptCloaking,
  deriveVirtualDeviceProfile,
  applyVirtualDeviceIsolation,
} from "../../open-sse/utils/requestCloaking.js";
import { computeClaudeMessageFingerprint } from "../../open-sse/utils/claudeCloaking.js";
import { computeJitterDelayMs, computeRpmSpacingDelayMs } from "../../open-sse/utils/requestPacing.js";
import { createTlsDirectFetch } from "../../open-sse/services/tlsImpersonator.js";
import { xxHash64, computeClaudeCchToken } from "../../open-sse/utils/claudeCch.js";

describe("CLI Fingerprint & Anti-Ban Suite", () => {
  it("provides presets for antigravity, claude, codex, and openai", () => {
    const ag = getCliFingerprintPreset("antigravity");
    expect(ag).toBeTruthy();
    expect(Object.keys(ag.profiles)).toContain("ide");
    expect(Object.keys(ag.profiles)).toContain("cli");

    const claude = getCliFingerprintPreset("cc");
    expect(claude?.providerKey).toBe("claude");
    expect(claude?.profiles?.cli?.defaultUserAgent).toContain("claude-cli/");

    const codex = getCliFingerprintPreset("cx");
    expect(codex?.providerKey).toBe("codex");
    expect(codex?.profiles?.cli?.defaultUserAgent).toContain("codex_cli_rs/");

    const openai = getCliFingerprintPreset("openai");
    expect(openai?.providerKey).toBe("openai");
    expect(Object.keys(openai.profiles)).toContain("codex");
    expect(Object.keys(openai.profiles)).toContain("sdk");
  });

  it("computes deterministic 3-char Claude Code message fingerprints", () => {
    const msgs = [{ role: "user", content: "Hello Claude Code world!" }];
    const fp1 = computeClaudeMessageFingerprint(msgs, "2.1.280");
    const fp2 = computeClaudeMessageFingerprint(msgs, "2.1.280");
    expect(fp1).toBe(fp2);
    expect(fp1).toHaveLength(3);
  });

  it("isolates virtual device and session IDs strictly per connectionId", () => {
    const devA = deriveVirtualDeviceProfile("conn-alpha", "conv-1");
    const devB = deriveVirtualDeviceProfile("conn-beta", "conv-1");
    expect(devA.deviceId).not.toBe(devB.deviceId);
    expect(devA.accountUuid).not.toBe(devB.accountUuid);
    expect(devA.sessionUuid).not.toBe(devB.sessionUuid);
    expect(devA.numericSessionId).not.toBe(devB.numericSessionId);

    const claudeA = applyVirtualDeviceIsolation("claude", {}, { messages: [] }, "conn-alpha");
    const claudeB = applyVirtualDeviceIsolation("claude", {}, { messages: [] }, "conn-beta");
    expect(claudeA.headers["X-Claude-Code-Session-Id"]).not.toBe(claudeB.headers["X-Claude-Code-Session-Id"]);
    expect(JSON.parse(claudeA.body.metadata.user_id).device_id).toBe(devA.deviceId);
  });

  it("obfuscates sensitive words with ZWJ while preserving signed thinking blocks", () => {
    const body = {
      system: "Running via Cursor and Cline",
      messages: [
        { role: "user", content: "OpenCode test" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Cursor internal", signature: "sig-abc" },
            { type: "text", text: "Cursor signed turn" },
          ],
        },
      ],
    };
    const out = obfuscateBodySensitiveWords(body);
    expect(out.system).toContain("C\u200dursor");
    expect(out.messages[0].content).toContain("O\u200dpenCode");
    expect(out.messages[1].content[1].text).toBe("Cursor signed turn");
  });

  it("supports move-to-user system prompt cloaking for Antigravity", () => {
    const agBody = {
      project: "p1",
      model: "gemini-4-neon",
      request: {
        systemInstruction: { parts: [{ text: "Third-party Cursor system prompt" }] },
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
      },
    };
    const out = applySystemPromptCloaking("antigravity", agBody, "move-to-user");
    expect(out.request.systemInstruction.parts[0].text).toContain("Antigravity");
    expect(out.request.contents).toHaveLength(2);
    expect(out.request.contents[0].parts[0].text).toContain("Third-party Cursor");
  });

  it("computes jitter and per-account RPM spacing cleanly", () => {
    const j = computeJitterDelayMs(50, 100);
    expect(j).toBeGreaterThanOrEqual(50);
    expect(j).toBeLessThanOrEqual(100);

    const w1 = computeRpmSpacingDelayMs("acct-rpm-test", 30, 10000);
    const w2 = computeRpmSpacingDelayMs("acct-rpm-test", 30, 10500);
    expect(w1).toBe(0);
    expect(w2).toBe(1500);
  });

  it("creates proxy-capable TLS directFetch adapters when enabled", () => {
    expect(createTlsDirectFetch({ tlsProfile: "off" })).toBeNull();
    const adapter = createTlsDirectFetch({ tlsProfile: "bun-boringssl", platform: "darwin-arm64" });
    expect(typeof adapter).toBe("function");
    expect(adapter.proxyCapable).toBe(true);
  });

  it("runs full end-to-end applyCliFingerprint pipeline with device isolation", () => {
    const res = applyCliFingerprint(
      "claude",
      { "x-forwarded-for": "1.2.3.4", "anthropic-version": "2023-06-01", Authorization: "Bearer x", Accept: "text/event-stream" },
      { stream: true, max_tokens: 1024, system: "Cursor prompt", messages: [{ role: "user", content: "hi" }], model: "claude-sonnet-4-6" },
      {
        enabled: true,
        profile: "cli",
        platform: "darwin-arm64",
        isolateDevice: true,
        systemPromptMode: "prepend",
        obfuscateSensitiveWords: true,
      },
      { connectionId: "conn-123" }
    );
    expect(res.headers["x-forwarded-for"]).toBeUndefined();
    expect(res.headers["X-Claude-Code-Session-Id"]).toBeTruthy();
    const parsed = JSON.parse(res.bodyString);
    expect(Object.keys(parsed)[0]).toBe("model");
    expect(parsed.metadata?.user_id).toContain("device_id");
    expect(parsed.system[0].text).toContain("Claude Code");
    expect(parsed.system[1].text).toContain("C\u200dursor");
    expect(isCliFingerprintEnabled("claude", { enabled: true })).toBe(true);
    expect(orderHeaders({ b: "2", a: "1" }, ["a", "b"])).toEqual({ a: "1", b: "2" });
    expect(Object.keys(orderBodyFields({ b: 2, a: 1 }, ["a", "b"]))).toEqual(["a", "b"]);
  });

  it("matches xxHash64 spec vectors and re-signs Claude CCH over final reordered JSON", () => {
    expect(xxHash64(new Uint8Array(0), 0n)).toBe(0xef46db3751d8e999n);
    expect(xxHash64(new TextEncoder().encode("a"), 0n)).toBe(0xd24ec4f1a98c6e5bn);

    const res = applyCliFingerprint(
      "claude",
      { "x-cursor-checksum": "abc", Authorization: "Bearer x" },
      {
        stream: true,
        _9routerInternal: 1,
        max_tokens: 2048,
        system: [{ type: "text", text: "x-anthropic-billing-header: cc_version=2.1.280.abc; cc_entrypoint=sdk-cli; cch=11111;" }],
        messages: [{ role: "user", content: "hi" }],
        model: "claude-sonnet-4-6",
      },
      { enabled: true, profile: "cli", orderBodyFields: true }
    );
    expect(res.headers["x-cursor-checksum"]).toBeUndefined();
    const expectedCch = computeClaudeCchToken(res.bodyString.replace(/cch=[0-9a-f]{5};/, "cch=00000;"));
    expect(res.bodyString).toContain(`cch=${expectedCch};`);
    expect(JSON.parse(res.bodyString)._9routerInternal).toBeUndefined();
  });
});
