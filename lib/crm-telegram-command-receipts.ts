import { serviceClient } from "./supabase-service";
import type { AgencyIdentity } from "./agency-identity";
import { CommandRejected, executeTelegramCommand } from "./crm-telegram-command-execute";
import type { Command, ExecuteCommand, ReceiptResult } from "./crm-telegram-command-model";

export class ReceiptError extends Error{
  constructor(public status:number){super("Command receipt unavailable");}
}
type State=Exclude<ReceiptResult["state"],"not_found">;
type Row={
  request_id:string; agency_id:string; owner_id:string; clone_id:string;
  action:string; body_sha256:string; state:State; code:string|null;
};
const TABLE="crm_telegram_command_receipts";
const PROJECTION="request_id,agency_id,owner_id,clone_id,action,body_sha256,state,code";

function result(command:Command,state:ReceiptResult["state"],code:string|null=null):ReceiptResult{
  return {request_id:command.request_id,clone_id:command.clone_id,action:command.action,state,code};
}
async function existing(agency:AgencyIdentity,ownerId:string,command:Command,hash?:string){
  const {data,error}=await serviceClient().from(TABLE).select(PROJECTION).eq("request_id",command.request_id).eq("agency_id",agency.id).eq("owner_id",ownerId).eq("clone_id",command.clone_id).eq("action",command.action).maybeSingle();
  if(error)throw new ReceiptError(503);
  if(!data)return null;
  const row=data as Row;
  if(row.request_id!==command.request_id||row.agency_id!==agency.id||row.owner_id!==ownerId||row.clone_id!==command.clone_id||row.action!==command.action||hash&&row.body_sha256!==hash)throw new ReceiptError(409);
  if(!["running","succeeded","rejected","uncertain"].includes(row.state))throw new ReceiptError(503);
  return result(command,row.state,row.code);
}
type Execute=(agency:AgencyIdentity,ownerId:string,command:ExecuteCommand)=>Promise<unknown>;

/** The unique request ID is claimed durably BEFORE the domain operation. On
 * duplicate requests we only return its scoped receipt. A crashed worker or
 * ambiguous external result is never automatically executed again. */
export async function processTelegramCommand(agency:AgencyIdentity,ownerId:string,command:Command,hash:string,execute:Execute=executeTelegramCommand):Promise<ReceiptResult>{
  if(!agency.cloneIds.includes(command.clone_id))throw new ReceiptError(403);
  if(command.mode==="status")return await existing(agency,ownerId,command)??result(command,"not_found");
  const db=serviceClient();
  const claimed=await db.from(TABLE).insert({request_id:command.request_id,agency_id:agency.id,owner_id:ownerId,clone_id:command.clone_id,action:command.action,body_sha256:hash,state:"running"}).select("request_id").single();
  if(claimed.error){
    if(claimed.error.code!=="23505")throw new ReceiptError(503);
    const previous=await existing(agency,ownerId,command,hash);
    if(!previous)throw new ReceiptError(409);
    return previous;
  }
  if(claimed.data?.request_id!==command.request_id)throw new ReceiptError(503);
  let state:State="succeeded",code:string|null=null;
  try{await execute(agency,ownerId,command);}
  catch(error){
    if(error instanceof CommandRejected){state="rejected";code=error.code;}
    else{state="uncertain";code="unconfirmed";}
  }
  const finalized=await db.from(TABLE).update({state,code,finished_at:new Date().toISOString()}).eq("request_id",command.request_id).eq("agency_id",agency.id).eq("owner_id",ownerId).eq("clone_id",command.clone_id).eq("action",command.action).eq("body_sha256",hash).eq("state","running").select("request_id");
  // If the action completed but acknowledgement could not be stored, retain
  // the running claim (never retry). Status reads/reconciliation are safe.
  if(finalized.error||finalized.data?.length!==1)return result(command,"uncertain","receipt_unconfirmed");
  return result(command,state,code);
}
