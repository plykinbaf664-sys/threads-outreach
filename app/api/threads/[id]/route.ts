import { NextResponse } from "next/server";
import { logContact, updateLead } from "@/lib/threads";
export const runtime="nodejs";
export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){try{const {id}=await params;const body=await request.json() as {action?:string;note?:string;replyDraft?:string;status?:"new"|"contacted"|"dismissed"};if(body.action)return NextResponse.json(await logContact(id,body.action,body.note));return NextResponse.json(await updateLead(id,{replyDraft:body.replyDraft,status:body.status}));}catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Ошибка обновления"},{status:400});}}
