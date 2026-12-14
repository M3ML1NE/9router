/**
 * CLI Fingerprint Definitions & Wire-Level Emulation
 *
 * Inspired by OmniRoute's CLI compatibility & stealth architecture
 * (open-sse/config/cliFingerprints.ts & open-sse/services/antigravityHeaders.ts).
 *
 * Controls per-provider wire-level identity:
 * - Native CLI / IDE User-Agent & profile selection (e.g. Antigravity IDE vs Go CLI,
 *   Claude Code CLI, Codex CLI, OpenAI SDK, GitHub Copilot CLI, Gemini CLI, Cursor, Kiro)
 * - Exact HTTP header ordering matching mitmproxy captures of native CLI binaries
 * - Exact top-level JSON body field ordering matching native CLI serialization
 * - Optional proxy header sanitization (strips X-Forwarded-*, Via, X-Real-IP, etc.)
 * - Optional OS / architecture emulation (darwin/arm64, linux/amd64, windows/amd64)
 */

import {
  DEFAULT_SENSITIVE_WORDS,
  obfuscateBodySensitiveWords,
  applySystemPromptCloaking,
  applyVirtualDeviceIsolation,
  stripInternalBodyFields,
  scrubBodyGiveawayPatterns,
} from "../utils/requestCloaking.js";
import { signClaudeBodyCch } from "../utils/claudeCch.js";
import { ANTIGRAVITY_IDE_VERSION } from "../providers/shared.js";
import { getClaudeCliVersion } from "../utils/claudeCliVersion.js";
import { PROVIDERS } from "./providers.js";
import { getCodexCliVersion, getCodexUserAgent, onCodexCliVersionChange } from "./codexIdentity.js";

const PROXY_LEAK_HEADERS = new Set([
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "via",
  "forwarded",
  "x-request-source",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "cdn-loop",
  "true-client-ip",
  "x-cluster-client-ip",
  "http-referer",
  "referer",
  "origin",
  "x-title",
]);

const THIRD_PARTY_HEADER_PREFIXES = [
  "x-cursor-",
  "x-cline-",
  "x-roo-",
  "x-windsurf-",
  "x-continue-",
  "x-aider-",
  "x-opencode-",
  "x-vercel-",
  "x-amzn-",
  "x-appengine-",
  "fly-",
];

export function isNativeCliUserAgent(providerKey, clientUserAgent = "") {
  const ua = String(clientUserAgent || "").toLowerCase();
  if (!ua) return false;
  if (providerKey === "claude") return ua.startsWith("claude-cli/");
  if (providerKey === "codex" || providerKey === "openai") {
    return ua.startsWith("codex_cli_rs/") || ua.startsWith("codex-cli/");
  }
  if (providerKey === "antigravity") return ua.startsWith("antigravity/");
  if (providerKey === "github") return ua.startsWith("githubcopilotchat/");
  if (providerKey === "gemini-cli") return ua.startsWith("geminicli/");
  return false;
}

const PLATFORM_PRESETS = {
  auto: null,
  "darwin-arm64": {
    goOs: "darwin",
    goArch: "arm64",
    stainlessOs: "MacOS",
    stainlessArch: "arm64",
    codexOs: "macOS 15.4; arm64",
  },
  "linux-amd64": {
    goOs: "linux",
    goArch: "amd64",
    stainlessOs: "Linux",
    stainlessArch: "x64",
    codexOs: "Linux 6.12; x64",
  },
  "windows-amd64": {
    goOs: "windows",
    goArch: "amd64",
    stainlessOs: "Windows",
    stainlessArch: "x64",
    codexOs: "Windows 10.0.26200; x64",
  },
};

function resolveHostPlatform() {
  const p = typeof process !== "undefined" ? process.platform : "linux";
  const a = typeof process !== "undefined" ? process.arch : "x64";
  if (p === "darwin") return PLATFORM_PRESETS["darwin-arm64"];
  if (p === "win32") return PLATFORM_PRESETS["windows-amd64"];
  return {
    goOs: p === "linux" ? "linux" : p,
    goArch: a === "arm64" ? "arm64" : "amd64",
    stainlessOs: p === "linux" ? "Linux" : `Other:${p}`,
    stainlessArch: a === "arm64" ? "arm64" : "x64",
    codexOs: p === "linux" ? `Linux; ${a}` : `${p}; ${a}`,
  };
}

