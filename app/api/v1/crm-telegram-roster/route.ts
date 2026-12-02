import { NextResponse } from "next/server";
import { agencyIdentityById } from "@/lib/agency-identity";
import { bridgeConfig, scopedCreatorIds, verifyBridgeRequest } from "@/lib/crm-telegram-bridge";
import { serviceClient } from "@/lib/supabase-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const config = bridgeConfig(process.env);
  if (!config) return NextResponse.json({ error: "Not available" }, { status: 503, headers });
  const claims = verifyBridgeRequest(request.headers.get("authorization"), config);
  if (!claims) return NextResponse.json({ error: "Access denied" }, { status: 401, headers });

  try {
    const agency = await agencyIdentityById(claims.agency_id);
    if (!agency) return NextResponse.json({ error: "Access denied" }, { status: 403, headers });
    const ids = scopedCreatorIds(claims, agency.cloneIds);
    if (!ids.length) return NextResponse.json({ agency_id: agency.id, creators: [] }, { headers });

    // Configured Telegram creators only. Filter credentials in the database;
    // bot_token is never selected or returned.
    const { data, error } = await serviceClient().from("clones")
      .select("id,name,status,engine,business_username")
      .in("id", ids).not("bot_token", "is", null).neq("bot_token", "")
      .order("name");
    if (error || !data) return NextResponse.json({ error: "Creator data unavailable" }, { status: 503, headers });

    const allowed = new Set(ids);
    if (data.some(row => !allowed.has(row.id))) {
      return NextResponse.json({ error: "Creator scope unavailable" }, { status: 503, headers });
    }
    return NextResponse.json({
      agency_id: agency.id,
      creators: data.map(row => ({
        id: row.id,
        name: row.name,
        status: row.status,
        engine: row.engine,
        bot_configured: true,
        business_configured: Boolean(row.business_username),
      })),
    }, { headers });
  } catch {
    return NextResponse.json({ error: "Creator data unavailable" }, { status: 503, headers });
  }
}
