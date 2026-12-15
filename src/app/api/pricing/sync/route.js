import { NextResponse } from "next/server";
import { syncMarketPricing, loadCachedMarketPricing } from "@/lib/pricing/marketSync.js";
import { recalculateUsageCosts } from "@/lib/db/repos/usageRepo.js";

export const dynamic = "force-dynamic";

/**
 * GET /api/pricing/sync
 * Returns current market pricing sync metadata (sources, counts, last updated).
 */
export async function GET() {
  try {
    const meta = loadCachedMarketPricing();
    return NextResponse.json(meta);
  } catch (error) {
    console.error("Error reading market pricing status:", error);
    return NextResponse.json({ error: "Failed to read market pricing status" }, { status: 500 });
  }
}

/**
 * POST /api/pricing/sync
 * Fetches fresh market prices from OpenRouter, models.dev, and LiteLLM,
 * and optionally recalculates $0.00 (or all) historical usage rows.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const recalculate = body?.recalculate !== false;
    const onlyZero = body?.recalculateAll !== true;

    const syncResult = await syncMarketPricing({ force: true });
    let recalcResult = null;
    if (recalculate) {
      recalcResult = await recalculateUsageCosts({ onlyZero });
    }

    return NextResponse.json({
      success: true,
      sync: syncResult,
      recalculated: recalcResult,
    });
  } catch (error) {
    console.error("Error syncing market pricing:", error);
    return NextResponse.json({ error: error.message || "Failed to sync market pricing" }, { status: 500 });
  }
}
