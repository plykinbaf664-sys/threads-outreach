import { getContext, BASE_URL } from "../node_modules/@bintangtimurlangit/threads-mcp/build/browser/session.js";
const context=await getContext(false);
const page=context.pages().find(item=>!item.isClosed())??await context.newPage();
await page.goto(BASE_URL,{waitUntil:"domcontentloaded",timeout:60000});
console.log("Threads открыт в локальном CloakBrowser. Для закрытия окна нажмите Ctrl+C здесь.");
await new Promise(()=>{});
