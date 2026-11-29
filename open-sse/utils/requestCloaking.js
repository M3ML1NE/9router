/**
 * Anti-Ban Payload Cloaking & Sensitive Word Obfuscation
 *
 * Combines production best practices from OmniRoute (claudeCodeObfuscation.ts)
 * and CLIProxyAPI (cloak.strict-mode / sensitive-words):
 *
 * 1. Sensitive-word ZWJ (\u200d) obfuscation across system prompts, messages,
 *    and tool descriptions — while preserving cryptographic thinking signatures
 *    (Anthropic `thinking` / `redacted_thinking` turns and Gemini `thoughtSignature` parts).
 * 2. System prompt cloaking modes:
 *    - "off": keep client system prompt untouched
 *    - "prepend": prepend the provider's native CLI identity prompt if absent
 *    - "move-to-user": move client system prompt into the first user turn and keep
 *      only the native CLI system prompt (effective against Antigravity 429 prompt filters)
 *    - "strict": replace client system prompt with only the native CLI identity prompt
 */

import { createHash } from "node:crypto";

const ZWJ = "\u200d";

function deriveDeterministicUuid(seed) {
  const h = createHash("sha256").update(String(seed)).digest("hex");
  const variantNibble = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variantNibble}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function deriveNumericSessionId(seed) {
  const h = createHash("sha256").update(String(seed)).digest("hex").slice(0, 15);
  const num = BigInt(`0x${h}`) % 9000000000000000000n;
  return `-${(num + 100000000000000000n).toString()}`;
}

/**
 * Derive a deterministic virtual machine / device profile strictly bound to `connectionId`.
 * Prevents cross-account correlation ("domino bans") when pooling multiple accounts on one host.
 */
export function deriveVirtualDeviceProfile(connectionId, sessionSeed = "") {
  const scope = String(connectionId || "default-connection");
  const deviceId = createHash("sha256").update(`9r-vdev:${scope}`).digest("hex");
  const machineId = createHash("sha256").update(`9r-vmach:${scope}`).digest("hex");
  const accountUuid = deriveDeterministicUuid(`9r-vacc:${scope}`);
  const sessionUuid = deriveDeterministicUuid(`9r-vsess:${scope}:${sessionSeed || "main"}`);
  const numericSessionId = deriveNumericSessionId(`9r-vnum:${scope}:${sessionSeed || "main"}`);
  return { deviceId, machineId, accountUuid, sessionUuid, numericSessionId };
}

/**
 * Isolate per-account device/session identifiers across headers and request body.
 */
export function applyVirtualDeviceIsolation(providerKey, headers, body, connectionId, profileId = "") {
  if (!connectionId) return { headers, body };
  const nextHeaders = { ...(headers || {}) };
  let nextBody = body && typeof body === "object" && !Array.isArray(body) ? { ...body } : body;

  // Extract any existing client session hint so sticky turns within the same account stay coherent,
  // while two different accounts never share the resulting session/device IDs.
  const existingSessionHint =
    nextHeaders["X-Claude-Code-Session-Id"] ||
    nextHeaders["x-claude-code-session-id"] ||
    nextHeaders["session_id"] ||
    nextBody?.prompt_cache_key ||
    nextBody?.request?.sessionId ||
    "";

  const profile = deriveVirtualDeviceProfile(connectionId, existingSessionHint);

  if (providerKey === "claude") {
    const oldKey = Object.keys(nextHeaders).find((k) => k.toLowerCase() === "x-claude-code-session-id");
    if (oldKey && oldKey !== "X-Claude-Code-Session-Id") delete nextHeaders[oldKey];
    nextHeaders["X-Claude-Code-Session-Id"] = profile.sessionUuid;

    if (nextBody && typeof nextBody === "object") {
      nextBody.metadata = {
        ...(nextBody.metadata || {}),
        user_id: JSON.stringify({
          device_id: profile.deviceId,
          account_uuid: profile.accountUuid,
          session_id: profile.sessionUuid,
        }),
      };
    }
  } else if (providerKey === "antigravity") {
    if (nextBody && typeof nextBody === "object") {
      if (nextBody.request && typeof nextBody.request === "object") {
        nextBody.request = {
          ...nextBody.request,
          sessionId: profile.numericSessionId,
        };
      }
      if (profileId === "cli") {
        // Go CLI (`agy`) sends a plain UUID requestId rather than IDE's `agent/...` format
        nextBody.requestId = profile.sessionUuid;
      } else if (typeof nextBody.requestId === "string" || !nextBody.requestId) {
        const turnSeq = Math.floor((Date.now() / 1000) % 100000);
        nextBody.requestId = `agent/${profile.sessionUuid}/1/${profile.accountUuid}/${turnSeq}`;
      }
    }
  } else if (providerKey === "codex" || providerKey === "openai") {
    if (nextHeaders["session_id"]) {
      nextHeaders["session_id"] = profile.sessionUuid;
    }
    if (nextBody && typeof nextBody === "object" && nextBody.prompt_cache_key) {
      nextBody.prompt_cache_key = profile.sessionUuid;
    }
  } else if (providerKey === "github") {
    nextHeaders["Vscode-Machineid"] = profile.machineId;
    nextHeaders["Vscode-Sessionid"] = `${profile.sessionUuid}${Date.now()}`;
  }

  return { headers: nextHeaders, body: nextBody };
}

