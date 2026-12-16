import { getProxyPoolById } from "@/models";

// Safely normalize any value into a trimmed string.
function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

// ─── Proxy pool rotation & cooldown state (in-memory, shared via globalThis) ─
const ROTATE_GLOBAL_KEY = "__9routerProxyRotateState";
const COOLDOWN_GLOBAL_KEY = "__9routerProxyCooldowns";
const RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000; // 5m cooldown on 429 / 403
const NETWORK_ERR_COOLDOWN_MS = 2 * 60 * 1000; // 2m cooldown on 5xx / timeout

function getRotateState() {
  if (!globalThis[ROTATE_GLOBAL_KEY]) {
    globalThis[ROTATE_GLOBAL_KEY] = new Map();
  }
  return globalThis[ROTATE_GLOBAL_KEY];
}

function getCooldownMap() {
  if (!globalThis[COOLDOWN_GLOBAL_KEY]) {
    globalThis[COOLDOWN_GLOBAL_KEY] = new Map();
  }
  return globalThis[COOLDOWN_GLOBAL_KEY];
}

function cooldownKey(providerId, poolId) {
  return `${providerId || "global"}::${poolId}`;
}

export function markProxyPoolCooldown(providerId, poolId, status = 429) {
  if (!poolId) return 0;
  const durationMs =
    status === 429 || status === 403 ? RATE_LIMIT_COOLDOWN_MS : NETWORK_ERR_COOLDOWN_MS;
  getCooldownMap().set(cooldownKey(providerId, poolId), Date.now() + durationMs);
  return durationMs;
}

export function clearProxyPoolCooldown(providerId, poolId) {
  if (!poolId) return;
  getCooldownMap().delete(cooldownKey(providerId, poolId));
}

export function getProxyPoolCooldownUntil(providerId, poolId) {
  if (!poolId) return 0;
  const key = cooldownKey(providerId, poolId);
  const until = getCooldownMap().get(key) || 0;
  if (until && until <= Date.now()) {
    getCooldownMap().delete(key);
    return 0;
  }
  return until;
}

/**
 * Pick one proxy pool ID from a list based on strategy, skipping pools
 * already tried in the current request (`excludePoolIds`) and temporarily
 * sidelining pools on 429/5xx cooldown.
 */
export function pickProxyPoolId(poolIds, strategy, providerId, excludePoolIds = null) {
  if (!poolIds || poolIds.length === 0) return null;

  const excluded = excludePoolIds instanceof Set ? excludePoolIds : new Set(excludePoolIds || []);
  const remaining = poolIds.filter((id) => !excluded.has(id));
  if (remaining.length === 0) return null;

  // Prefer pools not currently on cooldown
  const healthy = remaining.filter((id) => getProxyPoolCooldownUntil(providerId, id) === 0);
  let candidates = healthy;

  // If every remaining pool is on cooldown, pick the one whose cooldown expires soonest
  if (candidates.length === 0) {
    candidates = [...remaining].sort(
      (a, b) => getProxyPoolCooldownUntil(providerId, a) - getProxyPoolCooldownUntil(providerId, b)
    );
    return candidates[0];
  }

  if (candidates.length === 1) return candidates[0];

  if (strategy === "round-robin") {
    const rotateState = getRotateState();
    const state = rotateState.get(providerId) || { index: -1 };
    state.index = (state.index + 1) % candidates.length;
    rotateState.set(providerId, state);
    return candidates[state.index];
  }

  if (strategy === "random") {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  return candidates[0]; // "none" or unknown
}

/**
 * Normalize legacy proxy configuration.
 */
function normalizeLegacyProxy(providerSpecificData = {}) {
  const connectionProxyEnabled =
    providerSpecificData?.connectionProxyEnabled === true;

  const connectionProxyUrl = normalizeString(
    providerSpecificData?.connectionProxyUrl
  );

  const connectionNoProxy = normalizeString(
    providerSpecificData?.connectionNoProxy
  );

  return {
    connectionProxyEnabled,
    connectionProxyUrl,
    connectionNoProxy,
  };
}

/**
 * Resolve final proxy configuration.
 *
 * Priority:
 * 1. Proxy Pool
 * 2. Legacy Proxy
 * 3. No Proxy
 */
export async function resolveConnectionProxyConfig(
  providerSpecificData = {}
) {
  try {
    const proxyPoolIdRaw = normalizeString(
      providerSpecificData?.proxyPoolId
    );

    // "__none__" means explicitly disabled
    const proxyPoolId =
      proxyPoolIdRaw === "__none__" ? "" : proxyPoolIdRaw;

    const legacy = normalizeLegacyProxy(providerSpecificData);

    // A strict pool must keep its guarantee even when the pool itself is not
    // usable (inactive, or saved without a url). Otherwise the unusable-pool
    // path below reports strictProxy:false and the request silently leaves
    // over the direct IP — the leak strict mode exists to prevent (#4333).
    let poolStrictProxy = false;

    /**
     * -----------------------------
     * Proxy Pool Resolution
     * -----------------------------
     */
    if (proxyPoolId) {
      const proxyPool = await getProxyPoolById(proxyPoolId);

      const proxyUrl = normalizeString(proxyPool?.proxyUrl);
      const noProxy = normalizeString(proxyPool?.noProxy);

      const isValidPool =
        proxyPool &&
        proxyPool.isActive === true &&
        proxyUrl;

      poolStrictProxy = proxyPool?.strictProxy === true;

      if (isValidPool) {
        /**
         * Vercel/Cloudflare/Deno/Netlify relay proxies use base URL rewriting
         * instead of HTTP_PROXY environment variables.
         */
        if (proxyPool.type === "vercel" || proxyPool.type === "cloudflare" || proxyPool.type === "deno" || proxyPool.type === "netlify") {
          return {
            source: proxyPool.type,

            proxyPoolId,
            proxyPool,

            connectionProxyEnabled: false,
            connectionProxyUrl: "",
            connectionNoProxy: noProxy,

            strictProxy: proxyPool.strictProxy === true,

            vercelRelayUrl: proxyUrl, // Still mapped to vercelRelayUrl in the unified payload since they use the exact same header spec
          };
        }

        /**
         * Standard proxy pool
         */
        return {
          source: "pool",

          proxyPoolId,
          proxyPool,

          connectionProxyEnabled: true,
          connectionProxyUrl: proxyUrl,
          connectionNoProxy: noProxy,

          strictProxy: proxyPool.strictProxy === true,
        };
      }
    }

    /**
     * -----------------------------
     * Legacy Proxy Fallback
     * -----------------------------
     */
    if (
      legacy.connectionProxyEnabled &&
      legacy.connectionProxyUrl
    ) {
      return {
        source: "legacy",

        proxyPoolId: proxyPoolId || null,
        proxyPool: null,

        strictProxy: poolStrictProxy,

        ...legacy,
      };
    }

    /**
     * -----------------------------
     * No Proxy Config
     * -----------------------------
     */
    return {
      source: "none",

      proxyPoolId: proxyPoolId || null,
      proxyPool: null,

      strictProxy: poolStrictProxy,

      ...legacy,
    };
  } catch (error) {
    console.error(
      "[resolveConnectionProxyConfig] Failed to resolve proxy config:",
      error
    );

    return {
      source: "error",

      proxyPoolId: null,
      proxyPool: null,

      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: "",

      strictProxy: false,
    };
  }
}