function getPlatformTokens(platformKey = "auto") {
  if (platformKey && platformKey !== "auto" && PLATFORM_PRESETS[platformKey]) {
    return PLATFORM_PRESETS[platformKey];
  }
  return resolveHostPlatform();
}

export const CLI_FINGERPRINTS = {
  antigravity: {
    label: "Antigravity",
    defaultProfile: "ide",
    profiles: {
      ide: {
        label: `Antigravity Hub Desktop (v${ANTIGRAVITY_IDE_VERSION})`,
        description: `Emulates live Antigravity Hub desktop client (antigravity/hub/${ANTIGRAVITY_IDE_VERSION} darwin/arm64). Required for Gemini 4 & Claude models.`,
        userAgent: (plat) => `antigravity/hub/${ANTIGRAVITY_IDE_VERSION} ${plat.goOs}/${plat.goArch}`,
        extraHeaders: {},
        headerOrder: [
          "Host",
          "Content-Type",
          "Authorization",
          "User-Agent",
          "Accept",
          "Accept-Encoding",
          "Connection",
        ],
        bodyFieldOrder: [
          "project",
          "model",
          "userAgent",
          "requestId",
          "request",
        ],
      },
      cli: {
        label: "Antigravity CLI (Go Binary)",
        description: "Emulates the native Go CLI binary (agy) with aidev_client User-Agent & Go GOOS/GOARCH.",
        userAgent: (plat) =>
          `antigravity/cli/1.4.4 (aidev_client; os_type=${plat.goOs}; arch=${plat.goArch}; cl=1003595037; auth_method=consumer)`,
        extraHeaders: {},
        headerOrder: [
          "Host",
          "User-Agent",
          "Content-Length",
          "Accept",
          "Authorization",
          "Content-Type",
          "Accept-Encoding",
        ],
        bodyFieldOrder: [
          "project",
          "model",
          "requestId",
          "userAgent",
          "requestType",
          "request",
        ],
      },
    },
  },

  claude: {
    label: "Claude Code",
    defaultProfile: "cli",
    profiles: {
      cli: {
        label: "Claude Code CLI",
        description: "Emulates official claude-cli binary: Stainless headers, Anthropic beta order, and CLI JSON field order.",
        userAgent: () => process.env.CLAUDE_USER_AGENT || `claude-cli/${getClaudeCliVersion()} (external, sdk-cli)`,
        extraHeaders: (plat) => ({
          "X-App": "cli",
          "X-Stainless-Helper-Method": "stream",
          "X-Stainless-Lang": "js",
          "X-Stainless-Os": plat.stainlessOs,
          "X-Stainless-Arch": plat.stainlessArch,
          "X-Stainless-Runtime": "node",
          "X-Stainless-Runtime-Version": "v24.14.0",
          "X-Stainless-Package-Version": "0.80.0",
          "X-Stainless-Retry-Count": "0",
          "X-Stainless-Timeout": "600",
        }),
        headerOrder: [
          "Accept",
          "Authorization",
          "Content-Type",
          "User-Agent",
          "X-Claude-Code-Session-Id",
          "X-Stainless-Arch",
          "X-Stainless-Helper-Method",
          "X-Stainless-Lang",
          "X-Stainless-Os",
          "X-Stainless-Package-Version",
          "X-Stainless-Retry-Count",
          "X-Stainless-Runtime",
          "X-Stainless-Runtime-Version",
          "X-Stainless-Timeout",
          "Anthropic-Beta",
          "Anthropic-Dangerous-Direct-Browser-Access",
          "Anthropic-Version",
          "X-App",
          "x-client-request-id",
          "Connection",
          "Host",
          "Accept-Encoding",
          "Content-Length",
        ],
        bodyFieldOrder: [
          "model",
          "messages",
          "system",
          "tools",
          "tool_choice",
          "metadata",
          "max_tokens",
          "temperature",
          "thinking",
          "context_management",
          "output_config",
          "stream",
        ],
      },
    },
  },

  codex: {
    label: "Codex CLI (ChatGPT OAuth)",
    defaultProfile: "cli",
    profiles: {
      cli: {
        label: `OpenAI Codex Rust CLI (v${getCodexCliVersion()})`,
        description: `Emulates official Rust codex_cli_rs/${getCodexCliVersion()} wire headers (originator, version, ChatGPT-Account-ID, session_id) and Responses API field order. Required for GPT 6.x / 5.x models.`,
        userAgent: () => process.env.CODEX_USER_AGENT || getCodexUserAgent(),
        extraHeaders: {
          originator: "codex_cli_rs",
          version: getCodexCliVersion(),
        },
        headerOrder: [
          "Host",
          "Content-Type",
          "Authorization",
          "Accept",
          "User-Agent",
          "originator",
          "version",
          "x-openai-internal-codex-responses-lite",
          "Openai-Beta",
          "ChatGPT-Account-ID",
          "session_id",
          "Accept-Encoding",
        ],
        bodyFieldOrder: [
          "model",
          "stream",
          "input",
          "instructions",
          "store",
          "reasoning",
          "prompt_cache_key",
          "tools",
          "tool_choice",
          "include",
          "service_tier",
          "client_metadata",
          "text",
          "parallel_tool_calls",
          "metadata",
        ],
      },
    },
  },

  openai: {
    label: "OpenAI API",
    defaultProfile: "codex",
    profiles: {
      codex: {
        label: `Codex Rust CLI (v${getCodexCliVersion()})`,
        description: "Emulates OpenAI Codex CLI wire fingerprint (codex_cli_rs UA + Responses/Chat field order).",
        userAgent: () => process.env.CODEX_USER_AGENT || getCodexUserAgent(),
        extraHeaders: {
          originator: "codex_cli_rs",
          version: getCodexCliVersion(),
        },
        headerOrder: [
          "Host",
          "Content-Type",
          "Authorization",
          "Accept",
          "User-Agent",
          "originator",
          "version",
          "Accept-Encoding",
        ],
        bodyFieldOrder: [
          "model",
          "stream",
          "messages",
          "input",
          "instructions",
          "store",
          "reasoning",
          "prompt_cache_key",
          "tools",
          "tool_choice",
          "temperature",
          "top_p",
          "max_tokens",
          "max_completion_tokens",
          "include",
          "service_tier",
          "text",
          "parallel_tool_calls",
          "metadata",
        ],
      },
      sdk: {
        label: "OpenAI Node SDK",
        description: "Emulates official openai-node Stainless SDK headers & JSON body ordering.",
        userAgent: () => "OpenAI/JS 4.104.0",
        extraHeaders: (plat) => ({
          "X-Stainless-Lang": "js",
          "X-Stainless-OS": plat.stainlessOs,
          "X-Stainless-Arch": plat.stainlessArch,
          "X-Stainless-Runtime": "node",
          "X-Stainless-Runtime-Version": "v22.14.0",
          "X-Stainless-Package-Version": "4.104.0",
        }),
        headerOrder: [
          "Host",
          "Accept",
          "Authorization",
          "Content-Type",
          "User-Agent",
          "X-Stainless-Lang",
          "X-Stainless-Package-Version",
          "X-Stainless-OS",
          "X-Stainless-Arch",
          "X-Stainless-Runtime",
          "X-Stainless-Runtime-Version",
          "Accept-Encoding",
        ],
        bodyFieldOrder: [
          "model",
          "messages",
          "input",
          "instructions",
          "tools",
          "tool_choice",
          "temperature",
          "top_p",
          "max_tokens",
          "max_completion_tokens",
          "reasoning",
          "stream",
          "stream_options",
          "metadata",
        ],
      },
    },
  },

  github: {
    label: "GitHub Copilot",
    defaultProfile: "cli",
    profiles: {
      cli: {
        label: "GitHub Copilot CLI / Chat",
        description: "Emulates official GitHub Copilot Chat/CLI header & body field order.",
        userAgent: () => process.env.GITHUB_USER_AGENT || "GitHubCopilotChat/0.54.0",
        extraHeaders: {},
        headerOrder: [
          "Host",
          "Authorization",
          "X-Request-Id",
          "Vscode-Sessionid",
          "Vscode-Machineid",
          "Editor-Version",
          "Editor-Plugin-Version",
          "Copilot-Integration-Id",
          "Openai-Organization",
          "Openai-Intent",
          "Content-Type",
          "User-Agent",
          "Accept",
          "Accept-Encoding",
        ],
        bodyFieldOrder: [
          "messages",
          "model",
          "temperature",
          "top_p",
          "max_tokens",
          "n",
          "stream",
          "intent",
          "intent_threshold",
          "intent_content",
        ],
      },
    },
  },

  "gemini-cli": {
    label: "Gemini CLI",
    defaultProfile: "cli",
    profiles: {
      cli: {
        label: `Gemini CLI (v${PROVIDERS["gemini-cli"]?.cliVersion || "0.34.0"})`,
        description: "Emulates official Gemini CLI headers & request field ordering.",
        userAgent: (plat) => `GeminiCLI/${PROVIDERS["gemini-cli"]?.cliVersion || "0.34.0"} (${plat.goOs}; ${plat.goArch}; terminal)`,
        extraHeaders: {},
        headerOrder: [
          "Host",
          "Authorization",
          "Content-Type",
          "Accept",
          "User-Agent",
          "X-Goog-Api-Client",
          "Accept-Encoding",
        ],
        bodyFieldOrder: [
          "project",
          "model",
          "request",
        ],
      },
    },
  },
};

