import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { PROVIDERS } from "open-sse/config/providers.js";
import { resolveProviderAlias } from "open-sse/services/model.js";
import { getCliFingerprintPreset } from "open-sse/config/cliFingerprints.js";

export const dynamic = "force-dynamic";

// Validation at the trust boundary — the UI also validates, but this is the gate.
const MAX_HEADERS = 20;
const MAX_HEADER_VALUE_LENGTH = 8192;
// RFC 7230 token subset: letters, digits, hyphen (no spaces, no unicode)
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
// Request-structure / auth headers a user override must never touch
const BLOCKED_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "connection",
  "transfer-encoding",
  "authorization",
  "cookie",
]);

const ALLOWED_PLATFORMS = new Set(["auto", "darwin-arm64", "linux-amd64", "windows-amd64"]);
const ALLOWED_CLOAK_MODES = new Set(["always", "auto", "never"]);
const ALLOWED_SYSTEM_PROMPT_MODES = new Set(["off", "prepend", "move-to-user", "strict"]);
const ALLOWED_TLS_PROFILES = new Set(["off", "bun-boringssl", "chrome", "safari", "firefox"]);
const MAX_SENSITIVE_WORDS = 100;
const MAX_SENSITIVE_WORD_LEN = 64;

function clampInt(val, min, max, fallback = 0) {
  const n = Number.parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeFingerprint(fp) {
  if (fp === null) return { fingerprint: null };
  if (fp === undefined) return { fingerprint: undefined };
  if (typeof fp !== "object" || Array.isArray(fp)) {
    return { error: "fingerprint must be an object" };
  }
  const jitterMinMs = clampInt(fp.jitterMinMs, 0, 10000, 0);
  const jitterMaxMs = Math.max(jitterMinMs, clampInt(fp.jitterMaxMs, 0, 15000, 0));
  const maxRpmPerAccount = clampInt(fp.maxRpmPerAccount, 0, 600, 0);

  const clean = {
    enabled: Boolean(fp.enabled),
    cloakMode: ALLOWED_CLOAK_MODES.has(fp.cloakMode) ? fp.cloakMode : "always",
    tlsProfile: ALLOWED_TLS_PROFILES.has(fp.tlsProfile) ? fp.tlsProfile : "off",
    isolateDevice: Boolean(fp.isolateDevice),
    jitterMinMs,
    jitterMaxMs,
    maxRpmPerAccount,
    systemPromptMode: ALLOWED_SYSTEM_PROMPT_MODES.has(fp.systemPromptMode) ? fp.systemPromptMode : "off",
    obfuscateSensitiveWords: Boolean(fp.obfuscateSensitiveWords),
    scrubGiveawayPatterns: Boolean(fp.scrubGiveawayPatterns),
    orderHeaders: fp.orderHeaders !== false,
    orderBodyFields: fp.orderBodyFields !== false,
    sanitizeHeaders: fp.sanitizeHeaders !== false,
    platform: ALLOWED_PLATFORMS.has(fp.platform) ? fp.platform : "auto",
  };
  if (typeof fp.profile === "string" && fp.profile.trim()) {
    if (!/^[a-z0-9_-]{1,40}$/i.test(fp.profile.trim())) {
      return { error: "Invalid fingerprint profile" };
    }
    clean.profile = fp.profile.trim();
  }
  if (typeof fp.userAgent === "string" && fp.userAgent.trim()) {
    const ua = fp.userAgent.trim();
    if (/[\r\n]/.test(ua) || ua.length > 512) {
      return { error: "Invalid User-Agent value" };
    }
    clean.userAgent = ua;
  }
  if (Array.isArray(fp.sensitiveWords)) {
    const words = [];
    const seen = new Set();
    for (const w of fp.sensitiveWords) {
      if (typeof w !== "string") continue;
      const trimmed = w.trim();
      if (!trimmed || trimmed.length > MAX_SENSITIVE_WORD_LEN) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      words.push(trimmed);
      if (words.length >= MAX_SENSITIVE_WORDS) break;
    }
    if (words.length > 0) clean.sensitiveWords = words;
  }
  if (Array.isArray(fp.regexReplacements)) {
    const rules = [];
    for (const r of fp.regexReplacements) {
      if (!r || typeof r.pattern !== "string") continue;
      const pattern = r.pattern.trim();
      if (!pattern || pattern.length > 256) continue;
      try {
        new RegExp(pattern, "gm");
      } catch {
        return { error: `Invalid regex pattern: ${pattern}` };
      }
      rules.push({
        pattern,
        replacement: typeof r.replacement === "string" ? r.replacement.slice(0, 256) : "",
      });
      if (rules.length >= 30) break;
    }
    if (rules.length > 0) clean.regexReplacements = rules;
  }
  return { fingerprint: clean };
}

/**
 * Validate + normalize an override payload. Returns { override } or { error }.
 * Preserves existing fields (headers or fingerprint) when only one section is updated.
 */
function normalizeOverride({ headers, fingerprint }, existing = {}) {
  const out = { ...existing };

  if (headers !== undefined) {
    if (headers === null) {
      delete out.headers;
    } else {
      if (typeof headers !== "object" || Array.isArray(headers)) {
        return { error: "headers must be an object" };
      }
      const entries = Object.entries(headers).filter(([, v]) => v !== "" && v != null);
      if (entries.length > MAX_HEADERS) {
        return { error: `Too many headers (max ${MAX_HEADERS})` };
      }
      const clean = {};
      for (const [name, value] of entries) {
        if (!HEADER_NAME_RE.test(name)) {
          return { error: `Invalid header name: ${name}` };
        }
        if (typeof value !== "string" || /[\r\n]/.test(value)) {
          return { error: `Invalid value for header ${name}` };
        }
        if (value.length > MAX_HEADER_VALUE_LENGTH) {
          return { error: `Header ${name} value too long (max ${MAX_HEADER_VALUE_LENGTH})` };
        }
        if (BLOCKED_HEADERS.has(name.toLowerCase())) {
          return { error: `Header ${name} cannot be overridden` };
        }
        clean[name] = value;
      }
      if (Object.keys(clean).length) out.headers = clean;
      else delete out.headers;
    }
  }

  if (fingerprint !== undefined) {
    const fpResult = normalizeFingerprint(fingerprint);
    if (fpResult.error) return { error: fpResult.error };
    if (fpResult.fingerprint === null) delete out.fingerprint;
    else if (fpResult.fingerprint) out.fingerprint = fpResult.fingerprint;
  }

  return { override: Object.keys(out).length ? out : null };
}

async function readOverrides() {
  const settings = await getSettings();
  return settings.providerOverrides || {};
}

/**
 * GET /api/providers/[id]/overrides — user override for this provider
 */
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    // URL may use an alias (gcli, cc…) — key everything by canonical registry id
    const canonical = resolveProviderAlias(id);
    const override = (await readOverrides())[canonical] || {};
    // Built-in headers come straight from the registry transport — single source of
    // truth, so the UI pre-fills exactly what this provider sends upstream.
    return NextResponse.json({
      headers: override.headers || {},
      builtinHeaders: PROVIDERS[canonical]?.headers || {},
      fingerprint: override.fingerprint || null,
      builtinFingerprint: getCliFingerprintPreset(canonical),
    });
  } catch (error) {
    console.log("Error getting provider overrides:", error);
    return NextResponse.json({ error: "Failed to get overrides" }, { status: 500 });
  }
}

/**
 * PUT /api/providers/[id]/overrides — body: { headers?: {name: value}, fingerprint?: {...} }
 * Empty payload clears the updated section.
 */
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const canonical = resolveProviderAlias(id);
    const body = await request.json().catch(() => ({}));
    const current = await readOverrides();
    const { override, error } = normalizeOverride(body, current[canonical] || {});
    if (error) {
      return NextResponse.json({ error }, { status: 400 });
    }
    const next = { ...current };
    if (override) next[canonical] = override;
    else delete next[canonical];
    await updateSettings({ providerOverrides: next });
    return NextResponse.json({
      headers: override?.headers || {},
      fingerprint: override?.fingerprint || null,
    });
  } catch (error) {
    console.log("Error saving provider overrides:", error);
    return NextResponse.json({ error: "Failed to save overrides" }, { status: 500 });
  }
}
