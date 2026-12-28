import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const entry=fileURLToPath(new URL("../node_modules/@bintangtimurlangit/threads-mcp/build/index.js",import.meta.url));
const transport=new StdioClientTransport({command:process.execPath,args:[entry],cwd:process.cwd(),stderr:"pipe"});
const client=new Client({name:"threads-outreach-check",version:"0.1.0"});
try {
  await client.connect(transport);
  const {tools}=await client.listTools();
  console.log("TOOLS",tools.map(x=>x.name).join(","));
  console.log("SEARCH_SCHEMA",JSON.stringify(tools.find(x=>x.name==="search")?.inputSchema));
  for(const name of ["whoami","doctor"]){
    try { const result=await client.callTool({name,arguments:{}}); console.log(name.toUpperCase(),JSON.stringify(result.structuredContent??result.content)); }
    catch(error){console.error(name.toUpperCase()+"_ERROR",error instanceof Error?error.message:String(error));}
  }
} finally { await client.close(); }
