/**
 * Pure-JS xxHash64 & Claude Code CCH (Client Content Hash) Signer
 *
 * Ports OmniRoute's `open-sse/services/claudeCodeCCH.ts` without external WASM
 * dependencies so it works synchronously in every Node.js / Docker / Serverless runtime.
 *
 * Algorithm (matches Claude Code 2.1.252+):
 * 1. Request body contains `x-anthropic-billing-header: ... cch=00000;` inside `system`.
 * 2. Build `hashView(bodyString)`:
 *    - empty all `"model":"..."` string values → `"model":""`
 *    - remove numeric `"max_tokens":<N>` properties
 * 3. Compute `xxHash64(utf8Bytes(hashView), 0x4d659218e32a3268n) & 0xfffffn` → 5-char hex.
 * 4. Replace `cch=00000;` inside the billing header with `cch=<5hex>;`.
 */

const PRIME64_1 = 0x9e3779b185ebca87n;
const PRIME64_2 = 0xc2b2ae3d27d4eb4fn;
const PRIME64_3 = 0x165667b19e3779f9n;
const PRIME64_4 = 0x85ebca77c2b2ae63n;
const PRIME64_5 = 0x27d4eb2f165667c5n;
const MASK64 = 0xffffffffffffffffn;

export const CCH_SEED = 0x4d659218e32a3268n;
export const CCH_PLACEHOLDER = "cch=00000;";

function rotl64(val, shift) {
  const v = val & MASK64;
  return ((v << shift) | (v >> (64n - shift))) & MASK64;
}

function mul64(a, b) {
  return (a * b) & MASK64;
}

function add64(a, b) {
  return (a + b) & MASK64;
}

function round64(acc, input) {
  let a = add64(acc, mul64(input, PRIME64_2));
  a = rotl64(a, 31n);
  return mul64(a, PRIME64_1);
}

function mergeRound64(acc, val) {
  const v = round64(0n, val);
  let a = (acc ^ v) & MASK64;
  return add64(mul64(a, PRIME64_1), PRIME64_4);
}

function readU64LE(bytes, offset) {
  return (
    BigInt(bytes[offset]) |
    (BigInt(bytes[offset + 1]) << 8n) |
    (BigInt(bytes[offset + 2]) << 16n) |
    (BigInt(bytes[offset + 3]) << 24n) |
    (BigInt(bytes[offset + 4]) << 32n) |
    (BigInt(bytes[offset + 5]) << 40n) |
    (BigInt(bytes[offset + 6]) << 48n) |
    (BigInt(bytes[offset + 7]) << 56n)
  );
}

function readU32LE(bytes, offset) {
  return (
    BigInt(bytes[offset]) |
    (BigInt(bytes[offset + 1]) << 8n) |
    (BigInt(bytes[offset + 2]) << 16n) |
    (BigInt(bytes[offset + 3]) << 24n)
  );
}

/**
 * Standard 64-bit xxHash64 over a Uint8Array with a BigInt seed.
 */
export function xxHash64(bytes, seed = 0n) {
  const len = bytes.length;
  let offset = 0;
  let h64;

  if (len >= 32) {
    let v1 = add64(add64(seed, PRIME64_1), PRIME64_2);
    let v2 = add64(seed, PRIME64_2);
    let v3 = seed & MASK64;
    let v4 = (seed - PRIME64_1) & MASK64;

    const limit = len - 32;
    while (offset <= limit) {
      v1 = round64(v1, readU64LE(bytes, offset)); offset += 8;
      v2 = round64(v2, readU64LE(bytes, offset)); offset += 8;
      v3 = round64(v3, readU64LE(bytes, offset)); offset += 8;
      v4 = round64(v4, readU64LE(bytes, offset)); offset += 8;
    }

    h64 = add64(
      add64(rotl64(v1, 1n), rotl64(v2, 7n)),
      add64(rotl64(v3, 12n), rotl64(v4, 18n))
    );
    h64 = mergeRound64(h64, v1);
    h64 = mergeRound64(h64, v2);
    h64 = mergeRound64(h64, v3);
    h64 = mergeRound64(h64, v4);
  } else {
    h64 = add64(seed, PRIME64_5);
  }

  h64 = add64(h64, BigInt(len));

  while (offset + 8 <= len) {
    const k1 = round64(0n, readU64LE(bytes, offset));
    h64 = ((h64 ^ k1) & MASK64);
    h64 = add64(mul64(rotl64(h64, 27n), PRIME64_1), PRIME64_4);
    offset += 8;
  }

  if (offset + 4 <= len) {
    h64 = (h64 ^ mul64(readU32LE(bytes, offset), PRIME64_1)) & MASK64;
    h64 = add64(mul64(rotl64(h64, 23n), PRIME64_2), PRIME64_3);
    offset += 4;
  }

  while (offset < len) {
    h64 = (h64 ^ mul64(BigInt(bytes[offset]), PRIME64_5)) & MASK64;
    h64 = mul64(rotl64(h64, 11n), PRIME64_1);
    offset += 1;
  }

  h64 = (h64 ^ (h64 >> 33n)) & MASK64;
  h64 = mul64(h64, PRIME64_2);
  h64 = (h64 ^ (h64 >> 29n)) & MASK64;
  h64 = mul64(h64, PRIME64_3);
  h64 = (h64 ^ (h64 >> 32n)) & MASK64;

  return h64;
}

function buildCchHashView(bodyString) {
  return bodyString
    .replace(/"model":"[^"]*"/g, '"model":""')
    .replace(/"max_tokens":\d+,|,?"max_tokens":\d+/g, "");
}

export function computeClaudeCchToken(bodyString) {
  const view = buildCchHashView(bodyString);
  const bytes = new TextEncoder().encode(view);
  const hash = xxHash64(bytes, CCH_SEED);
  return (hash & 0xfffffn).toString(16).padStart(5, "0");
}

const BILLING_HEADER_RE = /(x-anthropic-billing-header:\s*cc_version=[^;]+;\s*cc_entrypoint=[^;]+;\s*)cch=[0-9a-f]{5};/;

/**
 * Sign (or re-sign) the final serialized Claude JSON body string with the exact xxHash64 CCH token.
 * Replacing any existing `cch=<5hex>;` with `cch=00000;` first ensures mutations (field reordering,
 * system prompt cloaking, ZWJ obfuscation) always produce a valid final CCH signature.
 */
export function signClaudeBodyCch(bodyString) {
  if (typeof bodyString !== "string" || !bodyString.includes("x-anthropic-billing-header:")) {
    return bodyString;
  }
  const normalized = bodyString.replace(BILLING_HEADER_RE, `$1${CCH_PLACEHOLDER}`);
  if (!normalized.includes(CCH_PLACEHOLDER)) return bodyString;
  const token = computeClaudeCchToken(normalized);
  return normalized.replace(BILLING_HEADER_RE, `$1cch=${token};`);
}
