import { NextResponse } from "next/server";
import {
  getVlessBridgeStatus,
  importOrUpdateVlessSubscription,
  reloadXrayBridge,
  removeVlessSubscription,
} from "@/lib/proxy/xrayBridge.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const status = getVlessBridgeStatus();
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[API] GET /api/proxy-pools/vless-subscriptions error:", error);
    return NextResponse.json({ error: error?.message || "Failed to load VLESS subscriptions" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "import");

    if (action === "restart") {
      const bridge = await reloadXrayBridge();
      return NextResponse.json({ success: true, bridge, status: getVlessBridgeStatus() });
    }

    if (action === "delete") {
      if (!body?.subscriptionId) {
        return NextResponse.json({ error: "subscriptionId is required" }, { status: 400 });
      }
      const result = await removeVlessSubscription(body.subscriptionId);
      return NextResponse.json({ success: true, ...result, status: getVlessBridgeStatus() });
    }

    if (action === "sync") {
      if (!body?.subscriptionId) {
        return NextResponse.json({ error: "subscriptionId is required" }, { status: 400 });
      }
      const result = await importOrUpdateVlessSubscription({
        subscriptionId: body.subscriptionId,
        name: body.name,
        url: body.url,
        createAutoPool: body.createAutoPool,
        createIndividualPools: body.createIndividualPools,
      });
      return NextResponse.json({ success: true, ...result, status: getVlessBridgeStatus() });
    }

    // Default: import new or update subscription
    const result = await importOrUpdateVlessSubscription({
      subscriptionId: body.subscriptionId || null,
      name: body.name || "",
      url: body.url || "",
      rawLinks: body.rawLinks || "",
      createAutoPool: body.createAutoPool !== false,
      createIndividualPools: body.createIndividualPools !== false,
    });
    return NextResponse.json({ success: true, ...result, status: getVlessBridgeStatus() }, { status: 201 });
  } catch (error) {
    console.error("[API] POST /api/proxy-pools/vless-subscriptions error:", error);
    return NextResponse.json({ error: error?.message || "Subscription import failed" }, { status: 400 });
  }
}
