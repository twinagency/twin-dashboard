# Isolated T.Agency Telegram CRM read relay

This is an alternative release path for when the currently running Telegram dashboard's exact source cannot be recovered. It uses the existing ticket-authenticated roster and read workspace handlers without replacing the dashboard, bots, workers, or database, and without exposing the legacy dashboard routes.

## Runtime

Node 22. Build on the development volume with `bash scripts/build-crm-telegram-read-relay.sh NEW_OUTPUT_DIR`. The output directory contains a bundled application and its own exactly locked minimal runtime dependencies. Run `node serve.cjs` in that directory under an unprivileged service account with a protected environment file or managed secret-store injection. It always binds to 127.0.0.1 (default port 3199); a separately authorized TLS gateway must publish only the two exact GET routes to the CRM origin. Keep the existing provider deployment and its workers intact.

Required server-side configuration:
- `TELEGRAM_CRM_BRIDGE_SECRET`: independently generated high-entropy shared secret, supplied securely to the relay and CRM relay. Never commit or print.
- `TELEGRAM_CRM_BRIDGE_OWNER_ID` and `TELEGRAM_CRM_BRIDGE_AGENCY_ID`: separately verified immutable destination and source IDs. The live source association is verified on each signed request.
- `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`: approved, server-only data access from the source provider operator. Keep restricted to the service account/environment.
- Existing authorized read-only V2 history endpoint settings for merged Telegram history, if required for the actual deployed engine.
- `TELEGRAM_CRM_WRITES_ENABLED=false`, and unset `TELEGRAM_CRM_WRITE_CAPABILITIES`. The service refuses unsafe write configuration and cannot serve the write endpoints even if a reverse proxy is misconfigured.

`/healthz` on loopback checks configuration presence, not external dependency health. Only publish `/api/v1/crm-telegram-roster` and `/api/v1/crm-telegram-read` on the dedicated HTTPS virtual host, not `/healthz` or all other paths. The relay accepts signed, 30-second owner- and agency-scoped tickets only, and checks live creator assignments on every request. Keep authorization headers and signed URLs out of access logs. Do not use production data for fixture tests.

## Release gates

1. Source operator approves and provisions the restricted relay service, environment, TLS route and access policy; confirm storage/headroom with the AWS migration owner before touching the shared live host.
2. Test current source schema, exact assigned active creator IDs and live read parity using approved scoped read-only probes. No write or credential changes.
3. CRM host operator configures the relay origin and matching secret through its normal protected host administration channel. Deploy the tested CRM candidate through its normal pipeline.
4. With writes disabled, use the tested host-only CRM entitlement CLI to preflight then enable exactly the agreed creator grants on the existing T.Agency account. Verify the browser, non-T.Agency denial, creator selection, live history and each eligible view; preserve immediate revocation.
5. Any command/upload capability requires separate parity and permission review; this read relay cannot perform mutations. No change to the source dashboard deployment or automation workers is needed for read-only activation.

## Tests

`node_modules/.bin/tsx scripts/check-crm-telegram-read.ts --relay` exercises real HTTP routing against mocked source data and all eleven read views. It tests authorization, roster scoping, no-store, denied write routes, readiness failure under write configuration, unassigned creator denial, V2 partial history and field projection. The original direct route fixtures and bridge tests are retained.
