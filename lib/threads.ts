import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readRows, writeRows } from "./store";
import { SEARCH_QUERIES } from "./search-queries";
import { acquireLock, contactIndex, code, compareDemand, demandRank, fresh as isFresh, ownHandle, readContacts } from "./outreach.mjs";

export type Lead = { id: string; postId: string; url: string; author: string; text: string; timestamp?: string; context: string; needSignals: string[]; explicitRequest: boolean; confidence: "high"|"medium"|"low"; tier: "A"|"B"|"C"; reason: string; businessSector: string; need: string; replyDraft: string; status: "new"|"contacted"|"dismissed"; createdAt: string };
type McpResult = { content?: Array<{type:string;text?:string}>; structuredContent?: Record<string,unknown>; isError?:boolean };

async function withMcp<T>(run:(client:Client)=>Promise<T>):Promise<T> {
  const release = acquireLock();
  const command = process.execPath;
  const entry = new URL("../node_modules/@bintangtimurlangit/threads-mcp/build/index.js", import.meta.url);
  const transport = new StdioClientTransport({ command, args:[entry.pathname.replace(/^\/(\w:)/,"$1")], cwd:process.cwd(), stderr:"pipe" });
  const client = new Client({name:"threads-outreach",version:"0.1.0"});
  try { await client.connect(transport); const me=await call(client,"whoami"); if((me.structuredContent?.profile as {handle?:string})?.handle!==ownHandle || me.structuredContent?.signed_in!==true) throw new Error("Не подтверждён аккаунт Александра"); return await run(client); }
  catch (error) { throw new Error(`Локальный Threads MCP недоступен: ${error instanceof Error?error.message:String(error)}`); }
  finally { await client.close().catch(()=>undefined); release(); }
}
async function call(client:Client,name:string,args:Record<string,unknown>={}):Promise<McpResult> {
  const result=await client.callTool({name,arguments:args}) as McpResult;
  if(result.isError) throw new Error(result.content?.map(x=>x.text??"").join("\n")||`MCP tool ${name} failed`);
  return result;
}
function unpack(result:McpResult):Record<string,unknown>{ if(result.structuredContent)return result.structuredContent; const block=result.content?.find(x=>x.type==="text")?.text; if(block){try{return JSON.parse(block) as Record<string,unknown>}catch{return {text:block}}} return {}; }
export async function connectionStatus(){ try { return await withMcp(async client=>{const me=unpack(await call(client,"whoami"));const health=unpack(await call(client,"doctor"));return {connected:true,account:me,doctor:health};}); } catch(error){return {connected:false,error:error instanceof Error?error.message:"MCP unavailable"};} }
export async function launchLogin(){const {spawn}=await import("node:child_process");const command=process.platform==="win32"?"node_modules\\.bin\\threads-mcp-login.cmd":"node_modules/.bin/threads-mcp-login";const release=acquireLock();const child=spawn(command,[],{cwd:process.cwd(),detached:true,stdio:"ignore",shell:process.platform==="win32",windowsHide:false});child.once("exit",release);child.once("error",release);child.unref();return {started:true,pid:child.pid};}
function postArray(value:unknown):Record<string,unknown>[] { if(Array.isArray(value))return value as Record<string,unknown>[]; if(value&&typeof value==="object"){const obj=value as Record<string,unknown>;for(const key of ["posts","threads","results","items"])if(Array.isArray(obj[key]))return obj[key] as Record<string,unknown>[]}return[]; }
export async function getLeads(){return readRows<Lead>("leads");}
export async function search(query:string,limit=25){return searchMany([query],limit);}
export async function searchMany(queries:string[]=SEARCH_QUERIES,limit=50){
  const collected=new Map<string,{url:string;author:string;text:string;created_at:string}>();
  const errors:string[]=[];
  const added:Lead[]=[];
  let queriesRun=0, fresh72h=0, freshPosts=0, oldPosts=0;
  await withMcp(async client=>{
    const rows=await getLeads();
    const contacts=contactIndex(readContacts());
    const existing=contactIndex(rows);
    for(const query of [...new Set(queries.map(q=>q.trim().toLowerCase()).filter(Boolean))]){
      queriesRun++;
      try{
        const result=unpack(await call(client,"search",{query,type:"posts",sort:"recent",limit:Math.max(1,Math.min(limit,50))}));
        for(const item of postArray(result.posts)){
          const url=String(item.url??""), id=code(url);
          if(id&&!collected.has(id)) collected.set(id,{url,author:String(item.author??""),text:String(item.text??""),created_at:String(item.created_at??"")});
        }
      }catch(error){errors.push(`${query}: ${error instanceof Error?error.message:String(error)}`);}
    }
    const all=[...collected.values()];
    fresh72h=all.filter(p=>isFresh(p,3)).length;
    freshPosts=all.filter(p=>isFresh(p,14)).length;
    oldPosts=all.length-freshPosts;
    const pool=all.filter(p=>p.author&&p.author!==ownHandle&&!contacts.has(p)&&!existing.has(p)&&demandRank(p.text));
    for(const days of [3,7,14]){
      const candidates=pool.filter(p=>isFresh(p,days)&&!existing.has(p)).sort(compareDemand);
      for(const post of candidates){
        if(existing.has(post)) continue;
        const tier=demandRank(post.text) as Lead["tier"];
        const lead:Lead={id:randomUUID(),postId:code(post.url)!,url:post.url,author:post.author,text:post.text,
          timestamp:post.created_at,context:"",needSignals:[],explicitRequest:tier==="A",confidence:"low",tier,
          reason:"Предварительный сигнал. Требуется проверка источника",businessSector:"",need:"",replyDraft:"",status:"new",createdAt:new Date().toISOString()};
        rows.push(lead); added.push(lead); existing.add(post);
      }
      if(added.length>=10) break;
    }
    await writeRows("leads",rows);
  });
  return {queriesRun,uniquePosts:collected.size,freshPosts,fresh72h,oldPosts,timelineCount:0,commentsRead:0,errors,leads:added};
}
export async function inspectThread(url:string){return withMcp(async c=>({thread:unpack(await call(c,"get_thread",{url})),replies:unpack(await call(c,"get_thread_replies",{url}))}));}
export async function getProfile(handle:string){return withMcp(async c=>({profile:unpack(await call(c,"get_profile",{handle})),threads:unpack(await call(c,"get_user_threads",{handle}))}));}
export async function draftReply(id:string){const lead=(await getLeads()).find(x=>x.id===id);if(!lead)throw new Error("Карточка не найдена");if(!lead.replyDraft.trim())throw new Error("Черновик пуст");return {ready:false,requiresExplicitApproval:true,message:"Публикация отключена до отдельного подтверждения пользователя."};}
export async function getThreadReplies(url:string){return withMcp(c=>call(c,"get_thread_replies",{url}));}
export async function updateLead(id:string,patch:Partial<Lead>){const release=acquireLock();try{const rows=await getLeads();const i=rows.findIndex(x=>x.id===id);if(i<0)throw new Error("Карточка не найдена");rows[i]={...rows[i],...patch,id};await writeRows("leads",rows);return rows[i];}finally{release();}}
export async function logContact(id:string,action:string,note=""){void id; void action; void note; throw new Error("Контакт подтверждается только чтением отправленного ответа в рабочей сессии.");}
