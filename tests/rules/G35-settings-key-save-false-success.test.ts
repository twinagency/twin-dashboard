// Regression guard (G35): was KNOWN RED tests/known-red/W6-app-settings-plus5-key-save-false-success.test.mts (fix-sweep), fixed in
// this PR (app/settings/actions.ts saveApiKeys throws on an app_settings delete/upsert error).
// TEST-CHANGE: ported from a mock.module fake client to the G35 fake PostgREST wire (tests/rules has no module-mocks rerun);
// the assertions (control resolves + reaches the DB; a rejected save/clear rejects, same single write) are unchanged.
// Original finding S2: saveApiKeys never read `error` from the app_settings delete/upsert, so a rejected write resolved like a
// success: the operator believes a fleet key was rotated or cleared while the bot keeps the old one. No key values used.
import "./G35-harness";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { adminCookieHeader, blockedFetches, form, inAction, startFakePostgrest } from "./G35-harness";
import { saveApiKeys } from "../../app/settings/actions";

let fake: Awaited<ReturnType<typeof startFakePostgrest>>;
let cookie = "";
before(async () => { fake = await startFakePostgrest(); cookie = await adminCookieHeader(); });
after(async () => { await fake.close(); });

const writes = () => fake.writes("app_settings").map((c) => `${c.method === "DELETE" ? "delete" : "upsert"} ${c.method === "DELETE" ? c.query.get("key")?.replace(/^eq\./, "") : c.body?.key}`);

test("control: an accepted key write resolves and reaches the database", async () => {
  fake.seed({ app_settings: [] });
  await inAction(cookie, () => saveApiKeys(form({ openrouter_api_key: "placeholder-not-a-key" })));
  assert.deepEqual(writes(), ["upsert openrouter_api_key"]);
  assert.deepEqual(blockedFetches, []);
});

for (const [label, value, write] of [["save", "placeholder-not-a-key", "upsert"], ["clear", "__CLEAR__", "delete"]] as const) {
  test(`S2: a rejected key ${label} is reported, not resolved as success`, async () => {
    fake.seed({ app_settings: [] });
    fake.fail((c) => c.method !== "GET" && c.path === "/rest/v1/app_settings");
    await assert.rejects(inAction(cookie, () => saveApiKeys(form({ deepgram_api_key: value }))), `rejected ${write} must surface as an error`);
    assert.deepEqual(writes(), [`${write} deepgram_api_key`]);
    assert.deepEqual(blockedFetches, []);
  });
}