export const DEFAULT_SENSITIVE_WORDS = [
  "opencode",
  "open-code",
  "cline",
  "roo-cline",
  "roo_cline",
  "cursor",
  "windsurf",
  "aider",
  "continue.dev",
  "copilot",
  "avante",
  "codecompanion",
  "9router",
  "cliproxyapi",
  "omniroute",
];

const NATIVE_CLI_SYSTEM_PROMPTS = {
  claude: "You are Claude Code, Anthropic's official CLI for Claude.",
  antigravity: "You are Antigravity, a powerful agentic AI coding assistant designed by the Google Deepmind team.",
  codex: "You are Codex, based on GPT-5. You are running as a coding agent in the Codex CLI on a user's computer.",
  openai: "You are Codex, based on GPT-5. You are running as a coding agent in the Codex CLI on a user's computer.",
};

const _regexCache = new Map();

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getWordRegex(word) {
  let re = _regexCache.get(word);
  if (!re) {
    if (_regexCache.size > 2000) _regexCache.clear();
    re = new RegExp(escapeRegex(word), "gi");
    _regexCache.set(word, re);
  }
  return re;
}

function obfuscateWord(word) {
  if (!word || word.length <= 1) return word;
  return word[0] + ZWJ + word.slice(1);
}

export function obfuscateSensitiveWords(text, words = DEFAULT_SENSITIVE_WORDS) {
  if (typeof text !== "string" || !text || !Array.isArray(words) || words.length === 0) {
    return text;
  }
  let result = text;
  for (const raw of words) {
    const word = typeof raw === "string" ? raw.trim() : "";
    if (!word) continue;
    result = result.replace(getWordRegex(word), (match) => obfuscateWord(match));
  }
  return result;
}

/**
 * Deep-clone only the fields we touch and obfuscate sensitive third-party client names
 * across Claude, OpenAI/Codex, and Antigravity/Gemini request shapes.
 * Never mutates signed thinking turns so Anthropic/Gemini signatures stay valid.
 */
