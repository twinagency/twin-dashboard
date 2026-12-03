import type { AgencyIdentity } from "./agency-identity";
import { withDashboardAccess } from "./dashboard-access";
import { supabaseAdmin } from "./supabase";
import { serviceClient } from "./supabase-service";
import { selectAllRowsParallel } from "./select-all";
import { fanKey, fanMatches, sortFans, isStoredFan, inboxCursor, parseInboxCursor, type InboxClone, type InboxFan, type InboxMessage } from "./live-telegram-model";
import { loadTelegramHistory, loadV2Fans } from "./live-telegram";
import { dedupeStarRows } from "./star-dedupe";
import { rollupRevenueLedger, type RevenueLedgerRow } from "./revenue-ledger";
import { getViewerTermsFor } from "./platform-cut";
import { payoutSnapshot } from "./payouts/server";
import { payoutBrand } from "./payouts/model";
import { campaignStepsOf } from "./drip";
import { cloneBotToken } from "./clone-credentials";
import { tgCall } from "./telegram-raw";
import type { ReadSpec } from "./crm-telegram-read-model";

const PAGE = 40;
const UUID = /^[0-9a-f-]{36}$/i;
export class WorkspaceReadError extends Error {
  constructor(public status: number) { super("Workspace read unavailable"); }
}
type Clone = InboxClone & { status: string; business_username: string | null };
type Row = Record<string, any>;
const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const num = (value: unknown): number | null => value == null || !Number.isFinite(Number(value)) ? null : Number(value);
const flag = (value: unknown) => value === true;

function fanSummary(fan: InboxFan) {
  return {
    telegram_id: String(fan.telegram_id), name: text(fan.stated_name) || text(fan.name),
    username: text(fan.username), last_message_at: text(fan.last_message_received),
    first_seen_at: text(fan.first_seen_at), net_stars: fan._virtual ? null : num(fan.total_spent_stars),
    purchases: fan._virtual ? null : num(fan.purchase_count), messages: num(fan.total_messages_sent),
    active: flag(fan.is_active), paused: flag(fan.paused), blocked: flag(fan.blocked),
    virtual: flag(fan._virtual), spend_tier: text(fan.spend_tier), subscription_status: text(fan.subscription_status),
  };
}
const FAN_FIELDS = "id,clone_id,telegram_id,name,stated_name,username,last_message_received,first_seen_at,total_spent_stars,purchase_count,total_messages_sent,is_active,paused,blocked,spend_tier,subscription_status";

async function fans(clone: Clone, spec: ReadSpec) {
  const [legacy, current] = await Promise.all([
    selectAllRowsParallel<InboxFan>(() => supabaseAdmin.from("users").select(FAN_FIELDS).eq("clone_id", clone.id).order("id"), { maxRows: 20000, label: "CRM Telegram fans" }),
    loadV2Fans([clone], clone.id),
  ]);
  if (legacy.truncated && legacy.rows.length === 0 && (current.unavailable.length || clone.engine !== "v2")) throw new WorkspaceReadError(503);
  const merged = new Map(legacy.rows.map(fan => [fanKey(fan), fan]));
  for (const fan of current.fans) merged.set(fanKey(fan), fan);
  const filtered = sortFans([...merged.values()].filter(fan => fanMatches({ ...fan, business_connection_id: null }, "all", spec.search, new Date(Date.now() - 7*86400000).toISOString())), "last_message_received", false);
  const start = spec.page * PAGE;
  return { items: filtered.slice(start, start + PAGE).map(fanSummary), total: filtered.length, page: spec.page, page_size: PAGE, has_more: filtered.length > start + PAGE, partial: legacy.truncated || current.unavailable.length > 0 };
}

async function selectedFan(clone: Clone, telegramId: string) {
  const stored = await supabaseAdmin.from("users").select(FAN_FIELDS).eq("clone_id", clone.id).eq("telegram_id", Number(telegramId)).maybeSingle();
  if (stored.error) throw new WorkspaceReadError(503);
  if (clone.engine === "v2") {
    const current = await loadV2Fans([clone], clone.id);
    if (current.unavailable.length && !stored.data) throw new WorkspaceReadError(503);
    const found = current.fans.find(fan => String(fan.telegram_id) === telegramId);
    if (found) return found;
  }
  if (stored.data) return stored.data as InboxFan;
  throw new WorkspaceReadError(404);
}

