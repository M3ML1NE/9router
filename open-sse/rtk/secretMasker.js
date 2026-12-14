// Secret / credential masker for outbound LLM request payloads.
// Masks API keys, bearer/basic auth tokens, JWTs, PEM private keys, database/proxy URL
// passwords, and sensitive key=value / JSON / YAML assignments before requests leave
// 9router to upstream providers.
//
// Preserves signed reasoning blocks (`thinking`, `redacted_thinking`, `thought: true`)
// and binary/base64 media payloads so upstream signature verification and vision calls
// remain intact. Fail-open on any unexpected shape.

const PLACEHOLDER_RE = /^(?:\[REDACTED(?:_[A-Z0-9_]+)?\]|\*{3,}|x{4,}|<[^>]+>|\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|process\.env\.[A-Z0-9_]+|os\.environ[^\s]*|true|false|null|undefined|none|changeme|example|placeholder|your[_-].*)$/i;

const DIRECT_PATTERNS = [
  // PEM private key blocks (multiline)
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => "[REDACTED_PRIVATE_KEY]",
  },
  // Anthropic keys (API, OAuth, Admin)
  {
    re: /\bsk-ant-(?:api\d{2}|oat\d{2}|admin\d{2})-[A-Za-z0-9_-]{20,}\b/g,
    replace: () => "[REDACTED_ANTHROPIC_KEY]",
  },
  // Stripe live/test keys
  {
    re: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{20,}\b/g,
    replace: () => "[REDACTED_STRIPE_KEY]",
  },
  // OpenAI / 9Router / generic sk- keys
  {
    re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: () => "[REDACTED_API_KEY]",
  },
  // AWS Access Key IDs
  {
    re: /\b(?:AKIA|ASIA|AIDA|AROA)[0-9A-Z]{16}\b/g,
    replace: () => "[REDACTED_AWS_KEY]",
  },
  // GitHub classic & fine-grained PATs
  {
    re: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
    replace: () => "[REDACTED_GITHUB_TOKEN]",
  },
  // GitLab PATs
  {
    re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    replace: () => "[REDACTED_GITLAB_TOKEN]",
  },
  // Google API keys
  {
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replace: () => "[REDACTED_GOOGLE_KEY]",
  },
  // Slack tokens
  {
    re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replace: () => "[REDACTED_SLACK_TOKEN]",
  },
  // HuggingFace tokens
  {
    re: /\bhf_[A-Za-z0-9]{24,}\b/g,
    replace: () => "[REDACTED_HF_TOKEN]",
  },
  // Groq, xAI, Perplexity, NVIDIA NIM keys
  {
    re: /\b(?:gsk_[A-Za-z0-9]{20,}|xai-[A-Za-z0-9]{20,}|pplx-[A-Za-z0-9]{20,}|nvapi-[A-Za-z0-9_-]{20,})\b/g,
    replace: () => "[REDACTED_API_KEY]",
  },
  // Telegram Bot tokens
  {
    re: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/g,
    replace: () => "[REDACTED_TELEGRAM_TOKEN]",
  },
  // JWT tokens (3 base64url segments starting with eyJ)
  {
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: () => "[REDACTED_JWT]",
  },
  // Bearer / Basic authorization headers or inline tokens
  {
    re: /(\b(?:Authorization\s*[:=]\s*["']?)?(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    replace: (_m, prefix, token) => {
      if (PLACEHOLDER_RE.test(token)) return `${prefix}${token}`;
      return `${prefix}[REDACTED_TOKEN]`;
    },
  },
  // URLs with embedded user:password@host credentials
  {
    re: /(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|https?|socks5h?|s?ftp):\/\/[^:\s/@"']+:)(?!\[REDACTED)([^@\s"']{3,})(@)/gi,
    replace: (_m, prefix, pass, at) => {
      if (PLACEHOLDER_RE.test(pass)) return `${prefix}${pass}${at}`;
      return `${prefix}[REDACTED_PASSWORD]${at}`;
    },
  },
];

// Sensitive key=value / JSON / YAML / CLI flag assignments:
// Matches:
//   DB_PASSWORD=mySecret123
//   "api_key": "secretValue123"
//   password: 'secretValue123'
//   --password=secretValue123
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
  if (PLACEHOLDER_RE.test(trimmed)) return true;
  if (/^\d+$/.test(trimmed) && trimmed.length < 8) return true;
  // Skip obvious file paths or module imports
  if (/^(?:\.?\.\/|\/[a-z0-9_.-]+\/)/i.test(trimmed)) return true;
  return false;
}

/**
 * Mask secrets in a single string. Returns `{ text, count }`.
 */
export function maskSecretsInText(input) {
  if (typeof input !== "string" || input.length < 6) {
    return { text: input, count: 0 };
  }

  let text = input;
  let count = 0;

  for (const { re, replace } of DIRECT_PATTERNS) {
    re.lastIndex = 0;
    text = text.replace(re, (...args) => {
      const fullMatch = args[0];
      const replaced = replace(...args);
      if (replaced !== fullMatch) count += 1;
      return replaced;
    });
  }

  QUOTED_ASSIGNMENT_RE.lastIndex = 0;
  text = text.replace(QUOTED_ASSIGNMENT_RE, (full, prefix, quote, value) => {
    if (shouldSkipValue(value)) return full;
    count += 1;
    return `${prefix}${quote}[REDACTED_SECRET]${quote}`;
  });

  UNQUOTED_ASSIGNMENT_RE.lastIndex = 0;
  text = text.replace(UNQUOTED_ASSIGNMENT_RE, (full, prefix, value) => {
    if (shouldSkipValue(value)) return full;
    count += 1;
    return `${prefix}[REDACTED_SECRET]`;
  });

  return { text, count };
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

function maskValueRecursive(value, stats, depth = 0) {
  if (depth > 16 || value == null) return value;

  if (typeof value === "string") {
    const res = maskSecretsInText(value);
    if (res.count > 0) stats.maskedCount += res.count;
    return res.text;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      value[i] = maskValueRecursive(value[i], stats, depth + 1);
    }
    return value;
  }

  if (typeof value === "object") {
    // Preserve signed reasoning / thinking blocks untouched
    if (
      value.type === "thinking" ||
      value.type === "redacted_thinking" ||
      value.thought === true
    ) {
      return value;
    }
    // Preserve base64 image/media source payloads untouched
    if (value.type === "base64" && typeof value.data === "string") {
      return value;
    }

    for (const key of Object.keys(value)) {
      if (SKIP_OBJECT_KEYS.has(key)) continue;
      // Only mask string/nested payload fields likely carrying user/system/tool content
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
        value[key] = maskValueRecursive(value[key], stats, depth + 1);
      } else if (depth >= 2 && typeof value[key] === "string") {
        // Inside nested tool input/args/response objects, mask arbitrary string fields too
        value[key] = maskValueRecursive(value[key], stats, depth + 1);
      } else if (depth >= 2 && value[key] && typeof value[key] === "object") {
        value[key] = maskValueRecursive(value[key], stats, depth + 1);
      }
    }
  }

  return value;
}

/**
 * Mask secrets in-place across an outbound LLM request body (OpenAI Chat,
 * OpenAI Responses, Anthropic Messages, Gemini generateContent).
 * Fail-open: never throws.
 */
export function maskSecretsInBody(body, enabled) {
  if (!enabled || !body || typeof body !== "object") {
    return { maskedCount: 0 };
  }
  const stats = { maskedCount: 0 };
  try {
    maskValueRecursive(body, stats, 0);
  } catch {
    // Fail-open so secret masking never breaks a request
  }
  return stats;
}
