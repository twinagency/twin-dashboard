// Regression guard (G35): was KNOWN RED tests/known-red/W6-app-settings-plus5-push-unsaved-defaults.test.mts (fix-sweep), fixed in
// this PR (app/settings/actions.ts pushDefaultsToClones reads the SAVED template strictly: missing/unparseable refuses).
// TEST-CHANGE: ported from a mock.module fake client to the G35 fake PostgREST wire (tests/rules has no module-mocks rerun);
// the assertions (control pushes the saved money values; missing/unparseable row writes no built-in money values) are unchanged.
// Original finding S1: the push read the template through getCloneDefaults, which answers a missing or unparseable
// clone_defaults row with the BUILT-IN defaults, then wrote those money values onto existing clones nobody saved.
import "./G35-harness";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { adminCookieHeader, blockedFetches, inAction, startFakePostgrest } from "./G35-harness";
import { pushDefaultsToClones } from "../../app/settings/actions";
import { BUILTIN_CLONE_DEFAULTS } from "../../lib/clone-default-policy";
import { CLONE_DEFAULTS_KEY } from "../../app/settings/fields";

const CLONE = "55555555-5555-4555-8555-555555555555";
const MONEY = ["starting_credits", "credit_pack_size", "credit_pack_price_stars"] as const;

let fake: Awaited<ReturnType<typeof startFakePostgrest>>;
let cookie = "";
before(async () => { fake = await startFakePostgrest(); cookie = await adminCookieHeader(); });
after(async () => { await fake.close(); });

const seed = (value: string | null) => fake.seed({
  app_settings: value == null ? [] : [{ key: CLONE_DEFAULTS_KEY, value }],
  clones: [{ id: CLONE, name: "Fake Clone", starting_credits: 3, credit_pack_size: 5, credit_pack_price_stars: 500 }],
});
const updates = () => fake.writes("clones").filter((c) => c.method === "PATCH").map((c) => c.body as Record<string, unknown>);

test("control: a saved template is pushed with its own saved values", async () => {
  seed(JSON.stringify({ ...BUILTIN_CLONE_DEFAULTS, starting_credits: 7, credit_pack_size: 11, credit_pack_price_stars: 401 }));
  await inAction(cookie, () => pushDefaultsToClones([CLONE]));
  assert.equal(updates().length, 1);
  assert.deepEqual(MONEY.map((k) => updates()[0][k]), [7, 11, 401]);
  assert.deepEqual(blockedFetches, []);
});

for (const [label, value] of [["missing", null], ["unparseable", "{not json"]] as const) {
  test(`S1: push with a ${label} clone_defaults row writes no built-in money values onto existing clones`, async () => {
    seed(value);
    await inAction(cookie, () => pushDefaultsToClones([CLONE])).catch(() => {}); // refusing (throw) is an acceptable fix
    const written = updates().flatMap((u) => MONEY.filter((k) => k in u).map((k) => `${k}=${String(u[k])}`));
    assert.deepEqual(written, [], `push wrote unsaved built-in values: ${written.join(", ")}`);
    assert.deepEqual(MONEY.map((k) => fake.rows("clones")[0][k]), [3, 5, 500]);
  });
}
