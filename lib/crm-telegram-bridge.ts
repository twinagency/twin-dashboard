import { createHmac, timingSafeEqual } from "node:crypto";

export const CRM_TELEGRAM_AUDIENCE = "twin-telegram-crm-roster-v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type BridgeClaims = {
  iss: "twin-crm";
  aud: typeof CRM_TELEGRAM_AUDIENCE | "twin-telegram-crm-read-v1" | "twin-telegram-crm-command-v1";
  read?: unknown;
  write?: unknown;
  sub: string;
  agency_id: string;
  creator_ids: string[];
  iat: number;
  exp: number;
};

export type BridgeConfig = {
  secret: string;
  ownerId: string;
  agencyId: string;
};

export function bridgeConfig(env: Readonly<Record<string, string | undefined>>): BridgeConfig | null {
  const secret = env.TELEGRAM_CRM_BRIDGE_SECRET ?? "";
  const ownerId = env.TELEGRAM_CRM_BRIDGE_OWNER_ID ?? "";
  const agencyId = env.TELEGRAM_CRM_BRIDGE_AGENCY_ID ?? "";
  if (Buffer.byteLength(secret) < 32 || !ownerId || ownerId.length > 128 || !UUID.test(agencyId)) return null;
  return { secret, ownerId, agencyId };
}

export function verifyBridgeRequest(
  header: string | null,
  config: BridgeConfig,
  now = Math.floor(Date.now() / 1000),
  audience: BridgeClaims["aud"] = CRM_TELEGRAM_AUDIENCE,
): BridgeClaims | null {
  if (!header?.startsWith("Bearer ") || header.length > 8192) return null;
  const parts = header.slice(7).split(".");
  if (parts.length !== 2 || parts.some(part => !BASE64URL.test(part))) return null;
  const [payload, signature] = parts;
  const actual = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", config.secret).update(payload, "ascii").digest();
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  if (actual.toString("base64url") !== signature) return null;

  let claims: unknown;
  try {
    const decoded = Buffer.from(payload, "base64url");
    if (decoded.toString("base64url") !== payload) return null;
    claims = JSON.parse(decoded.toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
  const c = claims as Partial<BridgeClaims>;
  if (
    c.iss !== "twin-crm" || c.aud !== audience ||
    (audience !== "twin-telegram-crm-read-v1" && c.read !== undefined) ||
    (audience !== "twin-telegram-crm-command-v1" && c.write !== undefined) ||
    c.sub !== config.ownerId || c.agency_id !== config.agencyId ||
    !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) ||
    typeof c.iat !== "number" || typeof c.exp !== "number" ||
    c.iat > now + 5 || c.exp <= now || c.exp - c.iat !== 30 ||
    !Array.isArray(c.creator_ids) || c.creator_ids.length > 100 ||
    c.creator_ids.some(id => typeof id !== "string" || !UUID.test(id)) ||
    new Set(c.creator_ids).size !== c.creator_ids.length
  ) return null;
  return c as BridgeClaims;
}

export function scopedCreatorIds(claims: BridgeClaims, assigned: readonly string[]): string[] {
  const current = new Set(assigned);
  return claims.creator_ids.filter(id => current.has(id)).sort();
}
