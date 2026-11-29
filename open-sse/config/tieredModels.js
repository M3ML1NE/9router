// Universal reasoning-tier model collapser & dynamic effort resolver.
// Collapses redundant effort-suffixed catalog entries (e.g. gemini-3.8-flash-low /
// -medium / -high, gemini-4-hydrogen-low..-xhigh, gpt-5.5-low..-xhigh, etc.) into a
// single canonical base model ID while keeping all tier variants routable via:
//   1) OpenAI `reasoning_effort` / Responses `reasoning.effort`
//   2) Anthropic `output_config.effort` / `thinking.budget_tokens`
//   3) Gemini `thinkingConfig.thinkingLevel` / `thinkingBudget`
//   4) Inline model suffix `model(level)` (e.g. `ag/gemini-3.8-flash(high)`)
//   5) Direct legacy tier model IDs (e.g. `ag/gemini-3.8-flash-high`)

import REGISTRY from "../providers/registry/index.js";

export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const EFFORT_SET = new Set(EFFORT_ORDER);

const NON_LLM_ID_RE = /(?:^|[-_/])(image|imagen|embed|embedding|tts|stt|whisper|transcribe|rerank|moderation|flux|dall-e|sd3)(?:[-_/.]|$)/i;
const TIERED_RE = /^(.+)-tiered(?:-(none|minimal|low|medium|high|xhigh|max))?$/i;
const TIER_FAST_RE = /^(.+)-(none|minimal|low|medium|high|xhigh|max)-fast$/i;
const TIER_SUFFIX_RE = /^(.+)-(none|minimal|low|medium|high|xhigh|max)$/i;

// Provider-specific single-variant aliases that should still normalize to a clean base ID.
const SINGLE_VARIANT_ALIASES = {
  antigravity: {
    "claude-opus-4-6-thinking": { baseId: "claude-opus-4-6", tier: null, defaultName: "Claude Opus 4.6" },
    "gemini-2.5-flash-thinking": { baseId: "gemini-2.5-flash", tier: null },
    "gemini-pro-agent": { baseId: "gemini-3.1-pro", tier: "high", defaultName: "Gemini 3.1 Pro" },
    "gpt-oss-120b-medium": { baseId: "gpt-oss-120b", tier: "medium", defaultName: "GPT-OSS 120B" },
  },
};

const TIER_FALLBACK_CHAIN = {
  ultra: ["max", "xhigh", "high", "medium"],
  max: ["max", "xhigh", "high", "medium"],
  xhigh: ["xhigh", "high", "medium"],
  high: ["high", "medium", "low"],
  medium: ["medium", "high", "low"],
  low: ["low", "medium"],
  minimal: ["minimal", "low", "none"],
  none: ["none", "minimal", "low"],
};

// Runtime cache of collapsed tier maps per provider (populated from static + live catalogs)
// Map<providerKey, Map<baseId, { tiers: Record<string, string>, defaultUpstream: string, levels: string[] }>>
const liveTierRegistry = new Map();

const ALIAS_TO_PROVIDER_KEY = {};
for (const entry of REGISTRY) {
  if (!entry?.id) continue;
  const canonical = entry.id.toLowerCase();
  ALIAS_TO_PROVIDER_KEY[canonical] = canonical;
  if (entry.alias) ALIAS_TO_PROVIDER_KEY[entry.alias.toLowerCase()] = canonical;
  if (entry.uiAlias) ALIAS_TO_PROVIDER_KEY[entry.uiAlias.toLowerCase()] = canonical;
  for (const a of entry.aliases || []) {
    ALIAS_TO_PROVIDER_KEY[String(a).toLowerCase()] = canonical;
  }
}

function normalizeProviderKey(providerOrAlias) {
  const raw = String(providerOrAlias || "").trim().toLowerCase();
  return ALIAS_TO_PROVIDER_KEY[raw] || raw;
}

export function cleanTieredDisplayName(name, fallbackId = "") {
  const raw = String(name || "").trim();
  if (!raw) return fallbackId;
  return raw
    .replace(/\s*\((?:XHigh|High|Medium|Low|Minimal|None|Max|Thinking)\)\s*$/i, "")
    .replace(/\s+(?:XHigh|High|Medium|Low|Minimal|None|Max)(?=\s+Fast$)/i, "")
    .replace(/\s+(?:XHigh|High|Medium|Low|Minimal|None|Max)\s*$/i, "")
    .trim() || raw;
}

/**
 * Inspect a single model ID and return tier decomposition if it looks like a reasoning variant.
 */