function mediaPath(row: Row): string | null {
  return text(row.storage_path) || text((Array.isArray(row.photo_bundle_items) ? [...row.photo_bundle_items].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))[0] : null)?.storage_path);
}
async function previewUrls(paths: (string | null)[]) {
  const unique = [...new Set(paths.filter((value): value is string => !!value))];
  if (!unique.length) return new Map<string, string>();
  // The existing agency storage transport rechecks ownership of every path.
  const { data, error } = await supabaseAdmin.storage.from("media").createSignedUrls(unique, 120);
  if (error || !data) return new Map<string, string>();
  const origin = new URL(process.env.SUPABASE_URL!).origin;
  const urls = new Map<string, string>();
  for (const row of data) {
    if (!row.path || !row.signedUrl || !unique.includes(row.path)) continue;
    try {
      const url = new URL(row.signedUrl);
      if (url.protocol === "https:" && url.origin === origin && url.pathname.startsWith("/storage/v1/object/sign/media/")) urls.set(row.path, url.toString());
    } catch { /* unrecognized preview is omitted */ }
  }
  return urls;
}

type PurchaseRow = RevenueLedgerRow & { id: string; kind: string | null; paid_at: string };
async function fanContext(clone: Clone, selected: InboxFan) {
  const stored = isStoredFan(selected.id);
  const ledgerQuery = () => {
    const query = supabaseAdmin.from("star_transactions")
      .select("id,clone_id,telegram_id,kind,amount_stars,paid_at,invoice_payload")
      .eq("clone_id", clone.id);
    return (stored
      ? query.or(`user_id.eq.${selected.id},telegram_id.eq.${selected.telegram_id}`)
      : query.eq("telegram_id", selected.telegram_id)).order("paid_at", {ascending:false}).order("id");
  };
  const [ledger, profile] = await Promise.all([
    selectAllRowsParallel<PurchaseRow>(ledgerQuery, {maxRows:5000,label:"CRM Telegram fan purchases"}),
    stored ? supabaseAdmin.from("fan_profiles").select("summary").eq("user_id", selected.id).maybeSingle() : Promise.resolve({data:null,error:null}),
  ]);
  const rollup = rollupRevenueLedger(dedupeStarRows(ledger.rows));
  return {
    purchase_history: rollup.rows.slice(0,100).map(row=>({
      id:String(row.id), at:row.paid_at, kind:text(row.kind), net_stars:row.stars, adjustment:row.adjustment,
    })),
    purchase_history_more: ledger.truncated || rollup.rows.length > 100,
    purchase_history_partial: ledger.truncated,
    conversation_summary: profile.error ? null : text(profile.data?.summary),
    summary_unavailable: Boolean(profile.error),
  };
}

async function history(clone: Clone, spec: ReadSpec) {
  if (spec.before && !parseInboxCursor(spec.before)) throw new WorkspaceReadError(400);
  const selected = await selectedFan(clone, spec.fan_id!);
  const [page, context] = await Promise.all([
    loadTelegramHistory(clone, Number(spec.fan_id), { before: spec.before || undefined }),
    spec.before ? Promise.resolve(null) : fanContext(clone, selected),
  ]);
  const rows: InboxMessage[] = page.rows;
  const media = new Map<string, { kind: string; path: string | null }>();
  for (const [kind, table, columns] of [
    ["photo", "photos", "id,storage_path"],
    ["video", "videos", "id,storage_path"],
    ["bundle", "photo_bundles", "id,photo_bundle_items(storage_path,sort_order)"],
  ]) {
    const ids = [...new Set(rows.filter(row => row.meta?.type === kind && typeof row.meta.media_id === "string" && UUID.test(row.meta.media_id)).map(row => row.meta.media_id))];
    if (!ids.length) continue;
    const result = await supabaseAdmin.from(table).select(columns).eq("clone_id", clone.id).in("id", ids);
    if (!result.error) for (const row of (result.data ?? []) as unknown as Row[]) media.set(String(row.id), { kind, path: mediaPath(row) });
  }
  const urls = await previewUrls([...media.values()].map(row => row.path));
  return {
    fan: fanSummary(selected), partial: page.unavailable, has_more: page.hasMore,
    ...(context ?? {}),
    before: page.rows.length ? inboxCursor(page.rows[0]) : null,
    items: rows.map(row => {
      const attachment = typeof row.meta?.media_id === "string" ? media.get(row.meta.media_id) : undefined;
      return { id: String(row.id), source: row.source ?? "v1", at: row.created_at, role: row.role, text: String(row.content ?? ""), delivery: text(row.delivery),
        media_type: attachment?.kind ?? null, preview_url: attachment?.path ? urls.get(attachment.path) ?? null : null };
    }),
  };
}

