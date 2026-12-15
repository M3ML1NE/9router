import { NextResponse } from "next/server";
import { getRequestDetails } from "@/lib/usageDb";
import { getPricingForModel } from "@/lib/db/repos/pricingRepo.js";
import { getProviderConnections } from "@/lib/db/repos/connectionsRepo.js";
import { calculateCostFromTokens } from "open-sse/providers/pricing.js";

export const dynamic = "force-dynamic";

/**
 * GET /api/usage/request-details
 * Query parameters: page, pageSize (1-100), provider, model, search, connectionId, apiKeyId, status, startDate, endDate
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    
    const pageRaw = parseInt(searchParams.get("page"));
    const page = Number.isNaN(pageRaw) ? 1 : pageRaw;
    const pageSizeRaw = parseInt(searchParams.get("pageSize"));
    const pageSize = Number.isNaN(pageSizeRaw) ? 20 : pageSizeRaw;
    const provider = searchParams.get("provider");
    const model = searchParams.get("model");
    const search = searchParams.get("search");
    const connectionId = searchParams.get("connectionId");
    const apiKeyId = searchParams.get("apiKeyId");
    const status = searchParams.get("status");
    const startDate = searchParams.get("startDate");
    const endDate = searchParams.get("endDate");
    
    if (page < 1) {
      return NextResponse.json(
        { error: "Page must be >= 1" },
        { status: 400 }
      );
    }
    
    if (pageSize < 1 || pageSize > 100) {
      return NextResponse.json(
        { error: "PageSize must be between 1 and 100" },
        { status: 400 }
      );
    }
    
    const filter = {
      page,
      pageSize
    };
    
    if (provider) filter.provider = provider;
    if (model) filter.model = model;
    if (search && search.trim()) filter.search = search.trim();
    if (connectionId) filter.connectionId = connectionId;
    if (apiKeyId) filter.apiKeyId = apiKeyId;
    if (status) filter.status = status;
    if (startDate) filter.startDate = startDate;
    if (endDate) filter.endDate = endDate;
    
    const [result, connections] = await Promise.all([
      getRequestDetails(filter),
      getProviderConnections().catch(() => []),
    ]);

    const connectionNameMap = new Map();
    for (const c of connections || []) {
      if (c?.id) connectionNameMap.set(c.id, c.name || c.email || c.id.slice(0, 8));
    }

    // By default return full unredacted request/response payloads for dashboard inspection.
    // Set REDACT_REQUEST_DETAILS=true in env to opt back into payload redaction.
    const shouldRedact = process.env.REDACT_REQUEST_DETAILS === "true";
    const pricingCache = new Map();
    const details = [];

    for (const raw of result.details || []) {
      const item = shouldRedact ? { ...raw } : { ...raw };
      if (shouldRedact) {
        for (const key of ["request", "providerRequest", "providerResponse", "response"]) {
          if (item[key] !== undefined) {
            item[key] = { redacted: true };
          }
        }
      }

      if (item.connectionId && !item.accountName) {
        item.accountName = connectionNameMap.get(item.connectionId) || null;
      }

      if (item.tokens && item.model) {
        const cacheKey = `${item.provider || ""}|${item.model}`;
        let pricing = pricingCache.get(cacheKey);
        if (pricing === undefined) {
          pricing = await getPricingForModel(item.provider, item.model).catch(() => null);
          pricingCache.set(cacheKey, pricing);
        }
        item.cost = pricing ? calculateCostFromTokens(item.tokens, pricing) : 0;
      } else {
        item.cost = 0;
      }

      const outTokens = item.tokens?.completion_tokens || item.tokens?.output_tokens || 0;
      const totalMs = item.latency?.total || 0;
      item.tps = outTokens > 0 && totalMs > 0 ? Math.round((outTokens / (totalMs / 1000)) * 10) / 10 : null;

      details.push(item);
    }

    return NextResponse.json(
      { ...result, details, serverTime: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[API] Failed to get request details:", error);
    return NextResponse.json(
      { error: "Failed to fetch request details" },
      { status: 500 }
    );
  }
}