function normalizeFingerprintProvider(provider) {
  const p = String(provider || "").toLowerCase();
  if (p === "ag") return "antigravity";
  if (p === "cc") return "claude";
  if (p === "cx") return "codex";
  if (p === "gh") return "github";
  if (p === "gc" || p === "gcli") return "gemini-cli";
  if (p.startsWith("anthropic-compatible-")) return "claude";
  if (p.startsWith("openai-compatible-")) return "openai";
  return p;
}

/**
 * Reorder headers according to `headerOrder` (case-insensitive match, preserving canonical casing).
 * Unlisted headers are appended in their original order.
 */
export function orderHeaders(headers, headerOrder) {
  if (!headers || typeof headers !== "object" || !Array.isArray(headerOrder) || headerOrder.length === 0) {
    return headers;
  }
  const byLower = new Map();
  for (const [k, v] of Object.entries(headers)) {
    byLower.set(k.toLowerCase(), { key: k, value: v });
  }
  const ordered = {};
  const used = new Set();
  for (const targetKey of headerOrder) {
    const lower = targetKey.toLowerCase();
    const found = byLower.get(lower);
    if (found) {
      ordered[targetKey] = found.value;
      used.add(lower);
    }
  }
  for (const [k, v] of Object.entries(headers)) {
    if (!used.has(k.toLowerCase())) {
      ordered[k] = v;
    }
  }
  return ordered;
}

