import type { BridgeClaims } from "./crm-telegram-bridge";

export const CRM_TELEGRAM_READ_AUDIENCE = "twin-telegram-crm-read-v1";
export const READ_VIEWS = ["fans", "history", "vault", "settings", "earnings", "payouts", "flows", "business", "activity", "onboarding", "bundle_items"] as const;
export type ReadView = typeof READ_VIEWS[number];
export type ReadSpec = {
  view: ReadView;
  clone_id: string;
  page: number;
  search: string;
  fan_id: string | null;
  before: string | null;
  days: 7 | 30 | 90;
  media: "photo" | "video" | "bundle";
  resource_id?: string | null;
};
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEYS = ["view", "clone_id", "page", "search", "fan_id", "before", "days", "media"];

export function readSpecOf(claims: BridgeClaims): ReadSpec | null {
  if (!claims.read || typeof claims.read !== "object" || Array.isArray(claims.read)) return null;
  const r = claims.read as Partial<ReadSpec>;
  if (!KEYS.every(key=>Object.hasOwn(r,key)) || Object.keys(r).some(key => ![...KEYS,"resource_id"].includes(key))) return null;
  if (
    !READ_VIEWS.includes(r.view as ReadView) ||
    typeof r.clone_id !== "string" || !ID.test(r.clone_id) || !claims.creator_ids.includes(r.clone_id) ||
    typeof r.page !== "number" || !Number.isInteger(r.page) || r.page < 0 || r.page > 1000 ||
    typeof r.search !== "string" || r.search.length > 80 ||
    (r.fan_id !== null && (typeof r.fan_id !== "string" || !/^\d{1,16}$/.test(r.fan_id) || !Number.isSafeInteger(Number(r.fan_id)) || Number(r.fan_id) <= 0)) ||
    (r.before !== null && (typeof r.before !== "string" || r.before.length > 800)) ||
    ![7, 30, 90].includes(r.days as number) || !["photo", "video", "bundle"].includes(r.media as string)
  ) return null;
  if (r.view === "bundle_items") {
    if (typeof r.resource_id !== "string" || !ID.test(r.resource_id)) return null;
  } else if (r.resource_id != null) return null;
  if (r.view === "history" && r.fan_id === null) return null;
  if (r.view !== "history" && (r.fan_id !== null || r.before !== null)) return null;
  if (r.view !== "fans" && r.search !== "") return null;
  if (!["fans", "vault", "payouts", "activity", "bundle_items"].includes(r.view as string) && r.page !== 0) return null;
  return r as ReadSpec;
}
