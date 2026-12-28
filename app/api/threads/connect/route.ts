import { NextResponse } from "next/server";
import { connectionStatus, launchLogin } from "@/lib/threads";
export const runtime="nodejs";
export async function GET(){return NextResponse.json(await connectionStatus());}
export async function POST(){try{return NextResponse.json(await launchLogin());}catch(error){return NextResponse.json({error:error instanceof Error?error.message:String(error)},{status:500});}}
