import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { GET as roster } from "../app/api/v1/crm-telegram-roster/route";
import { GET as read } from "../app/api/v1/crm-telegram-read/route";
import { bridgeConfig } from "./crm-telegram-bridge";

// This listener deliberately imports and mounts only the two GET bridge handlers.
// It has no dashboard, worker, login, command or upload endpoints.
const handlers = new Map<string, (request: Request) => Promise<Response>>([
  ["/api/v1/crm-telegram-roster", roster],
  ["/api/v1/crm-telegram-read", read],
]);
const MAX_IN_FLIGHT = 8;
const NO_STORE = {
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

export function readRelayReady(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (!bridgeConfig(env) || !env.SUPABASE_SERVICE_KEY?.trim()) return false;
  if (env.TELEGRAM_CRM_WRITES_ENABLED !== undefined && env.TELEGRAM_CRM_WRITES_ENABLED !== "false") return false;
  if (env.TELEGRAM_CRM_WRITE_CAPABILITIES?.trim()) return false;
  try {
    const url = new URL(env.SUPABASE_URL ?? "");
    return url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function json(response: ServerResponse, status: number, data: object) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, NO_STORE);
  response.end(JSON.stringify(data));
}
function hasBody(req: IncomingMessage) {
  return req.headers["transfer-encoding"] !== undefined ||
    (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0");
}

export function createReadRelay() {
  let inFlight = 0;
  const server = createServer({ maxHeaderSize: 12_288, requestTimeout: 15_000, headersTimeout: 10_000, keepAliveTimeout: 5_000 }, async (req, res) => {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      json(res, 405, { error: "Method not allowed" });
      return;
    }
    if (hasBody(req)) { json(res, 400, { error: "Invalid request" }); return; }
    const path = req.url ?? "";
    if (path === "/healthz") {
      const ready = readRelayReady();
      json(res, ready ? 200 : 503, { ready });
      return;
    }
    const handler = handlers.get(path);
    if (!handler) { json(res, 404, { error: "Not found" }); return; }
    if (!readRelayReady()) { json(res, 503, { error: "Not available" }); return; }
    if ((req.headersDistinct.authorization?.length ?? 0) !== 1) {
      json(res, 401, { error: "Access denied" });
      return;
    }
    if (inFlight >= MAX_IN_FLIGHT) { json(res, 503, { error: "Temporarily unavailable" }); return; }
    inFlight++;
    try {
      // The host and path are fixed locally, not taken from caller-supplied Host
      // or forwarding headers. Only Authorization reaches the existing handler.
      const result = await handler(new Request("http://127.0.0.1" + path, {
        headers: { authorization: req.headers.authorization! },
      }));
      const body = await result.arrayBuffer();
      if (!res.destroyed && !res.writableEnded) {
        res.writeHead(result.status, NO_STORE);
        res.end(Buffer.from(body));
      }
    } catch {
      json(res, 503, { error: "Telegram data unavailable" });
    } finally {
      inFlight--;
    }
  });
  server.maxHeadersCount = 40;
  server.maxRequestsPerSocket = 50;
  return server;
}
