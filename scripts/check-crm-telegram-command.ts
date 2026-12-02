import assert from "node:assert/strict";
import {createHash,createHmac,randomUUID} from "node:crypto";
import {COMMAND_AUDIENCE,type Action} from "../lib/crm-telegram-command-model";
import {CRM_TELEGRAM_AUDIENCE} from "../lib/crm-telegram-bridge";
import {MOXY_MANAGEMENT_AGENCY_ID} from "../lib/agency-management-policy";

const agency=MOXY_MANAGEMENT_AGENCY_ID,clone="22222222-2222-4222-8222-222222222222",foreign="33333333-3333-4333-8333-333333333333",media="44444444-4444-4444-8444-444444444444";
const owner="fixture-owner",secret="fixture-not-production-command-secret";
const cfg={TELEGRAM_CRM_BRIDGE_SECRET:secret,TELEGRAM_CRM_BRIDGE_OWNER_ID:owner,TELEGRAM_CRM_BRIDGE_AGENCY_ID:agency,SUPABASE_URL:"https://fixture.supabase.co",SUPABASE_SERVICE_KEY:"fixture-key",TELEGRAM_CRM_WRITES_ENABLED:"false",TELEGRAM_CRM_WRITE_CAPABILITIES:"creator_settings,media_pricing,campaign_settings,business_profile,payout_record"};
function make(action:Action,payload:Record<string,unknown>,request_id=randomUUID(),clone_id=clone){return {mode:"execute",request_id,clone_id,action,payload};}
function request(body:Record<string,unknown>,overrides:Record<string,unknown>={},wire?:string){
  const raw=JSON.stringify(body),now=Math.floor(Date.now()/1000);
  const proof={mode:body.mode,request_id:body.request_id,clone_id:body.clone_id,action:body.action,body_sha256:createHash("sha256").update(raw).digest("hex")};
  const claims={iss:"twin-crm",aud:COMMAND_AUDIENCE,sub:owner,agency_id:agency,creator_ids:[clone],iat:now,exp:now+30,write:proof,...overrides};
  const p=Buffer.from(JSON.stringify(claims)).toString("base64url");
  const h=createHmac("sha256",secret).update(p,"ascii").digest("base64url");
  return new Request("https://fixture.test/api/v1/crm-telegram-command",{method:"POST",headers:{Authorization:"Bearer "+p+"."+h,"Content-Type":"application/json"},body:wire??raw});
}
async function main(){
  Object.assign(process.env,cfg);
  const original=globalThis.fetch;
  const receipts=new Map<string,any>();
  const settings:Record<string,unknown>={status:"active",photos_enabled:true,winback_lapse_days:7};
  const mediaRow={price:500,free:false};
  let assigned=[clone,foreign],rights=true,calls=0,mutations=0,paymentRecords=0,profileWrites=0,uncertain=false,failFinalize=false;
  let pausePatch=false,entered:()=>void=()=>{},resumePatch:()=>void=()=>{};
  let barrier=Promise.resolve();
  const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
  globalThis.fetch=async(input,init)=>{
    calls++;
    const u=new URL(String(input)),method=init?.method??"GET",table=u.pathname.split("/").pop()!;
    const body=init?.body?JSON.parse(String(init.body)):null;
    if(u.hostname==="api.telegram.org"){
      assert.equal(method,"POST");
      assert.equal(body.business_connection_id,"fixture-connection");
      if(table==="getBusinessConnection")return json({ok:true,result:{is_enabled:true,rights:{can_edit_name:rights,can_edit_bio:rights}}});
      assert(["setBusinessAccountName","setBusinessAccountBio"].includes(table));profileWrites++;if(uncertain)throw Error("fixture ambiguous response");
      return json({ok:true,result:true});
    }
    assert.equal(u.hostname,"fixture.supabase.co");
    const sel=u.searchParams.get("select"),eq=(key:string,value:unknown)=>assert.equal(u.searchParams.get(key),"eq."+value),inScope=(key:string)=>assert(u.searchParams.getAll("and").includes("("+key+".in.("+clone+"))"));
    if(table==="partner_agencies"){eq("id",agency);return json({id:agency,name:"Moxy"});}
    if(table==="agency_creators"){eq("agency_id",agency);return json(assigned.map(clone_id=>({clone_id})));}
    if(table==="crm_telegram_command_receipts"){
      if(method==="POST"){
        assert.equal(body.agency_id,agency);assert.equal(body.owner_id,owner);assert.equal(body.clone_id,clone);assert.equal(body.state,"running");
        assert.deepEqual(Object.keys(body).sort(),["action","agency_id","body_sha256","clone_id","owner_id","request_id","state"].sort());
        if(receipts.has(body.request_id))return json({code:"23505",message:"Fixture duplicate"},409);
        receipts.set(body.request_id,{...body,code:null});return json({request_id:body.request_id});
      }
      const id=u.searchParams.get("request_id")?.slice(3)??"";
      const row=receipts.get(id);eq("agency_id",agency);eq("owner_id",owner);eq("clone_id",clone);
      if(method==="GET")return json(row&&u.searchParams.get("action")==="eq."+row.action?row:null);
      assert.equal(method,"PATCH");assert(row);eq("action",row.action);eq("body_sha256",row.body_sha256);eq("state","running");
      if(failFinalize)return json({code:"fixture",message:"unavailable"},503);
      Object.assign(row,body);return json([{request_id:id}]);
    }
    if(table==="clones"){
      eq("id",clone);
      if(method==="GET"){
        if(sel==="id,engine")return json({id:clone,engine:"v2"});
        if(sel==="id")return json({id:clone});
        if(sel==="bot_token")return json({bot_token:"fixture-key-only"});
        throw Error("Unexpected clone read "+sel);
      }
      assert.equal(method,"PATCH");inScope("id");
      const field=Object.keys(body).find(k=>k!=="updated_at")!;
      assert(["status","photos_enabled","winback_lapse_days"].includes(field));assert.equal(Object.keys(body).length,2);
      if(pausePatch){pausePatch=false;entered();await barrier;}
      if(u.searchParams.get(field)!=="eq."+String(settings[field]))return json([]);
      mutations++;settings[field]=body[field];return json([{id:clone}]);
    }
    if(table==="photos"||table==="videos"){
      if(method==="GET"){
        if(sel==="id"){eq("clone_id",clone);assert.equal(u.searchParams.get("id"),"in.("+media+")");return json([{id:media}]);}
        eq("id",media);assert.equal(u.searchParams.get("clone_id"),"in.("+clone+")");return json({id:media,clone_id:clone,storage_path:"fixture",is_free:mediaRow.free});
      }
      assert.equal(method,"PATCH");eq("id",media);eq("clone_id",clone);inScope("clone_id");
      if(u.searchParams.get("star_value")!=="eq."+mediaRow.price||u.searchParams.get("is_free")!=="eq."+mediaRow.free)return json([]);
      assert.deepEqual(Object.keys(body).sort(),["is_free","star_value"]);mediaRow.price=body.star_value;mediaRow.free=body.is_free;mutations++;return json([{id:media}]);
    }
    if(table==="users"){eq("clone_id",clone);inScope("clone_id");return json(null);}
    if(table==="v2arch_messages"){eq("creator_id",clone);return json({route:"fixture-connection"});}
    if(table==="telegram_creator_payouts"){
      assert.equal(method,"POST");assert.equal(body.clone_id,clone);assert.equal(body.recorded_by,"crm:"+owner);assert.equal(body.amount_cents,1250);paymentRecords++;return json({id:media});
    }
    throw Error("Unexpected fixture query "+u);
  };
  try{
    const {__setViewerTermsOverrideForTests}=await import("../lib/platform-cut");__setViewerTermsOverrideForTests(async a=>{assert.deepEqual(a.cloneIds,[clone]);return {starMult:1,usdPerStar:.02};});
    const {POST}=await import("../app/api/v1/crm-telegram-command/route");
    const invoke=async(b:Record<string,unknown>,override:Record<string,unknown>={},wire?:string)=>POST(request(b,override,wire));
    const receipt=async(b:Record<string,unknown>,expect:string)=>{
      const r=await invoke(b),data=await r.json();assert.equal(r.status,200,JSON.stringify({data,action:b.action}));assert.equal(data.state,expect,JSON.stringify(data));assert.equal(data.request_id,b.request_id);assert.equal(data.clone_id,clone);return data;
    };
    let b=make("creator.status",{expected:"active",value:"paused"});
    assert.equal((await invoke(b)).status,403);assert.equal(calls,0);
    process.env.TELEGRAM_CRM_WRITES_ENABLED="true";
    assert.equal((await invoke(b,{aud:CRM_TELEGRAM_AUDIENCE})).status,401);
    assert.equal((await invoke(b,{sub:"other-owner"})).status,401);
    assert.equal((await invoke(b,{},JSON.stringify({...b,payload:{expected:"active",value:"active"}}))).status,400);
    assert.equal((await invoke(make("creator.toggle",{field:"strict_minor_gate",expected:true,value:false}))).status,400);
    assert.equal((await invoke(make("creator.status",{expected:"active",value:"paused"},randomUUID(),foreign))).status,400);
    assert.equal(calls,0);
    process.env.TELEGRAM_CRM_WRITE_CAPABILITIES="creator_settings";
    assert.equal((await invoke(make("payout.record",{amount:"12.50",currency:"USD",paid_on:"2026-01-01",method:"fixture",reference:""}))).status,403);
    process.env.TELEGRAM_CRM_WRITE_CAPABILITIES=cfg.TELEGRAM_CRM_WRITE_CAPABILITIES;
    assigned=[foreign];assert.equal((await invoke(b)).status,403);assigned=[clone,foreign];
    // Concurrent identical requests get a running receipt and then a final
    // receipt, not a duplicate mutation.
    let signal!:()=>void;const seen=new Promise<void>(resolve=>signal=resolve);entered=signal;
    barrier=new Promise<void>(resolve=>resumePatch=resolve);pausePatch=true;
    const first=receipt(b,"succeeded");await seen;
    await receipt(b,"running");assert.equal(mutations,0);
    resumePatch();await first;await receipt(b,"succeeded");assert.equal(mutations,1);
    assert.equal((await invoke({...b,payload:{expected:"paused",value:"active"}})).status,409);
    await receipt({...b,mode:"status",payload:undefined},"succeeded");
    const stale=await receipt(make("creator.status",{expected:"active",value:"paused"}),"rejected");assert.equal(stale.code,"stale");
    await receipt(make("creator.toggle",{field:"photos_enabled",expected:true,value:false}),"succeeded");
    await receipt(make("campaign.winback",{expected:7,value:8}),"succeeded");
    await receipt(make("media.price",{kind:"video",id:media,expected:500,expected_free:false,value:250}),"succeeded");
    assert.equal(mediaRow.price,250);
    const pay=make("payout.record",{amount:"12.50",currency:"USD",paid_on:"2026-01-01",method:"fixture",reference:""});
    await receipt(pay,"succeeded");await receipt(pay,"succeeded");assert.equal(paymentRecords,1);
    rights=false;const denied=await receipt(make("business.name",{first_name:"Fixture",last_name:"Name"}),"rejected");assert.equal(denied.code,"permission_denied");assert.equal(profileWrites,0);
    rights=true;const profile=make("business.bio",{bio:"Fixture bio"});await receipt(profile,"succeeded");await receipt(profile,"succeeded");assert.equal(profileWrites,1);
    uncertain=true;const unknown=make("business.bio",{bio:"Fixture unknown"});await receipt(unknown,"uncertain");await receipt(unknown,"uncertain");assert.equal(profileWrites,2);
    uncertain=false;failFinalize=true;const lost=make("business.bio",{bio:"Fixture lost receipt"});await receipt(lost,"uncertain");
    failFinalize=false;await receipt(lost,"running");assert.equal(profileWrites,3);
    process.env.TELEGRAM_CRM_WRITES_ENABLED="false";assert.equal((await invoke(make("creator.status",{expected:"paused",value:"active"}))).status,403);
    await receipt({...b,mode:"status",payload:undefined},"succeeded");
    console.log("Telegram commands: all supported action families, current grant, body signature, replay/concurrency, stale values, live rights, payout record idempotency, unknown result and kill switch passed");
  }finally{globalThis.fetch=original;}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