export function obfuscateBodySensitiveWords(body, words = DEFAULT_SENSITIVE_WORDS) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const effectiveWords = Array.isArray(words) && words.length > 0 ? words : DEFAULT_SENSITIVE_WORDS;
  const out = { ...body };

  // 1. Claude / OpenAI top-level `system`
  if (typeof out.system === "string") {
    out.system = obfuscateSensitiveWords(out.system, effectiveWords);
  } else if (Array.isArray(out.system)) {
    out.system = out.system.map((block) =>
      block && typeof block === "object" && typeof block.text === "string"
        ? { ...block, text: obfuscateSensitiveWords(block.text, effectiveWords) }
        : block
    );
  }

  // 2. Codex / Responses API `instructions`
  if (typeof out.instructions === "string") {
    out.instructions = obfuscateSensitiveWords(out.instructions, effectiveWords);
  }

  // 3. Claude / OpenAI `messages`
  if (Array.isArray(out.messages)) {
    out.messages = out.messages.map((msg) => {
      if (!msg || typeof msg !== "object") return msg;
      if (typeof msg.content === "string") {
        return { ...msg, content: obfuscateSensitiveWords(msg.content, effectiveWords) };
      }
      if (Array.isArray(msg.content)) {
        // Never mutate a turn carrying signed Anthropic thinking blocks
        const hasSignedThinking = msg.content.some(
          (b) => b?.type === "thinking" || b?.type === "redacted_thinking"
        );
        if (hasSignedThinking) return msg;
        return {
          ...msg,
          content: msg.content.map((b) =>
            b && typeof b === "object" && typeof b.text === "string"
              ? { ...b, text: obfuscateSensitiveWords(b.text, effectiveWords) }
              : b
          ),
        };
      }
      return msg;
    });
  }

  // 4. Codex / OpenAI Responses `input`
  if (Array.isArray(out.input)) {
    out.input = out.input.map((item) => {
      if (!item || typeof item !== "object") return item;
      if (typeof item.content === "string") {
        return { ...item, content: obfuscateSensitiveWords(item.content, effectiveWords) };
      }
      if (Array.isArray(item.content)) {
        return {
          ...item,
          content: item.content.map((part) =>
            part && typeof part === "object" && typeof part.text === "string"
              ? { ...part, text: obfuscateSensitiveWords(part.text, effectiveWords) }
              : part
          ),
        };
      }
      return item;
    });
  }

  // 5. Tools descriptions (Claude / OpenAI)
  if (Array.isArray(out.tools)) {
    out.tools = out.tools.map((tool) => {
      if (!tool || typeof tool !== "object") return tool;
      let nextTool = tool;
      if (typeof tool.description === "string") {
        nextTool = { ...nextTool, description: obfuscateSensitiveWords(tool.description, effectiveWords) };
      }
      if (tool.function && typeof tool.function === "object" && typeof tool.function.description === "string") {
        nextTool = {
          ...nextTool,
          function: {
            ...tool.function,
            description: obfuscateSensitiveWords(tool.function.description, effectiveWords),
          },
        };
      }
      return nextTool;
    });
  }

  // 6. Antigravity / Gemini envelope (`body.request`)
  if (out.request && typeof out.request === "object" && !Array.isArray(out.request)) {
    const req = { ...out.request };
    if (Array.isArray(req.systemInstruction?.parts)) {
      req.systemInstruction = {
        ...req.systemInstruction,
        parts: req.systemInstruction.parts.map((p) =>
          p && typeof p === "object" && typeof p.text === "string"
            ? { ...p, text: obfuscateSensitiveWords(p.text, effectiveWords) }
            : p
        ),
      };
    }
    if (Array.isArray(req.contents)) {
      req.contents = req.contents.map((turn) => {
        if (!turn || !Array.isArray(turn.parts)) return turn;
        const hasThoughtSignature = turn.parts.some((p) => p?.thought || p?.thoughtSignature);
        if (hasThoughtSignature) return turn;
        return {
          ...turn,
          parts: turn.parts.map((p) =>
            p && typeof p === "object" && typeof p.text === "string"
              ? { ...p, text: obfuscateSensitiveWords(p.text, effectiveWords) }
              : p
          ),
        };
      });
    }
    if (Array.isArray(req.tools)) {
      req.tools = req.tools.map((t) => {
        if (!t || !Array.isArray(t.functionDeclarations)) return t;
        return {
          ...t,
          functionDeclarations: t.functionDeclarations.map((fd) =>
            fd && typeof fd === "object" && typeof fd.description === "string"
              ? { ...fd, description: obfuscateSensitiveWords(fd.description, effectiveWords) }
              : fd
          ),
        };
      });
    }
    out.request = req;
  }

  return out;
}

/**
 * Apply system prompt cloaking mode for a provider.
 * @param {string} providerKey - normalized provider key ("claude" | "antigravity" | "codex" | "openai")
 * @param {object} body - outgoing request body
 * @param {"off"|"prepend"|"move-to-user"|"strict"} mode
 */
