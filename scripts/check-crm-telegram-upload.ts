import assert from "node:assert/strict";
import {createHash,createHmac,randomUUID} from "node:crypto";
import {COMMAND_AUDIENCE,type Action} from "../lib/crm-telegram-command-model";
import {MOXY_MANAGEMENT_AGENCY_ID} from "../lib/agency-management-policy";
const agency=MOXY_MANAGEMENT_AGENCY_ID,clone="22222222-2222-4222-8222-222222222222",foreign="33333333-3333-4333-8333-333333333333",owner="fixture-owner",secret="fixture-upload-secret-not-for-production",sourceUser="99999999-9999-4999-8999-999999999999";
const photo=Buffer.from([255,216,255,217]);
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const make=(action:Action,payload:Record<string,unknown>,id=randomUUID())=>({mode:"execute",clone_id:clone,request_id:id,action,payload:{file_name:"fixture.jpg",file_size:photo.length,file_sha256:digest(photo),file_mime:"image/jpeg",...payload}});
function request(body:ReturnType<typeof make>,bytes=photo,sub=owner){
  const wire=Buffer.from(JSON.stringify(body)),now=Math.floor(Date.now()/1000);
  const proof={mode:body.mode,clone_id:body.clone_id,request_id:body.request_id,action:body.action,body_sha256:digest(wire)};
  const token=Buffer.from(JSON.stringify({iss:"twin-crm",aud:COMMAND_AUDIENCE,sub,agency_id:agency,creator_ids:[clone],iat:now,exp:now+30,write:proof})).toString("base64url");
  return new Request("https://fixture.invalid/api/v1/crm-telegram-upload",{method:"POST",headers:{Authorization:"Bearer "+token+"."+createHmac("sha256",secret).update(token,"ascii").digest("base64url"),"X-Telegram-Command":wire.toString("base64url"),"Content-Type":"application/octet-stream","Content-Length":String(bytes.length)},body:new Uint8Array(bytes)});
}
async function main(){
  Object.assign(process.env,{TELEGRAM_CRM_BRIDGE_SECRET:secret,TELEGRAM_CRM_BRIDGE_OWNER_ID:owner,TELEGRAM_CRM_BRIDGE_AGENCY_ID:agency,TELEGRAM_CRM_BRIDGE_SOURCE_USER_ID:sourceUser,SUPABASE_URL:"https://fixture.supabase.co",SUPABASE_SERVICE_KEY:"fixture-key",TELEGRAM_CRM_WRITES_ENABLED:"false",TELEGRAM_CRM_WRITE_CAPABILITIES:"media_upload,business_profile_media,story_publish"});
  const original=globalThis.fetch;
  const receipts=new Map<string,any>();
  let assigned=[clone],manager=true,calls=0,executions=0,profileWrites=0,storyWrites=0,rights=true;
  const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
  globalThis.fetch=async(input,init)=>{
    calls++;
    const u=new URL(String(input)),method=init?.method??"GET",table=u.pathname.split("/").pop()!,eq=(k:string,v:string)=>assert.equal(u.searchParams.get(k),"eq."+v);
    if(u.hostname==="api.telegram.org"){
      assert.equal(method,"POST");
      if(table==="getBusinessConnection")return json({ok:true,result:{is_enabled:true,rights:{can_edit_profile_photo:rights,can_manage_stories:rights}}});
      const form=init?.body;assert(form instanceof FormData);assert.equal(form.get("business_connection_id"),"fixture-connection");
      if(table==="setBusinessAccountProfilePhoto"){profileWrites++;assert(form.get("profile_photo") instanceof Blob);return json({ok:true,result:true});}
      if(table==="postStory"){storyWrites++;assert(form.get("story_file") instanceof Blob);assert.equal(form.get("active_period"),"86400");return json({ok:true,result:{id:77}});}
      throw Error("Unexpected Telegram method");
    }
    assert.equal(u.hostname,"fixture.supabase.co");
    if(table==="partner_agencies"){eq("id",agency);return json({id:agency,name:"Moxy"});}
    if(table==="agency_creators"){eq("agency_id",agency);return json(assigned.map(clone_id=>({clone_id})));}
    if(table==="agency_memberships"){eq("agency_id",agency);eq("user_id",sourceUser);eq("active","true");return json({agency_id:agency,can_manage:manager,creator_scope:"all",creator_ids:[],creator_access_revision:sourceUser});}
    if(table==="clones"){eq("id",clone);return json(u.searchParams.get("select")==="bot_token"?{bot_token:"fixture-bot"}:{id:clone,engine:"v2"});}
    if(table==="users"){eq("clone_id",clone);return json(null);}
    if(table==="v2arch_messages"){eq("creator_id",clone);return json({route:"fixture-connection"});}
    if(table==="crm_telegram_command_receipts"){
      const body=init?.body?JSON.parse(String(init.body)):null;
      if(method==="POST"){assert.equal(body.clone_id,clone);assert(!("payload" in body));if(receipts.has(body.request_id))return json({code:"23505",message:"Duplicate"},409);receipts.set(body.request_id,{...body,code:null});return json({request_id:body.request_id});}
      const id=u.searchParams.get("request_id")?.slice(3)??"",row=receipts.get(id);eq("agency_id",agency);eq("owner_id",owner);eq("clone_id",clone);
      if(method==="GET")return json(row??null);
      Object.assign(row,body);return json([{request_id:id}]);
    }
    throw Error("Unexpected fixture request");
  };
  try{
    const {__setViewerTermsOverrideForTests}=await import("../lib/platform-cut");__setViewerTermsOverrideForTests(async a=>{assert.deepEqual(a.cloneIds,[clone]);return {starMult:1,usdPerStar:.02};});
    const {handleTelegramUpload}=await import("../lib/crm-telegram-upload");
    const execute=async(a:any,o:string,command:any,file:File)=>{executions++;assert.deepEqual(a.cloneIds,[clone]);assert.equal(o,owner);assert.equal(command.clone_id,clone);assert.equal(file.name,"fixture.jpg");assert(Buffer.from(await file.arrayBuffer()).equals(photo));};
    const upload=make("media.upload",{kind:"photo",price:500});
    assert.equal((await handleTelegramUpload(request(upload),execute)).status,403);assert.equal(calls,0);
    process.env.TELEGRAM_CRM_WRITES_ENABLED="true";
    assert.equal((await handleTelegramUpload(request(upload,photo,"other"),execute)).status,401);assert.equal(calls,0);
    assert.equal((await handleTelegramUpload(request(make("media.upload",{kind:"photo",price:249})),execute)).status,400);
    assigned=[foreign];assert.equal((await handleTelegramUpload(request(upload),execute)).status,403);assigned=[clone];
    manager=false;assert.equal((await handleTelegramUpload(request(upload),execute)).status,403);manager=true;
    assert.equal((await handleTelegramUpload(request(upload,Buffer.from([1,2,3,4])),execute)).status,400);
    const invalid=Buffer.from([1,2,3,4]);assert.equal((await handleTelegramUpload(request(make("media.upload",{kind:"photo",price:500,file_sha256:digest(invalid)}),invalid),execute)).status,400);
    assert.equal(executions,0);
    const result=await handleTelegramUpload(request(upload),execute);assert.equal(result.status,200);assert.equal((await result.json()).state,"succeeded");
    const repeat=await handleTelegramUpload(request(upload),execute);assert.equal((await repeat.json()).state,"succeeded");assert.equal(executions,1);
    const changed=make("media.upload",{kind:"photo",price:600},upload.request_id);assert.equal((await handleTelegramUpload(request(changed),execute)).status,409);
    const profile=make("business.photo",{is_public:false});
    rights=false;const denied=await handleTelegramUpload(request(profile));assert.equal((await denied.json()).code,"permission_denied");assert.equal(profileWrites,0);
    rights=true;const allowed=make("business.photo",{is_public:false});assert.equal((await (await handleTelegramUpload(request(allowed))).json()).state,"succeeded");assert.equal(profileWrites,1);
    const story=make("business.story",{kind:"photo",active_period:86400,caption:null,post_to_chat_page:false});
    assert.equal((await (await handleTelegramUpload(request(story))).json()).state,"succeeded");
    assert.equal((await (await handleTelegramUpload(request(story))).json()).state,"succeeded");assert.equal(storyWrites,1);
    console.log("Telegram upload: scope, signed metadata and bytes, size/MIME validation, receipts, live-rights checks and simulated Business file operations passed");
  }finally{globalThis.fetch=original;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