/**
 * Reorder top-level JSON object keys according to `bodyFieldOrder`.
 * Unlisted keys are appended in their original order.
 */
export function orderBodyFields(body, bodyFieldOrder) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(bodyFieldOrder) || bodyFieldOrder.length === 0) {
    return body;
  }
  const ordered = {};
  const used = new Set();
  for (const key of bodyFieldOrder) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      ordered[key] = body[key];
      used.add(key);
    }
  }
  for (const key of Object.keys(body)) {
    if (!used.has(key)) {
      ordered[key] = body[key];
    }
  }
  return ordered;
}

/**
 * Return UI-friendly metadata about available CLI fingerprint presets for a provider.
 */
export function getCliFingerprintPreset(provider) {
  const key = normalizeFingerprintProvider(provider);
  const entry = CLI_FINGERPRINTS[key];
  if (!entry) return null;

  const plat = getPlatformTokens("auto");
  const profiles = {};
  for (const [profileId, profile] of Object.entries(entry.profiles)) {
    const ua = typeof profile.userAgent === "function" ? profile.userAgent(plat) : profile.userAgent || "";
    const extra = typeof profile.extraHeaders === "function" ? profile.extraHeaders(plat) : (profile.extraHeaders || {});
    profiles[profileId] = {
      id: profileId,
      label: profile.label,
      description: profile.description,
      defaultUserAgent: ua,
      extraHeaders: extra,
      headerOrder: profile.headerOrder || [],
      bodyFieldOrder: profile.bodyFieldOrder || [],
    };
  }

  return {
    providerKey: key,
    label: entry.label,
    defaultProfile: entry.defaultProfile,
    defaultSensitiveWords: DEFAULT_SENSITIVE_WORDS,
    profiles,
  };
}

