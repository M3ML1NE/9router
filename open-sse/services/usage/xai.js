/**
 * xAI (Grok) usage — OAuth (Grok Build / SuperGrok) and API-key connections.
 *
 * xAI publishes no per-account quota API for api.x.ai keys (console.x.ai needs a
 * browser session). An OAuth access token, however, is accepted by the same
 * billing endpoints the Grok CLI polls, so the live part reuses the grok-cli
 * handler: REST `billing?format=credits` + the gRPC-web weekly pool fallback.
 * That is the same signal OmniRoute's xai-oauth weekly quota reads (its PR #8471).
 *
 * Whatever the live call cannot answer (API-key connection, missing scope,
 * network) is filled in with self-tracked totals: tokens/requests this router
 * itself routed to the connection, summed from `usageHistory` since the start
 * of the current UTC month (OmniRoute `getXaiUsage` pattern). Those cover only
 * traffic through this router, so they are reported as unlimited — xAI
 * publishes no cap to compare them against.
 */

import { getGrokCliUsage } from "./grok-cli.js";

/** Start of the current UTC month — the window self-tracked totals cover. */
function monthStartIso(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/**
 * Tokens, requests and per-model usage this router routed to one connection
 * since the start of the current UTC month. Scoped by connectionId only: ids
 * are unique per connection, so a stored provider alias cannot hide rows.
 *
 * The DB layer is imported lazily — the CLI bundles open-sse without the web
 * app's `src/`, and a missing DB must degrade to zero totals, not throw.
 */
export async function getXaiLocalUsage(connectionId, now = new Date()) {
  if (!connectionId) return { tokens: 0, requests: 0, models: [] };
  try {
    const { getAdapter } = await import("../../../src/lib/db/driver.js");
    const db = await getAdapter();
    const since = monthStartIso(now);
    const totals = db.get(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(promptTokens), 0) + COALESCE(SUM(completionTokens), 0) AS tokens
         FROM usageHistory
        WHERE connectionId = ? AND timestamp >= ?`,
      [connectionId, since],
    );
    const rows = db.all(
      `SELECT model,
              COUNT(*) AS requests,
              COALESCE(SUM(promptTokens), 0) + COALESCE(SUM(completionTokens), 0) AS tokens
         FROM usageHistory
        WHERE connectionId = ? AND timestamp >= ?
        GROUP BY model
        ORDER BY tokens DESC`,
      [connectionId, since],
    );
    return {
      tokens: Math.max(0, Number(totals?.tokens) || 0),
      requests: Math.max(0, Number(totals?.requests) || 0),
      models: rows
        .map((r) => ({
          model: r.model || "unknown",
          tokens: Math.max(0, Number(r.tokens) || 0),
          requests: Math.max(0, Number(r.requests) || 0),
        }))
        .filter((m) => m.requests > 0),
    };
  } catch {
    return { tokens: 0, requests: 0, models: [] };
  }
}

/**
 * @param {object} ctx - usage.js handler ctx
 *   ({ authType, accessToken, providerSpecificData, connectionId, proxyOptions })
 */
export async function getXaiUsage(ctx = {}) {
  const { authType, accessToken, providerSpecificData, connectionId, proxyOptions } = ctx;
  const isOAuth = authType === "oauth";

  // Never surface the live handler's `message`: the dashboard hides the quota
  // table when it is set, and the usage route would treat it as an expired
  // token. Self-tracked rows below always render instead.
  const live = isOAuth && accessToken
    ? await getGrokCliUsage(accessToken, providerSpecificData, proxyOptions).catch(() => null)
    : null;
  const liveQuotas = live?.quotas && Object.keys(live.quotas).length > 0 ? live.quotas : null;

  const local = await getXaiLocalUsage(connectionId);

  const quotas = { ...(liveQuotas || {}) };

  // Self-tracked totals: `unlimited` rows render as "N used · Unlimited".
  quotas["Tokens (month, 9router)"] = {
    used: local.tokens,
    total: 0,
    remainingPercentage: 100,
    resetAt: null,
    unlimited: true,
  };
  quotas["Requests (month, 9router)"] = {
    used: local.requests,
    total: 0,
    remainingPercentage: 100,
    resetAt: null,
    unlimited: true,
  };

  // Per-model rows: which Grok models this connection actually spent tokens on.
  for (const m of local.models) {
    if (quotas[m.model]) continue;
    quotas[m.model] = {
      used: m.tokens,
      total: 0,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: true,
      description: `${m.requests} request${m.requests === 1 ? "" : "s"} this month`,
    };
  }

  return {
    plan: live?.plan || (isOAuth ? "Grok" : "xAI"),
    note: liveQuotas
      ? "Grok rows are xAI's own credit usage. Token/request rows count only traffic routed through this 9router instance this month."
      : "xAI exposes no quota API for this connection: only 9router-tracked token/request totals for this month are shown.",
    quotas,
    models: local.models,
  };
}
