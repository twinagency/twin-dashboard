import { createHash, timingSafeEqual } from "node:crypto";
import type { BridgeClaims } from "./crm-telegram-bridge";
import { isAllowedPaidOrFreePrice } from "./pricing";
import { parsePayout } from "./payouts/model";

export const COMMAND_AUDIENCE="twin-telegram-crm-command-v1";
export const COMMAND_CAPABILITY={
  "creator.status":"creator_settings",
  "creator.toggle":"creator_settings",
  "media.price":"media_pricing",
  "campaign.winback":"campaign_settings",
  "business.name":"business_profile",
  "business.bio":"business_profile",
  "payout.record":"payout_record",
} as const;
export type Action=keyof typeof COMMAND_CAPABILITY;
export type Capability=typeof COMMAND_CAPABILITY[Action];
export const TOGGLE_FIELDS=["photos_enabled","videos_enabled","voice_enabled","emojis_enabled","tips_enabled","smart_paywall_enabled","discounts_enabled"] as const;
type ToggleField=typeof TOGGLE_FIELDS[number];
export type CommandBase={clone_id:string;request_id:string;action:Action};
export type ReceiptStatus="running"|"succeeded"|"rejected"|"uncertain"|"not_found";
export type ReceiptResult={request_id:string;clone_id:string;action:Action;state:ReceiptStatus;code:string|null};
export type ExecuteCommand=CommandBase&{mode:"execute";payload:Record<string,unknown>};
export type StatusCommand=CommandBase&{mode:"status"};
export type Command=ExecuteCommand|StatusCommand;
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const plain=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=(x:unknown):x is string=>typeof x==="string"&&UUID.test(x);
const integer=(x:unknown,min:number,max:number):x is number=>typeof x==="number"&&Number.isInteger(x)&&x>=min&&x<=max;
const short=(x:unknown,min:number,max:number):x is string=>typeof x==="string"&&x.length>=min&&x.length<=max&&x===x.trim()&&!/[\u0000-\u001f\u007f]/.test(x);
const status=(x:unknown)=>x==="active"||x==="paused";
export function validatePayload(action:Action,p:unknown,base:CommandBase):p is Record<string,unknown>{
  if(!plain(p))return false;
  switch(action){
    case "creator.status":return exact(p,["value","expected"])&&status(p.value)&&status(p.expected)&&p.value!==p.expected;
    case "creator.toggle":return exact(p,["field","value","expected"])&&TOGGLE_FIELDS.includes(p.field as ToggleField)&&typeof p.value==="boolean"&&typeof p.expected==="boolean"&&p.value!==p.expected;
    case "media.price":return exact(p,["kind","id","value","expected","expected_free"])&&["photo","video"].includes(p.kind as string)&&id(p.id)&&integer(p.value,0,1_000_000)&&isAllowedPaidOrFreePrice(p.value)&&integer(p.expected,0,1_000_000)&&typeof p.expected_free==="boolean"&&(p.value!==p.expected||(p.value===0)!==p.expected_free);
    case "campaign.winback":return exact(p,["value","expected"])&&integer(p.value,1,365)&&integer(p.expected,1,365)&&p.value!==p.expected;
    case "business.name":return exact(p,["first_name","last_name"])&&short(p.first_name,1,64)&&short(p.last_name,0,64);
    case "business.bio":return exact(p,["bio"])&&short(p.bio,0,140);
    case "payout.record":
      if(!exact(p,["amount","currency","paid_on","reference","method"])||!short(p.reference,0,240)||!short(p.method,0,80))return false;
      try{parsePayout({cloneId:base.clone_id,requestId:base.request_id,amount:p.amount,currency:p.currency,paidOn:p.paid_on,reference:p.reference,method:p.method});return true;}catch{return false;}
  }
}
export function commandOf(claims:BridgeClaims,raw:Buffer):Command|null{
  if(raw.length>4096||raw.length===0||!plain(claims.write)||!exact(claims.write,["mode","clone_id","request_id","action","body_sha256"]))return null;
  const proof=claims.write;
  if(typeof proof.body_sha256!=="string"||!/^([a-f0-9]{64})$/.test(proof.body_sha256))return null;
  if(!timingSafeEqual(Buffer.from(proof.body_sha256,"hex"),createHash("sha256").update(raw).digest()))return null;
  let body:unknown;
  try{body=JSON.parse(raw.toString("utf8"));}catch{return null;}
  if(!plain(body)||!id(body.clone_id)||!id(body.request_id)||typeof body.action!=="string"||!Object.hasOwn(COMMAND_CAPABILITY,body.action))return null;
  if(!claims.creator_ids.includes(body.clone_id)||["mode","clone_id","request_id","action"].some(k=>body[k]!==proof[k]))return null;
  const base={clone_id:body.clone_id,request_id:body.request_id,action:body.action as Action};
  if(body.mode==="status"&&exact(body,["mode","clone_id","request_id","action"]))return {...base,mode:"status"};
  if(body.mode!=="execute"||!exact(body,["mode","clone_id","request_id","action","payload"])||!validatePayload(base.action,body.payload,base))return null;
  return {...base,mode:"execute",payload:body.payload};
}
export function writeCapabilityEnabled(action:Action,env=process.env):boolean{
  return env.TELEGRAM_CRM_WRITES_ENABLED==="true"&&(env.TELEGRAM_CRM_WRITE_CAPABILITIES??"").split(",").map(x=>x.trim()).includes(COMMAND_CAPABILITY[action]);
}
