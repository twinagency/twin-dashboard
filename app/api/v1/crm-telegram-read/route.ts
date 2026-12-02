import { NextResponse } from "next/server";
import { bridgeConfig, verifyBridgeRequest } from "@/lib/crm-telegram-bridge";
import { CRM_TELEGRAM_READ_AUDIENCE, readSpecOf } from "@/lib/crm-telegram-read-model";
import { agencyIdentityById } from "@/lib/agency-identity";
import { readTelegramWorkspace, WorkspaceReadError } from "@/lib/crm-telegram-reads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const config = bridgeConfig(process.env);
  if (!config) return NextResponse.json({ error: "Not available" }, { status: 503, headers });
  const claims = verifyBridgeRequest(request.headers.get("authorization"), config, undefined, CRM_TELEGRAM_READ_AUDIENCE);
  if (!claims) return NextResponse.json({ error: "Access denied" }, { status: 401, headers });
  const spec = readSpecOf(claims);
  if (!spec) return NextResponse.json({ error: "Invalid workspace request" }, { status: 400, headers });
  try {
    const agency = await agencyIdentityById(claims.agency_id);
    if (!agency || !agency.cloneIds.includes(spec.clone_id)) {
      return NextResponse.json({ error: "Creator access denied" }, { status: 403, headers });
    }
    const data = await readTelegramWorkspace(agency, spec);
    return NextResponse.json({ agency_id: agency.id, clone_id: spec.clone_id, view: spec.view, data }, { headers });
  } catch (error) {
    const status = error instanceof WorkspaceReadError ? error.status : 503;
    return NextResponse.json({ error: status === 404 ? "Resource not found" : status === 400 ? "Invalid request" : "Telegram data unavailable" }, { status, headers });
  }
}
