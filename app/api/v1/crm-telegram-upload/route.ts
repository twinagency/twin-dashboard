import {handleTelegramUpload} from "@/lib/crm-telegram-upload";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(request:Request){return handleTelegramUpload(request);}
