import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { bridgeConfig, CRM_TELEGRAM_AUDIENCE, scopedCreatorIds, verifyBridgeRequest } from "../lib/crm-telegram-bridge";

const AGENCY = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const FIRST = "33333333-3333-4333-8333-333333333333";
const SECOND = "44444444-4444-4444-8444-444444444444";
const now = 1800000000;
const config = bridgeConfig({
  TELEGRAM_CRM_BRIDGE_SECRET: "fixture-secret-not-used-in-production",
  TELEGRAM_CRM_BRIDGE_OWNER_ID: "owner-fixture",
  TELEGRAM_CRM_BRIDGE_AGENCY_ID: AGENCY,
});
assert(config);
const claims = {
  iss: "twin-crm", aud: CRM_TELEGRAM_AUDIENCE, sub: config.ownerId,
  agency_id: AGENCY, creator_ids: [FIRST, SECOND], iat: now, exp: now + 30,
};
function header(overrides: Record<string, unknown> = {}, secret = config!.secret) {
  const payload = Buffer.from(JSON.stringify({ ...claims, ...overrides })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload, "ascii").digest("base64url");
  return `Bearer ${payload}.${signature}`;
}
const accepted = verifyBridgeRequest(header(), config, now);
assert(accepted);
assert.deepEqual(scopedCreatorIds(accepted, [FIRST, OTHER]), [FIRST]);
assert.deepEqual(scopedCreatorIds(accepted, []), []);
for (const bad of [
  null, "Bearer malformed", header({}, "wrong-key"), header({ sub: "other" }),
  header({ agency_id: OTHER }), header({ aud: "wrong" }), header({ iss: "other" }),
  header({ creator_ids: [FIRST, FIRST] }), header({ creator_ids: ["bad"] }),
  header({ iat: now+10, exp: now+40 }), header({ iat: now-40, exp: now-10 }),
  header({ exp: now+100 }), header({ creator_ids: [null] }),
]) assert.equal(verifyBridgeRequest(bad, config, now), null);
assert.equal(bridgeConfig({}), null);
assert.equal(bridgeConfig({ TELEGRAM_CRM_BRIDGE_SECRET: "short", TELEGRAM_CRM_BRIDGE_OWNER_ID: "owner-fixture", TELEGRAM_CRM_BRIDGE_AGENCY_ID: AGENCY }), null);
console.log("Telegram bridge: owner, agency, audience, expiry and assignment intersection checks passed");

async function checkRoute() {
  Object.assign(process.env, {
    TELEGRAM_CRM_BRIDGE_SECRET: config!.secret,
    TELEGRAM_CRM_BRIDGE_OWNER_ID: config!.ownerId,
    TELEGRAM_CRM_BRIDGE_AGENCY_ID: AGENCY,
    SUPABASE_URL: "https://telegram-fixture.supabase.co",
    SUPABASE_SERVICE_KEY: "fixture-key",
  });
  const originalFetch = globalThis.fetch;
  let assigned = [FIRST, OTHER];
  let agencyActive = true;
  let calls = 0;
  let cloneReads = 0;
  globalThis.fetch = async (input) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.hostname, "telegram-fixture.supabase.co");
    let body: unknown;
    if (url.pathname.endsWith("/partner_agencies")) {
      assert.equal(url.searchParams.get("id"), "eq." + AGENCY);
      assert.equal(url.searchParams.get("active"), "eq.true");
      body = agencyActive ? { id: AGENCY, name: "Fixture agency" } : null;
    } else if (url.pathname.endsWith("/agency_creators")) {
      assert.equal(url.searchParams.get("agency_id"), "eq." + AGENCY);
      body = assigned.map(clone_id => ({ clone_id }));
    } else if (url.pathname.endsWith("/clones")) {
      cloneReads++;
      assert.equal(url.searchParams.get("id"), "in.(" + FIRST + ")");
      assert(!url.searchParams.get("select")?.includes("bot_token"));
      assert(url.searchParams.getAll("bot_token").length > 0);
      body = [{ id: FIRST, name: "Fixture creator", status: "active", engine: "v2", business_username: "private-fixture" }];
    } else throw new Error("Unexpected fixture query");
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const { GET } = await import("../app/api/v1/crm-telegram-roster/route");
    const request = (authorization?: string) => new Request("https://telegram.test/api/v1/crm-telegram-roster", {
      headers: authorization ? { Authorization: authorization } : undefined,
    });
    assert.equal((await GET(request())).status, 401);
    assert.equal(calls, 0);
    const issued = Math.floor(Date.now() / 1000);
    const liveHeader = header({ iat: issued, exp: issued + 30 });
    const response = await GET(request(liveHeader));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { agency_id: AGENCY, creators: [{
      id: FIRST, name: "Fixture creator", status: "active", engine: "v2",
      bot_configured: true, business_configured: true,
    }] });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assigned = [OTHER];
    const revokedCreator = await GET(request(liveHeader));
    assert.deepEqual(await revokedCreator.json(), { agency_id: AGENCY, creators: [] });
    assert.equal(cloneReads, 1);
    agencyActive = false;
    assert.equal((await GET(request(liveHeader))).status, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log("Telegram roster route: scoped provider queries, redaction and revocation passed");
}
checkRoute().catch(error => { console.error(error); process.exitCode = 1; });
