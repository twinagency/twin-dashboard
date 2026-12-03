import { revalidatePath } from "next/cache";
import { guardDashboardAction, requireManagedClone } from "./agency-management";
import { agencyCanManage } from "./agency-management-policy";
import { withDashboardAccess } from "./dashboard-access";
import type { AgencyIdentity } from "./agency-identity";
import { supabaseAdmin } from "./supabase";
import { serviceClient } from "./supabase-service";
import { cloneBotToken } from "./clone-credentials";
import { tgCall, tgUpload, TelegramApiError } from "./telegram-raw";
import { invalidateCloneCaches } from "./query-cache";
import { recordPayout, voidPayout } from "./payouts/server";
import { payoutBrand, PayoutError } from "./payouts/model";
import { requirePhotoBundlePrice } from "./pricing";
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

async function setBusiness(clone:string,command:ExecuteCommand,file?:File){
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
  const right=command.action==="business.name"?"can_edit_name":command.action==="business.username"?"can_edit_username":command.action==="business.bio"?"can_edit_bio":command.action==="business.story"?"can_manage_stories":"can_edit_profile_photo";
  if(read.is_enabled!==true||read.rights?.[right]!==true)throw new CommandRejected("permission_denied");
  const p=command.payload;
  try{
    let result:unknown;
    const connectionField={business_connection_id:connection};
    switch(command.action){
      case "business.name":
        result=await tgCall(token,"setBusinessAccountName",{...connectionField,first_name:p.first_name,last_name:p.last_name});break;
      case "business.username":
        result=await tgCall(token,"setBusinessAccountUsername",{...connectionField,username:p.username});break;
      case "business.bio":
        result=await tgCall(token,"setBusinessAccountBio",{...connectionField,bio:p.bio});break;
      case "business.remove_photo":
        result=await tgCall(token,"removeBusinessAccountProfilePhoto",{...connectionField,is_public:p.is_public});break;
      case "business.photo":
        if(!file)throw new CommandRejected("invalid");
        result=await tgUpload(token,"setBusinessAccountProfilePhoto",{...connectionField,photo:{type:"static",photo:"attach://profile_photo"},is_public:p.is_public},{field:"profile_photo",bytes:Buffer.from(await file.arrayBuffer()),filename:file.name,mime:file.type});break;
      case "business.story":{
        if(!file)throw new CommandRejected("invalid");
        const content=p.kind==="photo"?{type:"photo",photo:"attach://story_file"}:{type:"video",video:"attach://story_file"};
        result=await tgUpload(token,"postStory",{...connectionField,content,active_period:p.active_period,caption:p.caption,post_to_chat_page:p.post_to_chat_page},{field:"story_file",bytes:Buffer.from(await file.arrayBuffer()),filename:file.name,mime:file.type});
        if(!result||typeof result!=="object"||!("id" in result)||!Number.isSafeInteger(result.id))throw Error("Story outcome could not be confirmed");
        return;
      }
      default:throw new CommandRejected("unsupported");
    }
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
export async function executeTelegramCommand(agency:AgencyIdentity,ownerId:string,command:ExecuteCommand,file?:File){
  const clone=command.clone_id,p=command.payload;
  if(!agency.cloneIds.includes(clone))throw new CommandRejected("permission_denied");
  const access:AgencyIdentity={...agency,cloneIds:[clone],canChat:false,creatorScope:"selected"};
  if(access.canManage!==true||!agencyCanManage(access))throw new CommandRejected("permission_denied");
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
      case "creator.dial":
        await guardDashboardAction("app/clones/actions.ts#setCloneDial",[clone,p.field,p.value]);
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
      case "media.caption":{
        const table=p.kind==="photo"?"photos":p.kind==="video"?"videos":"photo_bundles";
        const action=p.kind==="photo"?"updatePhoto":p.kind==="video"?"updateVideo":"updateBundle";
        await guardDashboardAction(`app/media/actions.ts#${action}`,[clone,p.id,new FormData()]);
        // Update only the caption, preserving prices, review state and all other fields.
        let query=supabaseAdmin.from(table).update({caption:p.value}).eq("clone_id",clone).eq("id",p.id);
        query=p.expected===null?query.is("caption",null):query.eq("caption",p.expected);
        const result=await query.select("id");
        if(result.error)throw Error("Caption update could not be confirmed");
        if(result.data?.length!==1||result.data[0].id!==p.id)throw new CommandRejected("stale");
        await refreshMedia(clone);return;
      }
      case "bundle.price":{
        await guardDashboardAction("app/media/actions.ts#updateBundle",[clone,p.id,new FormData()]);
        const result=await supabaseAdmin.from("photo_bundles").update({star_price:p.value})
          .eq("clone_id",clone).eq("id",p.id).eq("star_price",p.expected).select("id");
        if(result.error)throw Error("Bundle price update could not be confirmed");
        if(result.data?.length!==1||result.data[0].id!==p.id)throw new CommandRejected("stale");
        await refreshMedia(clone);return;
      }
      case "bundle.create":{
        await guardDashboardAction("app/media/actions.ts#createBundle",[clone,new FormData()]);
        // The original createBundle uses these same fields and price rule.
        // Leave onboarding assignment for its distinct, multi-record workflow.
        const result=await supabaseAdmin.from("photo_bundles").insert({
          clone_id:clone,name:p.name,caption:p.caption,star_price:requirePhotoBundlePrice(p.price),is_onboarding:false,
        }).select("id").single();
        if(result.error||!result.data?.id)throw Error("Bundle creation could not be confirmed");
        await refreshMedia(clone);return;
      }
      case "bundle.rename":{
        await guardDashboardAction("app/media/actions.ts#updateBundle",[clone,p.id,new FormData()]);
        const result=await supabaseAdmin.from("photo_bundles").update({name:p.name})
          .eq("clone_id",clone).eq("id",p.id).eq("name",p.expected).select("id");
        if(result.error)throw Error("Bundle rename could not be confirmed");
        if(result.data?.length!==1||result.data[0].id!==p.id)throw new CommandRejected("stale");
        await refreshMedia(clone);return;
      }
      case "media.upload":{
        if(!file)throw new CommandRejected("invalid");
        const {uploadPhoto,uploadVideo}=await import("../app/media/actions");
        const form=new FormData();form.set("file",file);if(p.price!==null)form.set("star_value",String(p.price));
        const result=await (p.kind==="photo"?uploadPhoto:uploadVideo)(clone,form);
        // A failed source upload may have reached storage. Keep its durable
        // receipt uncertain until an operator checks the existing catalogue.
        if(!result.ok)throw Error("Media upload not confirmed");
        return;
      }
      case "bundle.add":{
        if(!file)throw new CommandRejected("invalid");
        const {addBundleItem}=await import("../app/media/actions");
        const form=new FormData();form.set("file",file);await addBundleItem(String(p.id),clone,form);return;
      }
      case "business.name":case "business.bio":case "business.username":case "business.photo":case "business.story":case "business.remove_photo":return setBusiness(clone,command,file);
      case "payout.void":
        try{
          await voidPayout({audience:"admin",cloneIds:[clone],canManage:true,actor:"crm:"+ownerId,brand:payoutBrand(agency.name),access,dataScope:"crm:"+agency.id},{id:p.id,reason:p.reason});
        }catch(error){
          if(error instanceof PayoutError&&error.status<500)throw new CommandRejected(error.status===403?"permission_denied":error.status===409?"stale":"invalid");
          throw error;
        }
        return;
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