async function vault(clone: Clone, spec: ReadSpec) {
  const kind = spec.media;
  const table = kind === "photo" ? "photos" : kind === "video" ? "videos" : "photo_bundles";
  const columns = kind === "bundle" ? "id,name,caption,star_price,created_at,photo_bundle_items(id,storage_path,sort_order)" :
    kind === "photo" ? "id,image_name,caption,star_value,is_free,created_at,storage_path" : "id,caption,star_value,is_free,created_at,storage_path";
  const start = spec.page * PAGE;
  const result = await supabaseAdmin.from(table).select(columns).eq("clone_id", clone.id).order("created_at", { ascending: false }).order("id").range(start, start + PAGE);
  if (result.error) throw new WorkspaceReadError(503);
  const rows = (result.data ?? []) as unknown as Row[];
  const visible = rows.slice(0, PAGE);
  const urls = await previewUrls(visible.map(mediaPath));
  return { items: visible.map(row => {
    const path = mediaPath(row);
    return { id: String(row.id), kind, name: text(row.image_name) || text(row.name) || text(row.caption) || (kind === "photo" ? "Photo" : kind === "video" ? "Video" : "Bundle"),
      caption: text(row.caption), price_stars: num(kind === "bundle" ? row.star_price : row.star_value),
      is_free: kind !== "bundle" && flag(row.is_free), created_at: text(row.created_at),
      preview_url: path ? urls.get(path) ?? null : null,
      item_count: kind === "bundle" && Array.isArray(row.photo_bundle_items) ? row.photo_bundle_items.length : null };
  }), page: spec.page, page_size: PAGE, has_more: rows.length > PAGE };
}

async function bundleItems(clone:Clone,spec:ReadSpec){
  const start=spec.page*PAGE;
  // Only embed items through the creator-owned parent, as the original
  // agency storage and query boundary requires.
  const result=await supabaseAdmin.from("photo_bundles")
    .select("id,name,photo_bundle_items(id,storage_path,sort_order)")
    .eq("clone_id",clone.id).eq("id",spec.resource_id!)
    .order("sort_order",{referencedTable:"photo_bundle_items"})
    .order("id",{referencedTable:"photo_bundle_items"})
    .range(start,start+PAGE,{referencedTable:"photo_bundle_items"}).maybeSingle();
  if(result.error)throw new WorkspaceReadError(503);
  if(!result.data||result.data.id!==spec.resource_id)throw new WorkspaceReadError(404);
  const rows=(result.data.photo_bundle_items??[]) as unknown as Row[];
  const visible=rows.slice(0,PAGE);
  const urls=await previewUrls(visible.map(mediaPath));
  return {bundle_id:String(result.data.id),name:text(result.data.name)||"Bundle",page:spec.page,page_size:PAGE,has_more:rows.length>PAGE,
    items:visible.map(item=>({id:String(item.id),position:num(item.sort_order),preview_url:urls.get(text(item.storage_path)??"")??null}))};
}