export function parseTierVariantId(providerOrAlias, modelId, kind = null) {
  if (typeof modelId !== "string" || !modelId.trim()) return null;
  if (kind && kind !== "llm") return null;
  const id = modelId.trim();
  if (NON_LLM_ID_RE.test(id)) return null;

  const prov = normalizeProviderKey(providerOrAlias);
  const special = SINGLE_VARIANT_ALIASES[prov]?.[id.toLowerCase()];
  if (special) {
    return {
      baseId: special.baseId,
      tier: special.tier,
      isTieredAlias: false,
      alwaysCollapse: true,
      upstreamId: id,
      defaultName: special.defaultName || null,
    };
  }

  if (id.toLowerCase() === "gpt-oss-120b-medium") {
    return {
      baseId: "gpt-oss-120b",
      tier: "medium",
      isTieredAlias: false,
      alwaysCollapse: true,
      upstreamId: id,
      defaultName: "GPT-OSS 120B",
    };
  }

  const tieredMatch = id.match(TIERED_RE);
  if (tieredMatch) {
    return {
      baseId: tieredMatch[1],
      tier: tieredMatch[2] ? tieredMatch[2].toLowerCase() : null,
      isTieredAlias: true,
      alwaysCollapse: true,
      upstreamId: id,
      defaultName: null,
    };
  }

  const fastMatch = id.match(TIER_FAST_RE);
  if (fastMatch) {
    return {
      baseId: `${fastMatch[1]}-fast`,
      tier: fastMatch[2].toLowerCase(),
      isTieredAlias: false,
      alwaysCollapse: false,
      upstreamId: id,
      defaultName: null,
    };
  }

  const suffixMatch = id.match(TIER_SUFFIX_RE);
  if (suffixMatch) {
    return {
      baseId: suffixMatch[1],
      tier: suffixMatch[2].toLowerCase(),
      isTieredAlias: false,
      alwaysCollapse: false,
      upstreamId: id,
      defaultName: null,
    };
  }

  return null;
}

function getProviderTierMap(providerOrAlias) {
  const key = normalizeProviderKey(providerOrAlias);
  if (!liveTierRegistry.has(key)) {
    liveTierRegistry.set(key, new Map());
  }
  return liveTierRegistry.get(key);
}

/**
 * Collapse tiered reasoning variants in a model array ({ id, name, ... }[]) into
 * single canonical base models, and register their tier->upstream mappings for routing.
 */
export function collapseTieredModels(providerOrAlias, models = []) {
  if (!Array.isArray(models) || models.length === 0) return [];

  const prov = normalizeProviderKey(providerOrAlias);
  const rawIdsLower = new Set(
    models
      .map((m) => (typeof m === "string" ? m : m?.id))
      .filter(Boolean)
      .map((s) => s.toLowerCase())
  );

  // Pass 1: group candidate tier variants by baseId
  const groups = new Map(); // baseIdLower -> { baseId, items: [{ model, parsed }] }
  const parsedByIndex = models.map((item) => {
    const obj = typeof item === "string" ? { id: item, name: item } : item;
    if (!obj?.id) return { obj, parsed: null };
    const kind = obj.kind || obj.type || null;
    const parsed = parseTierVariantId(prov, obj.id, kind);
    if (parsed) {
      const bLower = parsed.baseId.toLowerCase();
      if (!groups.has(bLower)) {
        groups.set(bLower, { baseId: parsed.baseId, items: [] });
      }
      groups.get(bLower).items.push({ obj, parsed });
    }
    return { obj, parsed };
  });

  // Determine which baseIds qualify for collapsing:
  // - alwaysCollapse (e.g. -tiered, claude-opus-4-6-thinking, gpt-oss-120b-medium)
  // - baseId itself already exists in the list
  // - 2+ distinct tier variants share the same baseId
  const collapsibleBases = new Set();
  const providerTierMap = getProviderTierMap(prov);

  for (const [bLower, group] of groups.entries()) {
    const distinctTiers = new Set(group.items.map((x) => x.parsed.tier).filter(Boolean));
    const hasExplicitBase = rawIdsLower.has(bLower);
    const hasAlways = group.items.some((x) => x.parsed.alwaysCollapse);
    if (hasAlways || hasExplicitBase || distinctTiers.size >= 2) {
      collapsibleBases.add(bLower);

      // Build tier -> upstreamId map (prefer non `-tiered` variant over `-tiered` variant)
      const prev = providerTierMap.get(bLower);
      const tiers = { ...(prev?.tiers || {}) };
      let fallbackTieredId = prev?.fallbackTieredId || null;

      for (const { obj, parsed } of group.items) {
        const targetUpstream = obj.upstreamModelId || parsed.upstreamId || obj.id;
        if (parsed.tier) {
          if (!tiers[parsed.tier] || !parsed.isTieredAlias) {
            tiers[parsed.tier] = targetUpstream;
          }
        } else if (parsed.isTieredAlias) {
          fallbackTieredId = targetUpstream;
        } else if (!fallbackTieredId) {
          fallbackTieredId = targetUpstream;
        }
      }

      const levels = EFFORT_ORDER.filter((lvl) => Boolean(tiers[lvl]));
      const preferredDefaults = ["high", "medium", "low", "xhigh", "max", "minimal", "none"];
      let defaultUpstream = fallbackTieredId;
      for (const pref of preferredDefaults) {
        if (tiers[pref]) {
          defaultUpstream = tiers[pref];
          break;
        }
      }

      providerTierMap.set(bLower, {
        baseId: group.baseId,
        tiers,
        fallbackTieredId,
        defaultUpstream: defaultUpstream || group.baseId,
        levels,
      });
    }
  }

  // Pass 2: emit collapsed list preserving original order of first appearance
  const out = [];
  const emittedBases = new Set();

  for (const { obj, parsed } of parsedByIndex) {
    if (!obj?.id) continue;
    if (obj.hiddenFromCatalog === true) continue;

    const selfLower = obj.id.toLowerCase();

    // Explicit base row that also has collapsed variants
    if (collapsibleBases.has(selfLower)) {
      if (emittedBases.has(selfLower)) continue;
      emittedBases.add(selfLower);
      const meta = providerTierMap.get(selfLower);
      out.push({
        ...obj,
        name: cleanTieredDisplayName(obj.name, obj.id),
        ...(meta?.levels?.length >= 2 && !obj.thinking_levels ? { thinking_levels: meta.levels } : {}),
      });
      continue;
    }

    if (parsed && collapsibleBases.has(parsed.baseId.toLowerCase())) {
      const bLower = parsed.baseId.toLowerCase();
      if (emittedBases.has(bLower)) continue;
      emittedBases.add(bLower);

      const group = groups.get(bLower);
      const meta = providerTierMap.get(bLower);
      // Pick best representative item (one with a human displayName and maxTokens)
      const best =
        group.items.find((x) => x.obj.name && x.obj.name !== x.obj.id && !x.parsed.isTieredAlias)?.obj ||
        group.items.find((x) => x.obj.name && x.obj.name !== x.obj.id)?.obj ||
        obj;
      const rawName = parsed.defaultName || best.name || parsed.baseId;

      out.push({
        ...best,
        id: parsed.baseId,
        name: cleanTieredDisplayName(rawName, parsed.baseId),
        ...(meta?.levels?.length >= 2 ? { thinking_levels: meta.levels } : {}),
      });
      continue;
    }

    out.push({
      ...obj,
      ...(obj.name ? { name: cleanTieredDisplayName(obj.name, obj.id) } : {}),
    });
  }

  return out;
}

