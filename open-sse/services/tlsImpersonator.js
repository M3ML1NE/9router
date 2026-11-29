/**
 * Universal TLS / JA3 / JA4 Impersonation Transport (wreq-js)
 *
 * Aligns the cryptographic TLS ClientHello and HTTP/2 SETTINGS frames with the
 * emulated client identity so Cloudflare / Google / Anthropic edge WAFs do not
 * flag Node's default OpenSSL JA3/JA4 signature.
 *
 * Profiles:
 * - "bun-boringssl": BoringSSL cipher suite order matching Bun-compiled CLIs (Claude Code, OpenCode)
 * - "chrome": Chrome 146 BoringSSL browser profile
 * - "safari": Safari 18 macOS profile
 * - "firefox": Firefox 136 NSS profile
 *
 * Fail-open: if optional `wreq-js` native addon is unavailable on the host,
 * logs once and falls back cleanly without breaking requests.
 */

import { loadRuntimeDep } from "./lazyRuntime.js";

const BUN_BORINGSSL_CIPHER_LIST = [
  "TLS_AES_128_GCM_SHA256",
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-ECDSA-AES256-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
].join(":");

const SESSIONS_MAX = 24;
const DEFAULT_TIMEOUT_MS = 180_000;
const sessionPool = new Map();
let warnedUnavailable = false;

function mapPlatformToWreqOs(platform = "auto") {
  if (platform === "darwin-arm64") return "macos";
  if (platform === "linux-amd64") return "linux";
  if (platform === "windows-amd64") return "windows";
  const p = typeof process !== "undefined" ? process.platform : "linux";
  if (p === "darwin") return "macos";
  if (p === "win32") return "windows";
  return "linux";
}

function normalizeProxyKey(proxyUrl) {
  const raw = typeof proxyUrl === "string" ? proxyUrl.trim() : "";
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
  } catch {
    return raw;
  }
}

function buildSessionOptions(tlsProfile, os, proxyUrl) {
  const base = proxyUrl ? { proxy: proxyUrl } : {};
  if (tlsProfile === "bun-boringssl") {
    return {
      ...base,
      emulation: { tlsOptions: { cipherList: BUN_BORINGSSL_CIPHER_LIST } },
    };
  }
  if (tlsProfile === "safari") {
    return { ...base, browser: "safari_18", os: "macos" };
  }
  if (tlsProfile === "firefox") {
    return { ...base, browser: "firefox_136", os };
  }
  // Default "chrome"
  return { ...base, browser: "chrome_146", os };
}

async function getTlsSession(tlsProfile, platform, proxyUrl = "") {
  const os = mapPlatformToWreqOs(platform);
  const proxyKey = normalizeProxyKey(proxyUrl);
  const cacheKey = `${tlsProfile}|${os}|${proxyKey}|${proxyUrl}`;

  if (!sessionPool.has(cacheKey)) {
    if (sessionPool.size >= SESSIONS_MAX) {
      const oldestKey = sessionPool.keys().next().value;
      const oldest = sessionPool.get(oldestKey);
      sessionPool.delete(oldestKey);
      oldest?.then?.((s) => s?.close?.()).catch(() => {});
    }
    const promise = (async () => {
      const wreq = await loadRuntimeDep("wreq-js");
      if (typeof wreq?.createSession !== "function") {
        throw new Error("wreq-js createSession unavailable");
      }
      const opts = buildSessionOptions(tlsProfile, os, proxyUrl);
      const session = await wreq.createSession(opts);
      return Object.assign(session, { __proxyKey: proxyKey });
    })().catch((err) => {
      sessionPool.delete(cacheKey);
      throw err;
    });
    sessionPool.set(cacheKey, promise);
  }
  return sessionPool.get(cacheKey);
}

/**
 * Build a `directFetch` adapter compatible with `proxyAwareFetch` (including `proxyCapable = true`).
 * If `wreq-js` is not available at runtime, falls back cleanly to standard `fetch` when no proxy is used.
 */
export function createTlsDirectFetch({ tlsProfile = "chrome", platform = "auto", timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!tlsProfile || tlsProfile === "off") return null;

  const adapter = async (url, options = {}, explicitProxyUrl = "") => {
    const proxyUrl = explicitProxyUrl || options.proxyUrl || "";
    let session;
    try {
      session = await getTlsSession(tlsProfile, platform, proxyUrl);
    } catch (err) {
      if (!warnedUnavailable) {
        warnedUnavailable = true;
        console.warn(`[TLS-Impersonator] wreq-js unavailable (${err?.message || err}); falling back to standard fetch.`);
      }
      if (proxyUrl) {
        const unavailableErr = new Error(err?.message || String(err));
        unavailableErr.isTlsRuntimeUnavailable = true;
        throw unavailableErr;
      }
      const { directFetch: _df, proxyUrl: _pu, ...cleanOpts } = options;
      return globalThis.fetch(url, cleanOpts);
    }

    const reqOpts = {
      method: options.method || "POST",
      headers: options.headers,
      redirect: "follow",
      timeout: timeoutMs,
    };
    if (options.body !== undefined) reqOpts.body = options.body;
    if (options.signal) reqOpts.signal = options.signal;

    const res = await session.fetch(url, reqOpts);
    const outHeaders = {};
    res.headers?.forEach?.((value, key) => {
      outHeaders[key] = value;
    });
    if (proxyUrl) outHeaders["x-9r-proxy-via"] = session.__proxyKey || "wreq-js-proxy";
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: outHeaders });
  };

  adapter.proxyCapable = true;
  return adapter;
}

export const ALLOWED_TLS_PROFILES = ["off", "bun-boringssl", "chrome", "safari", "firefox"];