const SETTING_LABELS: Record<string, string> = {
  status:"Creator status", ai_mode:"AI mode", photos_enabled:"Photos", videos_enabled:"Videos", voice_enabled:"Voice",
  bundles_enabled:"Bundles", tips_enabled:"Tips", charge_messages:"Charge messages", starting_credits:"Starting credits",
  credit_pack_size:"Credit pack size", credit_pack_price_stars:"Credit pack price (Stars)",
  response_wait_min:"Minimum response wait", response_wait_max:"Maximum response wait",
  emojis_enabled:"Emojis", smart_paywall_enabled:"Smart paywall", discounts_enabled:"Discounts",
  subscriptions_enabled:"Subscriptions", timezone:"Time zone", drip_enabled:"Campaigns",
  winback_lapse_days:"Winback lapse days", followup_after_minutes:"Follow-up delay (minutes)",
  video_vision_enabled:"Video vision", live_captions_enabled:"Live captions", reactions_enabled:"Reactions",
  read_receipts_enabled:"Read receipts", message_effects_enabled:"Message effects", emoji_amount:"Emoji amount",
  warmth_level:"Warmth", curiosity_level:"Curiosity", playfulness_level:"Playfulness", attentiveness_level:"Attentiveness",
  voice_accent:"Voice accent", voice_pace:"Voice pace", voice_texture:"Voice texture", voice_stability:"Voice stability",
  voice_similarity:"Voice similarity", voice_style:"Voice style", voice_speed:"Voice speed", voice_speaker_boost:"Voice speaker boost",
  voice_cooldown_turns:"Voice cooldown turns", random_voice_enabled:"Random voice", random_voice_chance:"Random voice chance",
};
function settingsOf(row: Row, labels: Record<string, string>) {
  return Object.entries(labels).map(([key, label]) => {
    const value = row[key];
    return { label, value: typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value) ? value : null };
  });
}
async function settings(clone: Clone) {
  const result = await supabaseAdmin.from("clones").select(Object.keys(SETTING_LABELS).join(",")).eq("id", clone.id).maybeSingle();
  if (result.error || !result.data) throw new WorkspaceReadError(503);
  return { settings: settingsOf(result.data as unknown as Row, SETTING_LABELS) };
}

async function flows(clone: Clone) {
  const from=new Date(Date.now()-7*86400000).toISOString();
  const flowLabels={drip_enabled:"Campaigns",followup_after_minutes:"Follow-up delay (minutes)",winback_lapse_days:"Winback lapse days",onboarding_free_preview_enabled:"Free onboarding preview",
    campaign_captions_off:"Campaign captions off",funnel_policy:"Funnel policy",intent_rejection_cooldown_messages:"Rejection cooldown (messages)",
    intent_post_purchase_cooldown_minutes:"After-purchase cooldown (minutes)",intent_natural_triggers:"Natural triggers",
    intent_direct_purchase_override:"Direct purchase override",intent_fallback_offer_after_messages:"Fallback after messages",intent_max_ignored_offers:"Maximum ignored offers"};
  const [config, sequences, activity] = await Promise.all([
    supabaseAdmin.from("clones").select([...Object.keys(flowLabels),"drip_steps","onboarding_steps"].join(",")).eq("id", clone.id).maybeSingle(),
    selectAllRowsParallel<Row>(() => supabaseAdmin.from("video_sequences").select("id,title,created_at,video_sequence_revisions(id,revision_no,state)").eq("clone_id", clone.id).order("id"), { maxRows: 2000, label: "CRM Telegram sequences" }),
    selectAllRowsParallel<Row>(()=>supabaseAdmin.from("intent_offer_events").select("id,event_type,created_at").eq("clone_id",clone.id).gte("created_at",from).order("id"),{maxRows:20000,label:"CRM Telegram automation activity"}),
  ]);
  if (config.error || !config.data || sequences.truncated) throw new WorkspaceReadError(503);
  const row = config.data as Row;
  const onboarding = Array.isArray(row.onboarding_steps) ? row.onboarding_steps : [];
  const counts=new Map<string,{type:string;count:number;last_at:string|null}>();
  for(const event of activity.rows){
    const type=text(event.event_type)??"Other",at=text(event.created_at);
    const entry=counts.get(type)??{type,count:0,last_at:null};
    entry.count++;
    if(at&&(!entry.last_at||at>entry.last_at))entry.last_at=at;
    counts.set(type,entry);
  }
  return {
    settings: settingsOf(row,flowLabels),
    activity_from:from,activity_partial:activity.truncated,activity:[...counts.values()].sort((a,b)=>a.type.localeCompare(b.type)),
    drip_steps: campaignStepsOf(row.drip_steps).map((step, index) => ({ position: index+1, type: step.type, timing: String(step.after_hours) + "h after last fan message" })),
    onboarding_steps: onboarding.map((step: Row, index: number) => ({ position: index+1, type: text(step?.type) || "Step", timing: num(step?.after_minutes) === null ? null : String(step.after_minutes) + " min" })),
    sequences: sequences.rows.map(seq => ({ id: String(seq.id), title: text(seq.title) || "Sequence", created_at: text(seq.created_at), revisions: (Array.isArray(seq.video_sequence_revisions) ? seq.video_sequence_revisions : []).map((rev: Row) => ({ number: num(rev.revision_no), state: text(rev.state) })) })),
  };
}

