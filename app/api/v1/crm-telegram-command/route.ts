import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { bridgeConfig,verifyBridgeRequest } from "@/lib/crm-telegram-bridge";
import { agencyIdentityById } from "@/lib/agency-identity";
import { agencyCanManage } from "@/lib/agency-management-policy";
import { COMMAND_AUDIENCE,commandOf,writeCapabilityEnabled } from "@/lib/crm-telegram-command-model";
import { processTelegramCommand,ReceiptError } from "@/lib/crm-telegram-command-receipts";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
const failure=(status:number)=>NextResponse.json({error:status===401?"Access denied":status===403?"Command not authorized":status===400?"Invalid command":status===409?"Command identity conflict":"Command service unavailable"},{status,headers});

export async function POST(request:Request){
  const config=bridgeConfig(process.env);
  if(!config)return failure(503);
  const claims=verifyBridgeRequest(request.headers.get("authorization"),config,undefined,COMMAND_AUDIENCE);
  if(!claims)return failure(401);
  if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return failure(400);
  const length=request.headers.get("content-length");
  if(length&&(!/^\d+$/.test(length)||Number(length)>4096))return failure(400);
  let raw:Buffer;
  try{
    // Read at most 4 KiB, including requests with chunked bodies.
    const reader=request.body?.getReader();
    if(!reader)return failure(400);
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>4096){await reader.cancel();return failure(400);}chunks.push(part.value);}
    raw=Buffer.concat(chunks);
  }catch{return failure(400);}
  const command=commandOf(claims,raw);
  if(!command)return failure(400);
  if(command.mode==="execute"&&!writeCapabilityEnabled(command.action))return failure(403);
  try{
    const agency=await agencyIdentityById(claims.agency_id);
    if(!agency||!agency.cloneIds.includes(command.clone_id)||!agencyCanManage({...agency,canManage:true}))return failure(403);
    const receipt=await processTelegramCommand(agency,claims.sub,command,createHash("sha256").update(raw).digest("hex"));
    return NextResponse.json(receipt,{headers});
  }catch(error){return failure(error instanceof ReceiptError?error.status:503);}
}