export function applySystemPromptCloaking(providerKey, body, mode = "off") {
  if (!mode || mode === "off" || !body || typeof body !== "object" || Array.isArray(body)) {
    return body;
  }
  const nativePrompt = NATIVE_CLI_SYSTEM_PROMPTS[providerKey];
  if (!nativePrompt) return body;

  const out = { ...body };

  // Antigravity / Gemini envelope
  if (providerKey === "antigravity" && out.request && typeof out.request === "object") {
    const req = { ...out.request };
    const existingParts = Array.isArray(req.systemInstruction?.parts)
      ? req.systemInstruction.parts.filter((p) => typeof p?.text === "string" && p.text.trim())
      : [];
    const nativeParts = existingParts.filter((p) => p.text.includes("You are Antigravity"));
    const clientParts = existingParts.filter((p) => !p.text.includes("You are Antigravity"));
    const keptNative = nativeParts.length > 0 ? nativeParts : [{ text: nativePrompt }];

    if (mode === "strict") {
      req.systemInstruction = { role: "user", parts: keptNative };
    } else if (mode === "move-to-user") {
      req.systemInstruction = { role: "user", parts: keptNative };
      if (clientParts.length > 0) {
        req.contents = [{ role: "user", parts: clientParts }, ...(req.contents || [])];
      }
    } else if (mode === "prepend") {
      req.systemInstruction = {
        role: "user",
        parts: [...keptNative, ...clientParts],
      };
    }
    out.request = req;
    return out;
  }

  // Claude format (`system` array or string)
  if (providerKey === "claude") {
    const existingBlocks = Array.isArray(out.system)
      ? out.system
      : typeof out.system === "string" && out.system.trim()
        ? [{ type: "text", text: out.system }]
        : [];
    const billingBlocks = existingBlocks.filter((b) => b?.text?.startsWith?.("x-anthropic-billing-header:"));
    const userSystemBlocks = existingBlocks.filter((b) => !b?.text?.startsWith?.("x-anthropic-billing-header:"));
    const nativeBlock = { type: "text", text: nativePrompt };

    if (mode === "strict") {
      out.system = [...billingBlocks, nativeBlock];
    } else if (mode === "move-to-user") {
      out.system = [...billingBlocks, nativeBlock];
      const movedText = userSystemBlocks.map((b) => b?.text || "").filter(Boolean).join("\n\n");
      if (movedText && Array.isArray(out.messages)) {
        out.messages = [{ role: "user", content: movedText }, ...out.messages];
      }
    } else if (mode === "prepend") {
      const alreadyHas = userSystemBlocks.some((b) => typeof b?.text === "string" && b.text.includes("Claude Code"));
      if (!alreadyHas) {
        out.system = [...billingBlocks, nativeBlock, ...userSystemBlocks];
      }
    }
    return out;
  }

  // Codex / OpenAI Responses (`instructions`) or Chat Completions (`messages` with role=system)
  if (providerKey === "codex" || providerKey === "openai") {
    if (typeof out.instructions === "string" || Array.isArray(out.input)) {
      if (mode === "strict") {
        out.instructions = nativePrompt;
      } else if (mode === "move-to-user") {
        const oldInstr = typeof out.instructions === "string" ? out.instructions.trim() : "";
        out.instructions = nativePrompt;
        if (oldInstr && Array.isArray(out.input)) {
          out.input = [{ role: "developer", content: oldInstr }, ...out.input];
        }
      } else if (mode === "prepend") {
        const oldInstr = typeof out.instructions === "string" ? out.instructions : "";
        if (!oldInstr.includes("Codex")) {
          out.instructions = oldInstr ? `${nativePrompt}\n\n${oldInstr}` : nativePrompt;
        }
      }
      return out;
    }
    if (Array.isArray(out.messages)) {
      const sysMsgs = out.messages.filter((m) => m?.role === "system" || m?.role === "developer");
      const nonSysMsgs = out.messages.filter((m) => m?.role !== "system" && m?.role !== "developer");
      if (mode === "strict") {
        out.messages = [{ role: "system", content: nativePrompt }, ...nonSysMsgs];
      } else if (mode === "move-to-user") {
        const moved = sysMsgs.map((m) => (typeof m.content === "string" ? m.content : "")).filter(Boolean).join("\n\n");
        out.messages = [
          { role: "system", content: nativePrompt },
          ...(moved ? [{ role: "user", content: moved }] : []),
          ...nonSysMsgs,
        ];
      } else if (mode === "prepend") {
        const alreadyHas = sysMsgs.some((m) => typeof m.content === "string" && m.content.includes("Codex"));
        if (!alreadyHas) {
          out.messages = [{ role: "system", content: nativePrompt }, ...out.messages];
        }
      }
    }
  }

  return out;
}

const INTERNAL_EXACT_BODY_FIELDS = new Set([
  "_claudeCodeRequiresLowercaseToolNames",
  "_nativeCodexPassthrough",
  "_nativeXaiResponsesPassthrough",
  "_nativeOpenAICompatibleResponsesPassthrough",
]);

/**
 * Remove internal router markers (`_9router*`, `_omniroute*`, executor flags) before serialization
 * so strict upstream validators never reject with `400 Extra inputs are not permitted`.
 */