async function earnings(clone: Clone, spec: ReadSpec, access: AgencyIdentity) {
  const now = new Date();
  const start = new Date(now.getTime() - spec.days * 86400000).toISOString();
  const end = now.toISOString();
  const ledger = await selectAllRowsParallel<RevenueLedgerRow & { id: string; kind: string | null; paid_at: string }>(
    () => supabaseAdmin.from("star_transactions").select("id,clone_id,telegram_id,kind,amount_stars,paid_at,invoice_payload").eq("clone_id", clone.id).gte("paid_at", start).lte("paid_at", end).order("id"),
    { maxRows: 100000, label: "CRM Telegram earnings" },
  );
  if (ledger.truncated) throw new WorkspaceReadError(503);
  const rollup = rollupRevenueLedger(dedupeStarRows(ledger.rows));
  const terms = await getViewerTermsFor(access);
  const daily = new Map<string, { date: string; net_stars: number; sales: number }>();
  for (const row of rollup.rows) {
    const date = row.paid_at.slice(0,10);
    const day = daily.get(date) ?? { date, net_stars: 0, sales: 0 };
    day.net_stars += row.stars; day.sales += Number(row.paidOrder); daily.set(date,day);
  }
  const breakdown = new Map<string,{kind:string;net_stars:number;sales:number}>();
  for (const row of rollup.rows) {
    const kind = row.adjustment ? "Adjustment" : text(row.kind) || "Other";
    const entry = breakdown.get(kind) ?? {kind, net_stars:0, sales:0};
    entry.net_stars += row.stars;
    entry.sales += Number(row.paidOrder);
    breakdown.set(kind, entry);
  }
  return { from: start, to: end, net_stars: rollup.netStars, sales: rollup.sales, buyers: rollup.fleetPaidOrdersPerFan.size,
    payment_stars: rollup.grossPaymentStars, repeat_buyers: [...rollup.fleetPaidOrdersPerFan.values()].filter(count=>count>1).length,
    breakdown: [...breakdown.values()].sort((a,b)=>a.kind.localeCompare(b.kind)),
    estimated_usd_cents: Math.round(rollup.netStars * terms.usdPerStar * 100), daily: [...daily.values()].sort((a,b)=>a.date.localeCompare(b.date)) };
}
async function payouts(clone: Clone, spec: ReadSpec, access: AgencyIdentity) {
  const snapshot = await payoutSnapshot({ audience:"admin", cloneIds:[clone.id], canManage:false, actor:"crm-read", brand:payoutBrand(access.name), access, dataScope:"crm:"+access.id }, clone.id, spec.page);
  const creator = snapshot.creators.find(row => row.id === clone.id);
  if (!creator) throw new WorkspaceReadError(404);
  return { earned_usd_cents: creator.earnedUsdCents, paid_usd_cents: creator.paid.USD, paid_aud_cents: creator.paid.AUD, last_paid_on: creator.lastPaidOn,
    items: snapshot.history.map(row => ({ id: row.id, amount_cents: row.amountCents, currency: row.currency, paid_on: row.paidOn, method: row.method, voided: row.voided })),
    page: snapshot.page, page_size: snapshot.pageSize, has_more: (snapshot.page+1)*snapshot.pageSize < snapshot.historyCount, total: snapshot.historyCount };
}
async function business(clone: Clone) {
  const legacy = await supabaseAdmin.from("users").select("business_connection_id,last_message_received").eq("clone_id", clone.id).not("business_connection_id","is",null).order("last_message_received",{ascending:false,nullsFirst:false}).limit(1).maybeSingle();
  if (legacy.error) throw new WorkspaceReadError(503);
  // V2 archive's owner column is creator_id; explicit already-verified clone scope.
  const archived = !legacy.data && clone.engine === "v2"
    ? await serviceClient().from("v2arch_messages").select("route,occurred_at").eq("creator_id",clone.id).not("route","is",null).order("occurred_at",{ascending:false}).limit(1).maybeSingle()
    : { data:null,error:null };
  if (archived.error) throw new WorkspaceReadError(503);
  const connection = text(legacy.data?.business_connection_id) || text(archived.data?.route);
  const source = legacy.data ? "legacy" : archived.data ? "v2" : null;
  const observed = text(legacy.data?.last_message_received) || text(archived.data?.occurred_at);
  const base = { configured: Boolean(clone.business_username), observed_at: observed, source, username: clone.business_username, enabled: null as boolean|null, connected: null as boolean|null, rights: [] as string[] };
  if (!connection) return { ...base, connected:false };
  try {
    const token = await cloneBotToken(clone.id);
    if (!token) return base;
    const result = await tgCall(token,"getBusinessConnection",{business_connection_id:connection});
    return { ...base, connected:true, enabled:Boolean(result.is_enabled), username:text(result.user?.username) || clone.business_username,
      rights: ["can_edit_name","can_edit_username","can_edit_bio","can_edit_profile_photo","can_manage_stories"].filter(key => result.rights?.[key] === true) };
  } catch { return base; }
}
async function activity(clone: Clone, spec: ReadSpec) {
  const start = spec.page * PAGE;
  const result = await supabaseAdmin.from("system_logs").select("id,ts,level,source").eq("clone_id",clone.id).order("ts",{ascending:false}).order("id",{ascending:false}).range(start,start+PAGE);
  if (result.error) throw new WorkspaceReadError(503);
  const rows = result.data ?? [];
  return { items: rows.slice(0,PAGE).map(row=>({ id:String(row.id), at:text(row.ts),level:text(row.level),event:text(row.source) })), page:spec.page,page_size:PAGE,has_more:rows.length>PAGE };
}

