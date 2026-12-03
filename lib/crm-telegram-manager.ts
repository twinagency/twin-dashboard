import {agencyIdentityById,type AgencyIdentity} from "./agency-identity";
import {agencyCanManage} from "./agency-management-policy";
import {serviceClient} from "./supabase-service";
import {creatorUuid,staffCreatorIds} from "./staff-creator-scope";

// A CRM approval is necessary but never becomes a source agency membership
// itself. Bind the existing CRM owner to an independently verified active
// source manager, and intersect their current access on every command.
export async function mappedTelegramManager(agencyId:string,cloneId:string):Promise<AgencyIdentity|null>{
  const userId=process.env.TELEGRAM_CRM_BRIDGE_SOURCE_USER_ID;
  if(!creatorUuid(userId))return null;
  const agency=await agencyIdentityById(agencyId);
  if(!agency||!agency.cloneIds.includes(cloneId))return null;
  const member=await serviceClient().from("agency_memberships")
    .select("agency_id,can_manage,creator_scope,creator_ids,creator_access_revision")
    .eq("agency_id",agencyId).eq("user_id",userId).eq("active",true).maybeSingle();
  if(member.error)throw Error("Source manager membership unavailable");
  if(!member.data||member.data.agency_id!==agencyId||member.data.can_manage!==true)return null;
  const cloneIds=staffCreatorIds(agency.cloneIds,member.data);
  if(!cloneIds?.includes(cloneId))return null;
  const access:AgencyIdentity={...agency,cloneIds:[cloneId],userId,canManage:true,canChat:false,creatorScope:"selected"};
  return agencyCanManage(access)?access:null;
}
