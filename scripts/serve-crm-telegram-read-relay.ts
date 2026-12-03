import { setDefaultResultOrder } from "node:dns";
import { setDefaultAutoSelectFamily } from "node:net";
import { createReadRelay, readRelayReady } from "../lib/crm-telegram-read-relay";

const port = Number(process.env.TELEGRAM_CRM_RELAY_PORT ?? 3199);
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || !readRelayReady()) {
  console.error("Telegram CRM read relay configuration is incomplete or unsafe.");
  process.exit(1);
}
setDefaultResultOrder("ipv4first");
setDefaultAutoSelectFamily(false);

const server = createReadRelay();
server.on("error", () => { console.error("Telegram CRM read relay could not bind."); process.exitCode = 1; });
// The deployment's TLS reverse proxy is responsible for publishing only the two
// approved endpoints. Never bind this application directly to a public address.
server.listen(port, "127.0.0.1", () => console.log("Telegram CRM read relay listening on loopback."));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    server.closeIdleConnections();
    setTimeout(() => { server.closeAllConnections(); }, 10_000).unref();
  });
}
