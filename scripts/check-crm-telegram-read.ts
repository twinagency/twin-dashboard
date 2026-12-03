import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { CRM_TELEGRAM_READ_AUDIENCE, READ_VIEWS, type ReadSpec } from "../lib/crm-telegram-read-model";
import { CRM_TELEGRAM_AUDIENCE } from "../lib/crm-telegram-bridge";

const agency="11111111-1111-4111-8111-111111111111", clone="22222222-2222-4222-8222-222222222222";
const foreign="33333333-3333-4333-8333-333333333333", acct="44444444-4444-4444-8444-444444444444";
const owner="fixture-owner", secret="fixture-secret-not-for-production", stamp=new Date(Date.now()-86400000).toISOString();
const media="55555555-5555-4555-8555-555555555555";
const fan={id:"66666666-6666-4666-8666-666666666666",clone_id:clone,telegram_id:123456,name:"Fixture fan",username:"fixture",last_message_received:stamp,first_seen_at:stamp,total_spent_stars:100,purchase_count:1,total_messages_sent:3,is_active:true,paused:false,blocked:false};
const base:ReadSpec={view:"fans",clone_id:clone,page:0,search:"",fan_id:null,before:null,days:30,media:"photo"};
function header(read:unknown=base, aud=CRM_TELEGRAM_READ_AUDIENCE, creatorIds=[clone], sub=owner) {
  const now=Math.floor(Date.now()/1000);
  const pay=Buffer.from(JSON.stringify({iss:"twin-crm",aud,sub,agency_id:agency,creator_ids:creatorIds,iat:now,exp:now+30,...(aud===CRM_TELEGRAM_AUDIENCE?{}:{read})})).toString("base64url");
  return "Bearer "+pay+"."+createHmac("sha256",secret).update(pay,"ascii").digest("base64url");
}
async function main(){
  Object.assign(process.env,{TELEGRAM_CRM_BRIDGE_SECRET:secret,TELEGRAM_CRM_BRIDGE_OWNER_ID:owner,TELEGRAM_CRM_BRIDGE_AGENCY_ID:agency,SUPABASE_URL:"https://telegram-fixture.supabase.co",SUPABASE_SERVICE_KEY:"fixture-key",BOT_V2_URL:"https://worker-fixture.invalid"});
  const original=globalThis.fetch;
  let assigned=[clone,foreign], calls=0, failV2=false, businessObserved=false;
  const requested:string[]=[];
  globalThis.fetch=async(input,init)=>{
    calls++;
    const u=new URL(String(input)), method=(init?.method??"GET").toUpperCase();
    if(u.hostname==="worker-fixture.invalid"){
      assert.equal(method,"GET");assert.equal(u.searchParams.get("girl"),"fixture");
      if(failV2) return new Response("fixture unavailable",{status:503});
      const data=u.pathname==="/api/fans"?[{chatId:123456,name:"Fixture fan",lastSeen:stamp},{chatId:123457,name:"Virtual fan",lastSeen:stamp}]:
        u.pathname==="/api/chat-history"?(assert.equal(u.searchParams.get("chatId"),"123456"),{history:[{id:"v2-1",at:stamp,role:"assistant",content:"Current message",delivery:"acknowledged"}],hasMore:false}):null;
      assert(data);return new Response(JSON.stringify(data),{headers:{"content-type":"application/json"}});
    }
    if(u.hostname==="api.telegram.org"){
      assert(businessObserved);
      assert.equal(method,"POST");assert.equal(u.pathname,"/botfixture-bot-token/getBusinessConnection");
      assert.deepEqual(JSON.parse(String(init?.body)),{business_connection_id:"fixture-connection"});
      return new Response(JSON.stringify({ok:true,result:{is_enabled:true,user:{username:"fixture_business"},rights:{can_manage_stories:true}}}),{headers:{"content-type":"application/json"}});
    }
    assert.equal(u.hostname,"telegram-fixture.supabase.co");
    const table=u.pathname.split("/").pop()!, sel=u.searchParams.get("select")??"";
    requested.push(table);
    const exact=(key:string,id:string)=>assert.equal(u.searchParams.get(key),"eq."+id);
    const within=(key:string,id:string)=>assert.equal(u.searchParams.get(key),"in.("+id+")");
    const scoped=(key="clone_id")=>assert(u.searchParams.getAll("and").includes("("+key+".in.("+clone+"))"),u.toString());
    let data:unknown;
    if(table==="partner_agencies"){exact("id",agency);data={id:agency,name:"Moxy"};}
    else if(table==="agency_creators"){exact("agency_id",agency);data=assigned.map(clone_id=>({clone_id}));}
    else if(table==="clones"){
      if(sel==="id,name,status,engine,business_username"){within("id",clone);assert(u.searchParams.get("bot_token"));data=[{id:clone,name:"Fixture creator",status:"active",engine:"v2",business_username:"fixture"}];}
      else if(sel==="id,name"){within("id",clone);data=[{id:clone,name:"Fixture creator"}];}
      else if(sel==="id,name,slug,engine,status,business_username"){exact("id",clone);assert(u.searchParams.get("bot_token"));data={id:clone,name:"Fixture creator",slug:"fixture",engine:"v2",status:"active",business_username:"fixture"};}
      else if(sel==="intake"){within("id",clone);data=[];}
      else if(sel==="bot_token"){exact("id",clone);data={bot_token:"fixture-bot-token"};}
      else {exact("id",clone);scoped("id");assert(!sel.includes("bot_token"));data={photos_enabled:true,drip_enabled:true,drip_steps:[],onboarding_steps:[]};}
    }
    else if(table==="users"){exact("clone_id",clone);scoped();
      if(sel==="business_connection_id,last_message_received") data=null;
      else if(u.searchParams.get("telegram_id")?.startsWith("eq.")){exact("telegram_id","123456");data=fan;}
      else data=[fan];
    }
    else if(table==="chat_history"){exact("clone_id",clone);scoped();exact("telegram_id","123456");data=[{id:1,clone_id:clone,telegram_id:123456,created_at:stamp,role:"human",content:"Legacy message",meta:null}];}
    else if(table==="photos"){
      if(sel==="storage_path"){within("clone_id",clone);data=[{storage_path:"fixture/a.png"}];}
      else {exact("clone_id",clone);scoped();data=[{id:media,image_name:"Fixture image",storage_path:"fixture/a.png",caption:"Fixture photo",star_value:20,is_free:false,created_at:stamp}];}
    }
    else if(table==="videos"){
      if(sel==="storage_path"){within("clone_id",clone);data=[{storage_path:"fixture/a.png"}];}
      else {exact("clone_id",clone);scoped();data=[{id:media,caption:"Fixture clip",storage_path:"fixture/a.png",star_value:30,is_free:false,created_at:stamp}];}
    }
    else if(table==="photo_bundles"){
      if(sel==="photo_bundle_items(storage_path)"){within("clone_id",clone);data=[{photo_bundle_items:[{storage_path:"fixture/a.png"}]}];}
      else {exact("clone_id",clone);scoped();const bundle={id:media,name:"Fixture bundle",caption:"Fixture description",star_price:40,created_at:stamp,photo_bundle_items:[{id:media,storage_path:"fixture/a.png",sort_order:0}]};if(u.searchParams.has("id")){exact("id",media);assert.equal(u.searchParams.get("photo_bundle_items.limit"),"41");data=bundle;}else data=[bundle];}
    }
    else if(u.pathname==="/storage/v1/object/sign/media"){
      assert.equal(method,"POST");assert.deepEqual(JSON.parse(String(init?.body)).paths,["fixture/a.png"]);
      data=[{path:"fixture/a.png",signedURL:"/object/sign/media/fixture/a.png?token=fixture"}];
    }
    else if(table==="intent_offer_events"){exact("clone_id",clone);scoped();data=[{id:media,event_type:"delivered",created_at:stamp}];}
    else if(table==="video_sequences"){exact("clone_id",clone);scoped();data=[{id:media,title:"Fixture sequence",created_at:stamp,video_sequence_revisions:[{revision_no:1,state:"published"}]}];}
    else if(table==="fan_profiles"){exact("user_id",fan.id);data={summary:"Fixture conversation summary",private:"omitted"};}
    else if(table==="star_transactions"){exact("clone_id",clone);scoped();data=[{id:media,clone_id:clone,telegram_id:123456,kind:"tip",amount_stars:100,paid_at:stamp,invoice_payload:"tip"}];}
    else if(table==="telegram_payout_earnings"||table==="telegram_payout_summary"){
      assert.equal(method,"POST");assert.deepEqual(JSON.parse(String(init?.body)).p_clone_ids,[clone]);data=table.endsWith("earnings")?[{clone_id:clone,stars:100}]:[];
    }
    else if(table==="telegram_creator_payouts"){within("clone_id",clone);data=[];}
    else if(table==="v2arch_messages"){exact("creator_id",clone);data=businessObserved?{route:"fixture-connection",occurred_at:stamp}:null;}
    else if(table==="system_logs"){exact("clone_id",clone);scoped();data=[{id:1,ts:stamp,level:"info",source:"fixture",detail:"private details"}];}
    else if(table==="creator_clone_links"){exact("clone_id",clone);data=[{creator_account_id:acct}];}
    else if(table==="creator_agency_assignments"){exact("agency_id",agency);within("creator_account_id",acct);data=[{creator_account_id:acct}];}
    else if(table==="creator_accounts"){within("id",acct);data=[{id:acct,display_name:"Fixture account",account_status:"active",created_at:stamp,email:"not-projected"}];}
    else if(table==="creator_onboarding_progress"||table==="creator_applications"){within("creator_account_id",acct);data=[];}
    else throw Error("Unexpected fixture request: "+u);
    if (!["telegram_payout_earnings","telegram_payout_summary"].includes(table)&&!u.pathname.startsWith("/storage/"))assert.equal(method,"GET");
    return new Response(JSON.stringify(data),{headers:{"content-type":"application/json","content-range":"0-0/0"}});
  };
  let relay: import("node:http").Server | undefined;
  try{
    const {__setViewerTermsOverrideForTests}=await import("../lib/platform-cut");
    __setViewerTermsOverrideForTests(async access=>{assert.deepEqual(access.cloneIds,[clone]);return {starMult:0.5,usdPerStar:0.02};});
    const {GET}=await import("../app/api/v1/crm-telegram-read/route");
    let invoke=(authorization:string)=>GET(new Request("https://telegram.test/api/v1/crm-telegram-read",{headers:{Authorization:authorization}})) as Promise<Response>;
    if(process.argv.includes("--relay")){
      const {createReadRelay}=await import("../lib/crm-telegram-read-relay");
      relay=createReadRelay();
      const server=relay;
      await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
      const address=server.address();
      assert(address&&typeof address==="object");
      const origin="http://127.0.0.1:"+address.port;
      const route="/api/v1/crm-telegram-read", roster="/api/v1/crm-telegram-roster";
      invoke=(authorization:string)=>original(origin+route,{headers:{Authorization:authorization}});
      const plain=(path:string,init?:RequestInit)=>original(origin+path,init);
      assert.equal((await plain("/healthz")).status,200);
      assert.equal((await plain("/")).status,404);
      assert.equal((await plain("/login")).status,404);
      assert.equal((await plain("/api/v1/crm-telegram-command")).status,404);
      assert.equal((await plain("/api/v1/crm-telegram-upload",{method:"POST",body:"fixture"})).status,405);
      assert.equal((await plain(route+"?anything=1")).status,404);
      assert.equal((await plain(route)).status,401);
      assert.equal((await plain(roster)).status,401);
      const disabled=process.env.TELEGRAM_CRM_WRITES_ENABLED;
      process.env.TELEGRAM_CRM_WRITES_ENABLED="true";
      assert.equal((await plain("/healthz")).status,503);
      assert.equal((await invoke(header())).status,503);
      if(disabled===undefined) delete process.env.TELEGRAM_CRM_WRITES_ENABLED;
      else process.env.TELEGRAM_CRM_WRITES_ENABLED=disabled;
      assert.equal(calls,0);
      const rs=await plain(roster,{headers:{Authorization:header(base,CRM_TELEGRAM_AUDIENCE)}});
      assert.equal(rs.status,200);
      assert.equal(rs.headers.get("cache-control"),"private, no-store");
      assert.deepEqual(await rs.json(),{agency_id:agency,creators:[{id:clone,name:"Fixture creator",status:"active",engine:"v2",bot_configured:true,business_configured:true}]});
      const before=calls;
      assert.equal((await plain(roster,{headers:{Authorization:header(base,CRM_TELEGRAM_READ_AUDIENCE)}})).status,401);
      assert.equal(calls,before);
      calls=0;
    }
    assert.equal((await invoke(header(base,CRM_TELEGRAM_AUDIENCE))).status,401);
    assert.equal((await invoke(header(base,CRM_TELEGRAM_READ_AUDIENCE,[clone],"other"))).status,401);
    assert.equal((await invoke(header({...base,clone_id:foreign}))).status,400);
    assert.equal((await invoke(header({...base,view:"history"}))).status,400);
    assert.equal(calls,0);
    for(const view of READ_VIEWS){
      const spec={...base,view,fan_id:view==="history"?"123456":null,resource_id:view==="bundle_items"?media:null};
      const rsp=await invoke(header(spec));const result=await rsp.json();
      assert.equal(rsp.status,200,JSON.stringify({view,result,requested}));
      assert.equal(rsp.headers.get("cache-control"),"private, no-store");
      assert.equal(result.agency_id,agency);assert.equal(result.clone_id,clone);assert.equal(result.view,view);
      const d=result.data;
      if(view==="fans"){assert.equal(d.items.length,2);assert.equal(d.items.find((x:any)=>x.telegram_id==="123456").net_stars,50);assert.equal(d.items.find((x:any)=>x.telegram_id==="123457").net_stars,null);}
      if(view==="history"){assert.equal(d.items.length,2);assert.deepEqual(d.items.map((x:any)=>x.source),["v1","v2"]);assert.deepEqual(d.purchase_history,[{id:media,at:stamp,kind:"tip",net_stars:50,adjustment:false}]);assert.equal(d.conversation_summary,"Fixture conversation summary");assert(!JSON.stringify(d).includes("omitted"));}
      if(view==="vault"){assert.equal(d.items[0].name,"Fixture image");assert(d.items[0].preview_url?.startsWith("https://telegram-fixture.supabase.co/storage/v1/object/sign/media/"));}
      if(view==="flows"){assert.deepEqual(d.activity,[{type:"delivered",count:1,last_at:stamp}]);assert.equal(d.activity_partial,false);}
      if(view==="bundle_items"){assert.equal(d.bundle_id,media);assert.equal(d.items.length,1);assert(d.items[0].preview_url);}
      if(view==="earnings"){assert.equal(d.net_stars,50);assert.equal(d.estimated_usd_cents,100);assert.equal(d.payment_stars,50);assert.equal(d.repeat_buyers,0);assert.deepEqual(d.breakdown,[{kind:"tip",net_stars:50,sales:1}]);}
      if(view==="payouts"){assert.equal(d.earned_usd_cents,100);assert.equal(d.total,0);}
      if(view==="activity"){assert(!JSON.stringify(d).includes("private details"));}
      if(view==="onboarding"){assert.equal(d.accounts[0].questionnaire_completed,null);assert(!JSON.stringify(d).includes("not-projected"));}
    }
    for(const media of ["video","bundle"] as const){
      const rsp=await invoke(header({...base,view:"vault",media}));
      const d=(await rsp.json()).data;
      assert.equal(rsp.status,200,JSON.stringify({media,requested}));
      assert.equal(d.items[0].kind,media);
      assert(d.items[0].preview_url?.startsWith("https://telegram-fixture.supabase.co/storage/v1/object/sign/media/"));
      if(media==="bundle")assert.equal(d.items[0].item_count,1);
    }
    businessObserved=true;
    const businessRsp=await invoke(header({...base,view:"business"}));
    const business=await businessRsp.json();
    assert.equal(businessRsp.status,200);assert.equal(business.data.connected,true);assert.equal(business.data.username,"fixture_business");
    assert.deepEqual(business.data.rights,["can_manage_stories"]);
    assert(!JSON.stringify(business).includes("fixture-bot-token")&&!JSON.stringify(business).includes("fixture-connection"));
    failV2=true;
    const partial=await invoke(header({...base,view:"history",fan_id:"123456"}));
    assert.equal(partial.status,200);assert((await partial.json()).data.partial);
    assigned=[foreign];assert.equal((await invoke(header(base))).status,403);
    console.log("Telegram read route"+(relay?" (isolated HTTP relay)": "")+": all eleven views, identity, current assignments, V2 merge, partial data, net Stars, media and projection checks passed");
  }finally{
    globalThis.fetch=original;
    if(relay){relay.closeAllConnections();await new Promise<void>(resolve=>relay!.close(()=>resolve()));}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
