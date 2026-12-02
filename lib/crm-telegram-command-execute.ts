import { revalidatePath } from "next/cache";
import { guardDashboardAction, requireManagedClone } from "./agency-management";
import { agencyCanManage } from "./agency-management-policy";
import { withDashboardAccess } from "./dashboard-access";
import type { AgencyIdentity } from "./agency-identity";
import { supabaseAdmin } from "./supabase";
import { serviceClient } from "./supabase-service";
import { cloneBotToken } from "./clone-credentials";
import { tgCall, TelegramApiError } from "./telegram-raw";
import { invalidateCloneCaches } from "./query-cache";
import { recordPayout } from "./payouts/server";
import { payoutBrand, PayoutError } from "./payouts/model";
import type { ExecuteCommand } from "./crm-telegram-command-model";

export class CommandRejected extends Error{
  constructor(public code:"stale"|"not_found"|"not_configured"|"permission_denied"|"invalid"|"unsupported"){super(code);}
}

async function refreshClone(clone:string){
  // A confirmed row update must not be repeated if cache invalidation fails.
  // Both UIs also fetch their scoped data on demand.
  try{revalidatePath("/");revalidatePath(`/clones/${clone}`);revalidatePath("/flows");await invalidateCloneCaches();}catch{console.warn("Telegram CRM clone cache refresh deferred");}
}
async function refreshMedia(clone:string){
  try{revalidatePath("/media");revalidatePath(`/clones/${clone}`);}catch{console.warn("Telegram CRM media cache refresh deferred");}
}
async function setCloneField(clone:string,field:string,expected:unknown,value:unknown){
  // This is the same scoped column update and cache invalidation as the
  // original clone actions, with an extra atomic comparison on the old value.
  const result=await supabaseAdmin.from("clones").update({[field]:value,updated_at:new Date().toISOString()}).eq("id",clone).eq(field,expected).select("id");
  if(result.error)throw Error("Creator update could not be confirmed");
  if(result.data?.length!==1||result.data[0].id!==clone)throw new CommandRejected("stale");
  await refreshClone(clone);
}

async function setBusiness(clone:string,command:ExecuteCommand){
  await requireManagedClone(clone);
  const token=await cloneBotToken(clone);
  if(!token)throw new CommandRejected("not_configured");
  const legacy=await supabaseAdmin.from("users").select("business_connection_id").eq("clone_id",clone).not("business_connection_id","is",null).order("last_message_received",{ascending:false,nullsFirst:false}).limit(1).maybeSingle();
  if(legacy.error)throw Error("Connection unavailable");
  const archived=legacy.data?{data:null,error:null}:await serviceClient().from("v2arch_messages").select("route").eq("creator_id",clone).not("route","is",null).order("occurred_at",{ascending:false}).limit(1).maybeSingle();
  if(archived.error)throw Error("Connection unavailable");
  const connection=legacy.data?.business_connection_id??archived.data?.route;
  if(typeof connection!=="string"||!connection)throw new CommandRejected("not_configured");
  const read=await tgCall(token,"getBusinessConnection",{business_connection_id:connection});
  const right=command.action==="business.name"?"can_edit_name":"can_edit_bio";
  if(read.is_enabled!==true||read.rights?.[right]!==true)throw new CommandRejected("permission_denied");
  const p=command.payload;
  try{
    const result=command.action==="business.name"
      ? await tgCall(token,"setBusinessAccountName",{business_connection_id:connection,first_name:p.first_name,last_name:p.last_name})
      : await tgCall(token,"setBusinessAccountBio",{business_connection_id:connection,bio:p.bio});
    if(result!==true)throw Error("Business change could not be confirmed");
  }catch(error){
    if(error instanceof TelegramApiError&&error.errorCode===400)throw new CommandRejected("invalid");
    if(error instanceof TelegramApiError&&error.errorCode===403)throw new CommandRejected("permission_denied");
    throw error;
  }
}

/** Strictly bounded uses of the existing agency management policy. The
 * caller has already authenticated the CRM app, checked command permission,
 * current agency assignment and durably claimed a command receipt. */
export async function executeTelegramCommand(agency:AgencyIdentity,ownerId:string,command:ExecuteCommand){
  const clone=command.clone_id,p=command.payload;
  if(!agency.cloneIds.includes(clone))throw new CommandRejected("permission_denied");
  const access:AgencyIdentity={...agency,cloneIds:[clone],canManage:true,canChat:false,creatorScope:"selected"};
  if(!agencyCanManage(access))throw new CommandRejected("permission_denied");
  const configured=await serviceClient().from("clones").select("id,engine").eq("id",clone).not("bot_token","is",null).neq("bot_token","").maybeSingle();
  if(configured.error)throw Error("Creator configuration unavailable");
  if(configured.data?.id!==clone)throw new CommandRejected("not_found");
  return withDashboardAccess(access,async()=>{
    switch(command.action){
      case "creator.status":
        await guardDashboardAction("app/clones/actions.ts#setStatus",[clone,p.value]);
        await setCloneField(clone,"status",p.expected,p.value);
        return;
      case "creator.toggle":
        await guardDashboardAction("app/clones/actions.ts#setCloneToggle",[clone,p.field,p.value]);
        await setCloneField(clone,String(p.field),p.expected,p.value);
        return;
      case "campaign.winback":
        await guardDashboardAction("app/flows/actions.ts#saveCampaign",[clone,new FormData()]);
        // The original saveCampaign persists this exact non-retired setting.
        // Never reconstruct the full form, restore retired timed drip flags,
        // change funnel engine or start a second scheduler.
        await setCloneField(clone,"winback_lapse_days",p.expected,p.value);
        return;
      case "media.price":{
        const table=p.kind==="photo"?"photos":"videos";
        await guardDashboardAction("app/media/actions.ts#bulkSetMediaPrice",[clone,table,[p.id],p.value]);
        // Same pricing policy and zero/free semantics as bulkSetMediaPrice,
        // but single-item compare-and-set prevents clobbering a newer edit.
        const result=await supabaseAdmin.from(table).update({star_value:p.value,is_free:p.value===0}).eq("clone_id",clone).eq("id",p.id).eq("star_value",p.expected).eq("is_free",p.expected_free).select("id");
        if(result.error)throw Error("Media update could not be confirmed");
        if(result.data?.length!==1||result.data[0].id!==p.id)throw new CommandRejected("stale");
        await refreshMedia(clone);return;
      }
      case "business.name":case "business.bio":return setBusiness(clone,command);
      case "payout.record":
        try{
          await recordPayout({audience:"admin",cloneIds:[clone],canManage:true,actor:"crm:"+ownerId,brand:payoutBrand(agency.name),access,dataScope:"crm:"+agency.id},{cloneId:clone,requestId:command.request_id,amount:p.amount,currency:p.currency,paidOn:p.paid_on,reference:p.reference,method:p.method});
        }catch(error){
          if(error instanceof PayoutError&&error.status<500)throw new CommandRejected(error.status===403?"permission_denied":"invalid");
          throw error;
        }
        return;
    }
  });
}