/**
 * Check if CLI fingerprint emulation is active for a provider (either via UI config or env vars).
 */
export function isCliFingerprintEnabled(provider, fingerprintConfig = null) {
  if (fingerprintConfig && typeof fingerprintConfig.enabled === "boolean") {
    return fingerprintConfig.enabled && fingerprintConfig.cloakMode !== "never";
  }
  if (process.env.CLI_COMPAT_ALL === "1" || process.env.CLI_COMPAT_ALL === "true") {
    return true;
  }
  const key = normalizeFingerprintProvider(provider).replace(/[^a-z0-9]/g, "_").toUpperCase();
  const envVal = process.env[`CLI_COMPAT_${key}`];
  return envVal === "1" || envVal === "true";
}

/**
 * Apply CLI fingerprint emulation & anti-ban payload cloaking to outgoing HTTP headers and request body.
 * Returns { headers, bodyString }.
 */
export function applyCliFingerprint(provider, headers, body, fingerprintConfig = null, context = {}) {
  const key = normalizeFingerprintProvider(provider);
  const entry = CLI_FINGERPRINTS[key];
  const cfg = fingerprintConfig && typeof fingerprintConfig === "object" ? fingerprintConfig : {};
  const profileId = cfg.profile || entry?.defaultProfile;
  const profile = entry?.profiles?.[profileId] || (entry ? entry.profiles[entry.defaultProfile] : null);
  const plat = getPlatformTokens(cfg.platform || "auto");

  // Always strip internal router markers before serialization
  let nextBody = stripInternalBodyFields(body);
  let nextHeaders = { ...(headers || {}) };

  // `cloakMode: "auto"` skips prompt/ZWJ/UA rewriting when the incoming request
  // already comes from the genuine native CLI binary, while still scrubbing proxy leak headers.
  const isAlreadyNativeCli = cfg.cloakMode === "auto" && isNativeCliUserAgent(key, context?.clientUserAgent);

  // 0. Per-account virtual device/session isolation (anti-domino-ban across account pools)
  if (cfg.isolateDevice && context?.connectionId) {
    const isolated = applyVirtualDeviceIsolation(key, nextHeaders, nextBody, context.connectionId, profileId);
    nextHeaders = isolated.headers;
    nextBody = isolated.body;
  }

  if (!isAlreadyNativeCli) {
    // 1. Regex / boilerplate scrubbing (RFC 2119, "You are Cline/Cursor", custom rules)
    if (cfg.scrubGiveawayPatterns || (Array.isArray(cfg.regexReplacements) && cfg.regexReplacements.length > 0)) {
      nextBody = scrubBodyGiveawayPatterns(nextBody, {
        builtin: Boolean(cfg.scrubGiveawayPatterns),
        customRules: cfg.regexReplacements || [],
      });
    }

    // 2. System prompt cloaking (off | prepend | move-to-user | strict)
    if (cfg.systemPromptMode && cfg.systemPromptMode !== "off") {
      nextBody = applySystemPromptCloaking(key, nextBody, cfg.systemPromptMode);
    }

    // 3. Sensitive-word ZWJ obfuscation (preserves thinking/thought signatures)
    if (cfg.obfuscateSensitiveWords) {
      nextBody = obfuscateBodySensitiveWords(nextBody, cfg.sensitiveWords);
    }
  }

  // 4. Strip proxy-leaking, CDN, OpenRouter & third-party IDE headers
  if (cfg.sanitizeHeaders !== false) {
    for (const hKey of Object.keys(nextHeaders)) {
      const lower = hKey.toLowerCase();
      if (PROXY_LEAK_HEADERS.has(lower) || THIRD_PARTY_HEADER_PREFIXES.some((p) => lower.startsWith(p))) {
        delete nextHeaders[hKey];
      }
    }
  }

  if (!isAlreadyNativeCli) {
    // 5. Apply profile extra headers (only when not already explicitly set, or when platform override is active)
    if (profile?.extraHeaders) {
      const extra = typeof profile.extraHeaders === "function" ? profile.extraHeaders(plat) : profile.extraHeaders;
      for (const [hKey, hVal] of Object.entries(extra)) {
        const existingKey = Object.keys(nextHeaders).find((k) => k.toLowerCase() === hKey.toLowerCase());
        if (!existingKey || (cfg.platform && cfg.platform !== "auto" && hKey.toLowerCase().startsWith("x-stainless-"))) {
          if (existingKey && existingKey !== hKey) delete nextHeaders[existingKey];
          nextHeaders[hKey] = hVal;
        }
      }
    }

    // 6. Apply User-Agent (explicit user override wins, else profile default)
    const resolvedUa = (typeof cfg.userAgent === "string" && cfg.userAgent.trim())
      ? cfg.userAgent.trim()
      : (typeof profile?.userAgent === "function" ? profile.userAgent(plat) : profile?.userAgent);

    if (resolvedUa) {
      const existingUaKey = Object.keys(nextHeaders).find((k) => k.toLowerCase() === "user-agent");
      if (existingUaKey && existingUaKey !== "User-Agent") delete nextHeaders[existingUaKey];
      nextHeaders["User-Agent"] = resolvedUa;
    }
  }

  // 7. Reorder HTTP headers to match native CLI wire order
  if (cfg.orderHeaders !== false && profile?.headerOrder?.length) {
    nextHeaders = orderHeaders(nextHeaders, profile.headerOrder);
  }

  // 8. Reorder JSON body top-level fields to match native CLI serialization order
  const orderedBody = (cfg.orderBodyFields !== false && profile?.bodyFieldOrder?.length)
    ? orderBodyFields(nextBody, profile.bodyFieldOrder)
    : nextBody;

  // 9. Final pass: sign serialized JSON body with exact xxHash64 CCH token if Claude billing header is present
  const rawBodyString = JSON.stringify(orderedBody);
  const bodyString = key === "claude" ? signClaudeBodyCch(rawBodyString) : rawBodyString;

  return {
    headers: nextHeaders,
    bodyString,
  };
}

onCodexCliVersionChange((ver) => {
  const codexProfile = CLI_FINGERPRINTS.codex?.profiles?.cli;
  if (codexProfile) {
    codexProfile.label = `OpenAI Codex Rust CLI (v${ver})`;
    codexProfile.description = `Emulates official Rust codex_cli_rs/${ver} wire headers (originator, version, ChatGPT-Account-ID, session_id) and Responses API field order. Required for GPT 6.x / 5.x models.`;
    if (codexProfile.extraHeaders) codexProfile.extraHeaders.version = ver;
  }
  const openaiCodexProfile = CLI_FINGERPRINTS.openai?.profiles?.codex;
  if (openaiCodexProfile) {
    openaiCodexProfile.label = `Codex Rust CLI (v${ver})`;
    if (openaiCodexProfile.extraHeaders) openaiCodexProfile.extraHeaders.version = ver;
  }
});