/**
 * Return dynamically-discovered thinking levels for a collapsed base model, if known.
 */
export function getCollapsedTierLevels(providerOrAlias, modelId) {
  if (!modelId) return null;
  const baseId = String(modelId).replace(/\([^()]+\)\s*$/, "").trim().toLowerCase();
  const map = liveTierRegistry.get(normalizeProviderKey(providerOrAlias));
  const entry = map?.get(baseId);
  return entry?.levels?.length ? entry.levels : null;
}

/**
 * Resolve a collapsed base model + optional requested effort level to its upstream variant ID.
 */
export function resolveCollapsedTierUpstream(providerOrAlias, baseId, requestedLevel = "") {
  if (!baseId) return null;
  const map = liveTierRegistry.get(normalizeProviderKey(providerOrAlias));
  const entry = map?.get(String(baseId).trim().toLowerCase());
  if (!entry) return null;

  const lvl = String(requestedLevel || "").trim().toLowerCase();
  if (lvl && EFFORT_SET.has(lvl) || lvl === "ultra") {
    const candidates = TIER_FALLBACK_CHAIN[lvl] || [lvl];
    for (const cand of candidates) {
      if (entry.tiers[cand]) {
        const up = entry.tiers[cand];
        return /\([^()]+\)\s*$/.test(up) ? up : `${up}(${cand})`;
      }
    }
    if (entry.fallbackTieredId) {
      const up = entry.fallbackTieredId;
      const normLvl = lvl === "ultra" ? "max" : lvl;
      return /\([^()]+\)\s*$/.test(up) ? up : `${up}(${normLvl})`;
    }
  }

  return entry.defaultUpstream || null;
}

/**
 * Canonicalize a model ID to its collapsed base ID (stripping `(level)` suffix and
 * collapsible tier suffixes) for access-control matching.
 */
export function canonicalizeAccessModelId(providerOrAlias, modelId) {
  if (typeof modelId !== "string" || !modelId) return "";
  const stripped = modelId.replace(/\([^()]+\)\s*$/, "").trim();
  const prov = normalizeProviderKey(providerOrAlias);
  const map = liveTierRegistry.get(prov);
  if (map?.has(stripped.toLowerCase())) {
    return stripped.toLowerCase();
  }
  const parsed = parseTierVariantId(prov, stripped);
  if (parsed) {
    if (parsed.alwaysCollapse || map?.has(parsed.baseId.toLowerCase())) {
      return parsed.baseId.toLowerCase();
    }
  }
  return stripped.toLowerCase();
}