async function onboarding(clone: Clone, agency: AgencyIdentity) {
  const db = serviceClient();
  const links = await db.from("creator_clone_links").select("creator_account_id").eq("clone_id",clone.id);
  if (links.error) throw new WorkspaceReadError(503);
  const ids = [...new Set((links.data??[]).map(row=>String(row.creator_account_id)))];
  if (!ids.length) return { linked:false, accounts:[] };
  const assigned = await db.from("creator_agency_assignments").select("creator_account_id").eq("agency_id",agency.id).in("creator_account_id",ids);
  if (assigned.error) throw new WorkspaceReadError(503);
  const owned = (assigned.data??[]).map(row=>String(row.creator_account_id));
  if (!owned.length) return { linked:false, accounts:[] };
  const [accounts, progress, applications] = await Promise.all([
    db.from("creator_accounts").select("id,display_name,account_status,created_at").in("id",owned),
    db.from("creator_onboarding_progress").select("creator_account_id,questionnaire_completed,content_completed,voice_completed").in("creator_account_id",owned),
    db.from("creator_applications").select("creator_account_id,status,submitted_at,created_at").in("creator_account_id",owned).order("created_at",{ascending:false}),
  ]);
  if ([accounts,progress,applications].some(r=>r.error)) throw new WorkspaceReadError(503);
  return { linked:true, accounts:(accounts.data??[]).map(account=>{
    const p=progress.data?.find(row=>row.creator_account_id===account.id);
    const a=applications.data?.find(row=>row.creator_account_id===account.id);
    return { id:String(account.id), name:text(account.display_name)||clone.name, status:text(account.account_status), application_status:text(a?.status),
      questionnaire_completed:p ? flag(p.questionnaire_completed) : null, content_completed:p ? flag(p.content_completed) : null, voice_completed:p ? flag(p.voice_completed) : null, created_at:text(account.created_at) };
  }) };
}

export async function readTelegramWorkspace(agency: AgencyIdentity, spec: ReadSpec) {
  if (!agency.cloneIds.includes(spec.clone_id)) throw new WorkspaceReadError(403);
  const result = await serviceClient().from("clones").select("id,name,slug,engine,status,business_username").eq("id",spec.clone_id).not("bot_token","is",null).neq("bot_token","").maybeSingle();
  if (result.error) throw new WorkspaceReadError(503);
  if (!result.data || result.data.id !== spec.clone_id) throw new WorkspaceReadError(404);
  const clone = result.data as Clone;
  const access: AgencyIdentity = { ...agency, cloneIds:[clone.id], canManage:false, canChat:false, creatorScope:"selected" };
  return withDashboardAccess(access, async () => {
    switch(spec.view) {
      case "fans": return fans(clone,spec);
      case "history": return history(clone,spec);
      case "vault": return vault(clone,spec);
      case "bundle_items": return bundleItems(clone,spec);
      case "settings": return settings(clone);
      case "flows": return flows(clone);
      case "earnings": return earnings(clone,spec,access);
      case "payouts": return payouts(clone,spec,access);
      case "business": return business(clone);
      case "activity": return activity(clone,spec);
      case "onboarding": return onboarding(clone,agency);
    }
  });
}
