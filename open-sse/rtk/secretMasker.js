// Reversible secret / credential masker for outbound LLM requests and inbound responses.
// Masks API keys, bearer/basic auth tokens, JWTs, PEM private keys, database/proxy URL
// passwords, and sensitive key=value / JSON / YAML assignments into per-request
// placeholders (`__9R_SECRET_1__`, `__9R_SECRET_2__`, ...) before sending to upstream
// providers, and restores the original secrets back in both JSON and streaming SSE
// responses (including placeholders split across multiple SSE delta chunks).
//
// Vaults live strictly in memory for the lifetime of a single request and are never
// persisted or logged. Signed reasoning blocks (`thinking`, `redacted_thinking`,
// `thought: true`) and binary/base64 media payloads are preserved untouched.

const PLACEHOLDER_PREFIX = "__9R_SECRET_";
const PLACEHOLDER_SUFFIX = "__";
const PLACEHOLDER_MATCH_RE = /__9R_SECRET_(\d+)__/g;

const SKIP_VALUE_RE = /^(?:__9R_SECRET_\d+__|\[REDACTED(?:_[A-Z0-9_]+)?\]|\*{3,}|x{4,}|<[^>]+>|\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|process\.env\.[A-Z0-9_]+|os\.environ[^\s]*|true|false|null|undefined|none|changeme|example|placeholder|your[_-].*)$/i;

/**
 * Per-request in-memory bidirectional vault mapping secret -> placeholder and back.
 */
export function createSecretVault() {
  const secretToPlaceholder = new Map();
  const placeholderToSecret = new Map();
  let seq = 0;
  let maxPlaceholderLength = 0;

  return {
    register(secret) {
      if (typeof secret !== "string" || !secret) return secret;
      const existing = secretToPlaceholder.get(secret);
      if (existing) return existing;
      seq += 1;
      const placeholder = `${PLACEHOLDER_PREFIX}${seq}${PLACEHOLDER_SUFFIX}`;
      secretToPlaceholder.set(secret, placeholder);
      placeholderToSecret.set(placeholder, secret);
      if (placeholder.length > maxPlaceholderLength) {
        maxPlaceholderLength = placeholder.length;
      }
      return placeholder;
    },
    hasSecrets() {
      return placeholderToSecret.size > 0;
    },
    get size() {
      return placeholderToSecret.size;
    },
    get maxPlaceholderLength() {
      return maxPlaceholderLength;
    },
    unmaskText(text, { jsonStringSafe = false } = {}) {
      if (typeof text !== "string" || placeholderToSecret.size === 0 || !text.includes(PLACEHOLDER_PREFIX)) {
        return text;
      }
      PLACEHOLDER_MATCH_RE.lastIndex = 0;
      return text.replace(PLACEHOLDER_MATCH_RE, (match) => {
        const original = placeholderToSecret.get(match);
        if (original === undefined) return match;
        return jsonStringSafe ? JSON.stringify(original).slice(1, -1) : original;
      });
    },
  };
}

