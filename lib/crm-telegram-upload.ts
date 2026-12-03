import {createHash,timingSafeEqual} from "node:crypto";
import {NextResponse} from "next/server";
import {bridgeConfig,verifyBridgeRequest} from "./crm-telegram-bridge";
import {mappedTelegramManager} from "./crm-telegram-manager";
import {COMMAND_AUDIENCE,commandOf,isFileAction,MAX_UPLOAD_BYTES,writeCapabilityEnabled,type ExecuteCommand} from "./crm-telegram-command-model";
import {executeTelegramCommand} from "./crm-telegram-command-execute";
import {processTelegramCommand,ReceiptError} from "./crm-telegram-command-receipts";
import type {AgencyIdentity} from "./agency-identity";

const headers={"Cache-Control":"private, no-store"};
function fail(status:number){return NextResponse.json({error:status===401?"Access denied":status===403?"Command not authorized":status===409?"Command identity conflict":status===503?"Command service unavailable":"Invalid upload"},{status,headers});}
function matchesMime(data:Buffer,mime:unknown){
  if(mime==="image/jpeg")return data.length>=3&&data[0]===255&&data[1]===216&&data[2]===255;
  if(mime==="image/png")return data.length>=8&&data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(mime==="image/webp")return data.length>=12&&data.toString("ascii",0,4)==="RIFF"&&data.toString("ascii",8,12)==="WEBP";
  if(mime==="video/mp4"||mime==="video/quicktime")return data.length>=12&&data.toString("ascii",4,8)==="ftyp";
  return false;
}
type ExecuteUpload=(agency:AgencyIdentity,ownerId:string,command:ExecuteCommand,file:File)=>Promise<unknown>;

export async function handleTelegramUpload(request:Request,execute:ExecuteUpload=executeTelegramCommand){
  const config=bridgeConfig(process.env);
  if(!config)return fail(503);
  const claims=verifyBridgeRequest(request.headers.get("authorization"),config,undefined,COMMAND_AUDIENCE);
  if(!claims)return fail(401);
  if(request.headers.get("content-type")!=="application/octet-stream")return fail(400);
  const encoded=request.headers.get("x-telegram-command")??"";
  if(!/^[A-Za-z0-9_-]{1,5500}$/.test(encoded))return fail(400);
  const metadata=Buffer.from(encoded,"base64url");
  const command=commandOf(claims,metadata);
  if(!command||command.mode!=="execute"||!isFileAction(command.action))return fail(400);
  if(!writeCapabilityEnabled(command.action))return fail(403);
  const size=Number(command.payload.file_size);
  const contentLength=request.headers.get("content-length");
  if(size>MAX_UPLOAD_BYTES||contentLength!==null&&(!/^\d+$/.test(contentLength)||Number(contentLength)!==size))return fail(400);
  try{
    const agency=await mappedTelegramManager(claims.agency_id,command.clone_id);
    if(!agency)return fail(403);
    const reader=request.body?.getReader();
    if(!reader)return fail(400);
    const chunks:Uint8Array[]=[];let received=0;
    while(true){
      const part=await reader.read();if(part.done)break;
      received+=part.value.length;
      if(received>size){await reader.cancel();return fail(400);}
      chunks.push(part.value);
    }
    if(received!==size)return fail(400);
    const data=Buffer.concat(chunks);
    const digest=createHash("sha256").update(data).digest();
    if(!timingSafeEqual(digest,Buffer.from(String(command.payload.file_sha256),"hex"))||!matchesMime(data,command.payload.file_mime))return fail(400);
    const file=new File([new Uint8Array(data)],String(command.payload.file_name),{type:String(command.payload.file_mime)});
    const receipt=await processTelegramCommand(agency,claims.sub,command,createHash("sha256").update(metadata).digest("hex"),(a,o,cmd)=>execute(a,o,cmd,file));
    return NextResponse.json(receipt,{headers});
  }catch(error){return fail(error instanceof ReceiptError?error.status:503);}
}