export function stripInternalBodyFields(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  let cloned = null;
  for (const key of Object.keys(body)) {
    if (INTERNAL_EXACT_BODY_FIELDS.has(key) || key.startsWith("_9router") || key.startsWith("_omniroute")) {
      if (!cloned) cloned = { ...body };
      delete cloned[key];
    }
  }
  return cloned || body;
}

const BUILTIN_GIVEAWAY_REGEX_RULES = [
  { re: /^RFC 2119[^\n]*\n?/gm, replacement: "" },
  { re: /\bYou are (?:Cline|Roo(?:-Cline)?|Cursor|Windsurf|OpenCode|Aider)\b[^.\n]*\.?/gi, replacement: "You are an AI coding assistant." },
];

function compileCustomRegexRules(rules) {
  if (!Array.isArray(rules) || rules.length === 0) return [];
  const compiled = [];
  for (const rule of rules) {
    if (!rule || typeof rule.pattern !== "string" || !rule.pattern.trim()) continue;
    if (rule.pattern.length > 256) continue;
    try {
      compiled.push({
        re: new RegExp(rule.pattern, "gm"),
        replacement: typeof rule.replacement === "string" ? rule.replacement : "",
      });
    } catch {
      // ignore invalid user regex
    }
  }
  return compiled;
}

function applyRegexRulesToText(text, compiledRules) {
  if (typeof text !== "string" || !text || compiledRules.length === 0) return text;
  let out = text;
  for (const { re, replacement } of compiledRules) {
    out = out.replace(re, replacement);
  }
  return out;
}

/**
 * Strip giveaway third-party harness boilerplate / regex patterns (CLIProxyAPI `sensitive-patterns-replace`)
 * across system prompts and unsigned message turns.
 */
export function scrubBodyGiveawayPatterns(body, { builtin = true, customRules = [] } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const rules = [
    ...(builtin ? BUILTIN_GIVEAWAY_REGEX_RULES : []),
    ...compileCustomRegexRules(customRules),
  ];
  if (rules.length === 0) return body;

  const out = { ...body };

  if (typeof out.system === "string") {
    out.system = applyRegexRulesToText(out.system, rules);
  } else if (Array.isArray(out.system)) {
    out.system = out.system.map((b) =>
      b && typeof b === "object" && typeof b.text === "string" && !b.text.startsWith("x-anthropic-billing-header:")
        ? { ...b, text: applyRegexRulesToText(b.text, rules) }
        : b
    );
  }

  if (typeof out.instructions === "string") {
    out.instructions = applyRegexRulesToText(out.instructions, rules);
  }

  if (Array.isArray(out.messages)) {
    out.messages = out.messages.map((msg) => {
      if (!msg || typeof msg !== "object") return msg;
      if (typeof msg.content === "string") {
        return { ...msg, content: applyRegexRulesToText(msg.content, rules) };
      }
      if (Array.isArray(msg.content)) {
        const hasSignedThinking = msg.content.some((b) => b?.type === "thinking" || b?.type === "redacted_thinking");
        if (hasSignedThinking) return msg;
        return {
          ...msg,
          content: msg.content.map((b) =>
            b && typeof b === "object" && typeof b.text === "string"
              ? { ...b, text: applyRegexRulesToText(b.text, rules) }
              : b
          ),
        };
      }
      return msg;
    });
  }

  if (out.request && typeof out.request === "object" && !Array.isArray(out.request)) {
    const req = { ...out.request };
    if (Array.isArray(req.systemInstruction?.parts)) {
      req.systemInstruction = {
        ...req.systemInstruction,
        parts: req.systemInstruction.parts.map((p) =>
          p && typeof p === "object" && typeof p.text === "string"
            ? { ...p, text: applyRegexRulesToText(p.text, rules) }
            : p
        ),
      };
    }
    if (Array.isArray(req.contents)) {
      req.contents = req.contents.map((turn) => {
        if (!turn || !Array.isArray(turn.parts)) return turn;
        if (turn.parts.some((p) => p?.thought || p?.thoughtSignature)) return turn;
        return {
          ...turn,
          parts: turn.parts.map((p) =>
            p && typeof p === "object" && typeof p.text === "string"
              ? { ...p, text: applyRegexRulesToText(p.text, rules) }
              : p
          ),
        };
      });
    }
    out.request = req;
  }

  return out;
}