const DIRECT_PATTERNS = [
  // PEM private key blocks (multiline)
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: (vault, full) => vault.register(full),
  },
  // Anthropic keys (API, OAuth, Admin)
  {
    re: /\bsk-ant-(?:api\d{2}|oat\d{2}|admin\d{2})-[A-Za-z0-9_-]{20,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // Stripe live/test keys
  {
    re: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{20,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // OpenAI / 9Router / generic sk- keys
  {
    re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // AWS Access Key IDs
  {
    re: /\b(?:AKIA|ASIA|AIDA|AROA)[0-9A-Z]{16}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // GitHub classic & fine-grained PATs
  {
    re: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // GitLab PATs
  {
    re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // Google API keys
  {
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // Slack tokens
  {
    re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // HuggingFace tokens
  {
    re: /\bhf_[A-Za-z0-9]{24,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // Groq, xAI, Perplexity, NVIDIA NIM keys
  {
    re: /\b(?:gsk_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9]{20,}|pplx-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9_-]{20,})\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // Telegram Bot tokens
  {
    re: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // JWT tokens (3 base64url segments starting with eyJ)
  {
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: (vault, full) => vault.register(full),
  },
  // Bearer / Basic authorization headers or inline tokens
  {
    re: /(\b(?:Authorization\s*[:=]\s*["']?)?(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    replace: (vault, _full, prefix, token) => {
      if (SKIP_VALUE_RE.test(token)) return `${prefix}${token}`;
      return `${prefix}${vault.register(token)}`;
    },
  },
  // URLs with embedded user:password@host credentials
  {
    re: /(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|https?|socks5h?|s?ftp):\/\/[^:\s/@"']+:)(?!__9R_SECRET_|\[REDACTED)([^@\s"']{3,})(@)/gi,
    replace: (vault, _full, prefix, pass, at) => {
      if (SKIP_VALUE_RE.test(pass)) return `${prefix}${pass}${at}`;
      return `${prefix}${vault.register(pass)}${at}`;
    },
  },
];

const SENSITIVE_KEY_PART =
  "(?:[A-Z0-9_]*?(?:PASSWORD|PASSWD|PWD|SECRET|API[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|AUTH[_-]?TOKEN|CLIENT[_-]?SECRET|PRIVATE[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|DB[_-]?PASS(?:WORD)?|SESSION[_-]?SECRET|WEBHOOK[_-]?SECRET|BOT[_-]?TOKEN|ACCESS[_-]?KEY))";

const QUOTED_ASSIGNMENT_RE = new RegExp(
  `((?:["']?${SENSITIVE_KEY_PART}["']?)\\s*[:=]\\s*)(["'\`])([^"'\`\\r\\n]{4,})(\\2)`,
  "gi"
);

const UNQUOTED_ASSIGNMENT_RE = new RegExp(
  `((?:--)?${SENSITIVE_KEY_PART}\\s*[:=]\\s*)(\\$\\{[^}]+\\}|[^\\s,"'\`\\]\\};)#]{4,})`,
  "gi"
);

function shouldSkipValue(value) {
  const trimmed = String(value || "").trim();
  if (trimmed.length < 4) return true;
  if (SKIP_VALUE_RE.test(trimmed)) return true;
  if (/^\d+$/.test(trimmed) && trimmed.length < 8) return true;
  if (/^(?:\.?\.\/|\/[a-z0-9_.-]+\/)/i.test(trimmed)) return true;
  return false;
}

/**
 * Mask secrets in a single string using the given (or a newly created) vault.
 * Returns `{ text, count, vault }`.
 */
export function maskSecretsInText(input, vault = createSecretVault()) {
  if (typeof input !== "string" || input.length < 6) {
    return { text: input, count: 0, vault };
  }

  let text = input;
  let count = 0;

  for (const { re, replace } of DIRECT_PATTERNS) {
    re.lastIndex = 0;
    text = text.replace(re, (...args) => {
      const fullMatch = args[0];
      const replaced = replace(vault, ...args);
      if (replaced !== fullMatch) count += 1;
      return replaced;
    });
  }

  QUOTED_ASSIGNMENT_RE.lastIndex = 0;
  text = text.replace(QUOTED_ASSIGNMENT_RE, (full, prefix, quote, value) => {
    if (shouldSkipValue(value)) return full;
    count += 1;
    return `${prefix}${quote}${vault.register(value)}${quote}`;
  });

  UNQUOTED_ASSIGNMENT_RE.lastIndex = 0;
  text = text.replace(UNQUOTED_ASSIGNMENT_RE, (full, prefix, value) => {
    if (shouldSkipValue(value)) return full;
    count += 1;
    return `${prefix}${vault.register(value)}`;
  });

  return { text, count, vault };
}

const SKIP_OBJECT_KEYS = new Set([
  "id",
  "call_id",
  "tool_use_id",
  "tool_call_id",
  "type",
  "role",
  "name",
  "model",
  "mimeType",
  "mime_type",
  "media_type",
  "signature",
  "thoughtSignature",
  "thought_signature",
  "image_url",
  "inlineData",
  "inline_data",
  "file_data",
  "fileData",
  "input_audio",
]);

function maskValueRecursive(value, vault, stats, depth = 0) {
  if (depth > 16 || value == null) return value;

  if (typeof value === "string") {
    const res = maskSecretsInText(value, vault);
    if (res.count > 0) stats.maskedCount += res.count;
    return res.text;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = maskValueRecursive(value[i], vault, stats, depth + 1);
    }
    return value;
  }

  if (typeof value === "object") {
    if (
      value.type === "thinking" ||
      value.type === "redacted_thinking" ||
      value.thought === true
    ) {
      return value;
    }
    if (value.type === "base64" && typeof value.data === "string") {
      return value;
    }

    for (const key of Object.keys(value)) {
      if (SKIP_OBJECT_KEYS.has(key)) continue;
      if (
        key === "content" ||
        key === "text" ||
        key === "instructions" ||
        key === "system" ||
        key === "systemInstruction" ||
        key === "messages" ||
        key === "input" ||
        key === "output" ||
        key === "parts" ||
        key === "contents" ||
        key === "arguments" ||
        key === "args" ||
        key === "response" ||
        key === "tool_calls" ||
        key === "function" ||
        key === "functionCall" ||
        key === "functionResponse" ||
        key === "prompt"
      ) {
        value[key] = maskValueRecursive(value[key], vault, stats, depth + 1);
      } else if (depth >= 2 && typeof value[key] === "string") {
        value[key] = maskValueRecursive(value[key], vault, stats, depth + 1);
      } else if (depth >= 2 && value[key] && typeof value[key] === "object") {
        value[key] = maskValueRecursive(value[key], vault, stats, depth + 1);
      }
    }
  }

  return value;
}

/**
 * Mask secrets in-place across an outbound LLM request body.
 * Returns `{ maskedCount, vault }`. Fail-open: never throws.
 */
export function maskSecretsInBody(body, enabled) {
  const vault = createSecretVault();
  if (!enabled || !body || typeof body !== "object") {
    return { maskedCount: 0, vault };
  }
  const stats = { maskedCount: 0, vault };
  try {
    maskValueRecursive(body, vault, stats, 0);
  } catch {
    // Fail-open so secret masking never breaks a request
  }
  return stats;
}

/**
 * Recursively restore placeholders back to original secrets in a parsed JSON value.
 */
export function unmaskSecretsInValue(value, vault, depth = 0, parentKey = null) {
  if (!vault?.hasSecrets() || depth > 20 || value == null) return value;
  if (typeof value === "string") {
    return vault.unmaskText(value, { jsonStringSafe: parentKey === "arguments" });
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = unmaskSecretsInValue(value[i], vault, depth + 1, parentKey);
    }
    return value;
  }
  if (typeof value === "object") {
    for (const key of Object.keys(value)) {
      value[key] = unmaskSecretsInValue(value[key], vault, depth + 1, key);
    }
  }
  return value;
}

/**
 * Compute length of a trailing partial prefix of `__9R_SECRET_<digits>__` at the
 * end of `text` so streaming deltas can hold ONLY those few trailing bytes until
 * the next chunk arrives. Returns 0 for normal text.
 */
function findTrailingPlaceholderPrefixLength(text) {
  if (typeof text !== "string" || !text) return 0;
  // Look back at most 24 chars (enough for `__9R_SECRET_999999__` minus 1)
  const start = Math.max(0, text.length - 24);
  for (let i = start; i < text.length; i++) {
    if (text[i] !== "_") continue;
    const tail = text.slice(i);
    if (tail.length < PLACEHOLDER_PREFIX.length) {
      if (PLACEHOLDER_PREFIX.startsWith(tail)) return tail.length;
    } else if (tail.startsWith(PLACEHOLDER_PREFIX)) {
      const rest = tail.slice(PLACEHOLDER_PREFIX.length);
      // Still accumulating digits or the first trailing underscore
      if (/^\d*_?$/.test(rest)) return tail.length;
    }
  }
  return 0;
}

/**
 * Locate the primary streaming text/json delta slot of an SSE event JSON object
 * across OpenAI Chat, OpenAI Responses, Anthropic Messages, and Gemini formats.
 */
function getStreamingDeltaSlot(obj) {
  if (!obj || typeof obj !== "object") return null;

  // OpenAI Chat Completions chunk
  const choiceDelta = obj.choices?.[0]?.delta;
  if (choiceDelta && typeof choiceDelta === "object") {
    if (typeof choiceDelta.content === "string") {
      return {
        channel: "oai:content",
        get: () => choiceDelta.content,
        set: (v) => { choiceDelta.content = v; },
      };
    }
    const tc = choiceDelta.tool_calls?.[0];
    if (tc?.function && typeof tc.function.arguments === "string") {
      return {
        channel: `oai:tc:${tc.index ?? 0}`,
        jsonStringSafe: true,
        get: () => tc.function.arguments,
        set: (v) => { tc.function.arguments = v; },
      };
    }
  }

  // OpenAI Responses API delta events
  if (
    (obj.type === "response.output_text.delta" ||
      obj.type === "response.function_call_arguments.delta" ||
      obj.type === "response.custom_tool_call_input.delta") &&
    typeof obj.delta === "string"
  ) {
    return {
      channel: `resp:${obj.type}:${obj.item_id ?? obj.output_index ?? 0}`,
      jsonStringSafe: obj.type === "response.function_call_arguments.delta",
      get: () => obj.delta,
      set: (v) => { obj.delta = v; },
    };
  }

  // Anthropic Messages content_block_delta
  if (obj.type === "content_block_delta" && obj.delta && typeof obj.delta === "object") {
    if (obj.delta.type === "text_delta" && typeof obj.delta.text === "string") {
      return {
        channel: `ant:text:${obj.index ?? 0}`,
        get: () => obj.delta.text,
        set: (v) => { obj.delta.text = v; },
      };
    }
    if (obj.delta.type === "input_json_delta" && typeof obj.delta.partial_json === "string") {
      return {
        channel: `ant:json:${obj.index ?? 0}`,
        jsonStringSafe: true,
        get: () => obj.delta.partial_json,
        set: (v) => { obj.delta.partial_json = v; },
      };
    }
  }

  // Gemini generateContent SSE chunk
  const geminiPart = obj.candidates?.[0]?.content?.parts?.[0];
  if (geminiPart && typeof geminiPart.text === "string" && !geminiPart.thought) {
    return {
      channel: "gem:text",
      get: () => geminiPart.text,
      set: (v) => { geminiPart.text = v; },
    };
  }

  return null;
}

/**
 * Create a TransformStream that unmasks `__9R_SECRET_N__` placeholders in SSE
 * responses, seamlessly handling placeholders split across multiple delta chunks.
 */
export function createSecretUnmaskSSEStream(vault) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let lineBuffer = "";
  // Per-channel trailing partial-prefix buffer: channel -> { pending, templateObj }
  const pendingByChannel = new Map();

  const flushChannel = (channel, controller) => {
    const entry = pendingByChannel.get(channel);
    if (!entry || !entry.pending) {
      pendingByChannel.delete(channel);
      return;
    }
    const restored = vault.unmaskText(entry.pending, { jsonStringSafe: !!entry.jsonStringSafe });
    pendingByChannel.delete(channel);
    try {
      const clone = structuredClone(entry.templateObj);
      const slot = getStreamingDeltaSlot(clone);
      if (slot) {
        slot.set(restored);
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(clone)}\n\n`));
      }
    } catch {
      // Best-effort flush
    }
  };

  const flushAllChannels = (controller) => {
    for (const ch of Array.from(pendingByChannel.keys())) {
      flushChannel(ch, controller);
    }
  };

  const processLine = (line, controller) => {
    const hasCR = line.endsWith("\r");
    const clean = hasCR ? line.slice(0, -1) : line;
    const eol = hasCR ? "\r\n" : "\n";

    if (!clean.startsWith("data:")) {
      controller.enqueue(encoder.encode(clean + eol));
      return;
    }

    const rawPayload = clean.slice(5).trim();
    if (!rawPayload || rawPayload === "[DONE]") {
      flushAllChannels(controller);
      controller.enqueue(encoder.encode(clean + eol));
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawPayload);
    } catch {
      controller.enqueue(encoder.encode(vault.unmaskText(clean) + eol));
      return;
    }

    const slot = getStreamingDeltaSlot(parsed);
    if (slot) {
      // Flush other channels if switching channels (e.g. text -> tool_call)
      for (const ch of Array.from(pendingByChannel.keys())) {
        if (ch !== slot.channel) flushChannel(ch, controller);
      }

      const prev = pendingByChannel.get(slot.channel)?.pending || "";
      const combined = vault.unmaskText(prev + slot.get(), { jsonStringSafe: !!slot.jsonStringSafe });
      const holdLen = findTrailingPlaceholderPrefixLength(combined);

      if (holdLen > 0) {
        const emitPart = combined.slice(0, combined.length - holdLen);
        const holdPart = combined.slice(combined.length - holdLen);
        pendingByChannel.set(slot.channel, {
          pending: holdPart,
          templateObj: structuredClone(parsed),
          jsonStringSafe: !!slot.jsonStringSafe,
        });
        if (!emitPart) {
          // Hold this tiny partial fragment until next chunk completes or breaks it
          return;
        }
        slot.set(emitPart);
      } else {
        pendingByChannel.delete(slot.channel);
        slot.set(combined);
      }

      controller.enqueue(encoder.encode(`data: ${JSON.stringify(parsed)}${eol}`));
      return;
    }

    // Non-delta event (e.g. response.completed, content_block_stop, message_stop):
    // flush any pending delta fragments first, then unmask the entire event object.
    flushAllChannels(controller);
    unmaskSecretsInValue(parsed, vault);
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(parsed)}${eol}`));
  };

  return new TransformStream({
    transform(chunk, controller) {
      lineBuffer += decoder.decode(chunk, { stream: true });
      let nlIdx;
      while ((nlIdx = lineBuffer.indexOf("\n")) !== -1) {
        const line = lineBuffer.slice(0, nlIdx);
        lineBuffer = lineBuffer.slice(nlIdx + 1);
        processLine(line, controller);
      }
    },
    flush(controller) {
      lineBuffer += decoder.decode();
      if (lineBuffer.length > 0) {
        processLine(lineBuffer, controller);
        lineBuffer = "";
      }
      flushAllChannels(controller);
    },
  });
}

/**
 * Wrap an outbound client Response (JSON or SSE) to restore any masked secrets
 * stored in `vault`. No-op if `vault` recorded no secrets.
 */
export async function unmaskResponse(response, vault) {
  if (!response || !vault?.hasSecrets()) return response;

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  const headers = new Headers(response.headers);
  headers.delete("content-length");

  if (contentType.includes("text/event-stream") && response.body) {
    const unmaskedStream = response.body.pipeThrough(createSecretUnmaskSSEStream(vault));
    return new Response(unmaskedStream, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  try {
    const rawText = await response.text();
    if (!rawText.includes(PLACEHOLDER_PREFIX)) {
      return new Response(rawText, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    if (contentType.includes("application/json")) {
      const parsed = JSON.parse(rawText);
      unmaskSecretsInValue(parsed, vault);
      return new Response(JSON.stringify(parsed), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    return new Response(vault.unmaskText(rawText), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}
