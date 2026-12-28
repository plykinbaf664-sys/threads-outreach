import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createBrowserAdapter, defaultQueries } from '../lib/outreach-browser.mjs';
import { acquireLock, atomicWrite, code, duplicate, fresh, handle, ownHandle, readContacts,
  saveContacts, updateStats, validReply, demandRank, compareDemand, replyKey } from '../lib/outreach.mjs';

const statePath = 'data/outreach-state.json';
const targetCount = 10;
const maxQueries = 40;
const maxAttempts = 25;
const normalize = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const blocked = /temporarily restricted|try again later|rate.limit|spam|blocked|not signed in|not logged in|checkpoint|challenge required|log in to continue/i;
const canonical = url => typeof url === 'string' && url.match(/^https:\/\/(?:www\.)?threads\.(?:com|net)\/@([\w.]+)\/post\/([\w-]+)\/?$/);

export async function main(adapter = createBrowserAdapter(), argv = process.argv.slice(2)) {
  const [mode, suppliedRun, resumeAfter] = argv;
  let run = suppliedRun;
  if (!['--dry','--send'].includes(mode) || (run !== undefined && !/^[\w-]{8,40}$/.test(run))) throw new Error('Usage: npm run outreach -- --dry|--send [unique-run-id]');
  const dry = mode === '--dry';
  const started = Date.now();
  const timings = {auth:0,search:0,qualify:0,source:0,publish:0,journal:0,close:0};
  const timed = async (stage, fn) => { const begin = Date.now(); try { return await fn(); } finally { timings[stage] += Date.now()-begin; } };
  const output = value => console.log(JSON.stringify(value));
  const release = acquireLock();
  let state = {run,started,queries:[],seen:[],queue:[],inspected:[],done:[],presented:[],presentedAuthors:{},days:3,errors:0,skipped:0,drafts:[],reason:null};
  let contacts = [], input, authenticated = false, resumed = false, consecutiveErrors = 0;
  const authors = new Set(), codes = new Set(), replyTexts = new Set();
  const index = row => { authors.add(handle(row.author)); codes.add(code(row.url)); if (row.text) replyTexts.add(replyKey(row.text)); };
  const historical = post => authors.has(handle(post.author)) || codes.has(code(post.url));
  const current = () => dry ? [] : contacts.filter(row=>row.run===run);
  const confirmed = () => current().filter(row=>row.action==='public_reply' && code(row.replyUrl));
  const accepted = () => {
    const unique = [];
    for (const row of current()) if ((row.action==='public_reply' && code(row.replyUrl) || row.sendOnly && row.submittedAt) && !duplicate(unique,row)) unique.push(row);
    return unique;
  };
  const count = () => dry ? state.drafts.length : accepted().length;
  const reached = () => count() >= targetCount;
  const persist = () => { if (!dry) atomicWrite(statePath,JSON.stringify(state)); };
  const save = async () => timed('journal',()=>{saveContacts(contacts); persist();});
  const fail = error => {
    state.errors++;
    if (blocked.test(String(error))) { state.restricted = true; state.reason = 'Account restriction: '+String(error); }
    else if (++consecutiveErrors >= 5) state.reason = 'Repeated failures: '+String(error);
  };
  const eligible = post => canonical(post.url) && handle(canonical(post.url)[1])===handle(post.author) &&
    handle(post.author)!==ownHandle && !historical(post) && !duplicate(state.drafts,post) &&
    !state.done.includes(code(post.url)) && fresh(post,state.days) && demandRank(post.text);
  function candidates() {
    const selected = [];
    for (const post of [...state.queue].sort(compareDemand)) {
      if (!eligible(post) || state.presented.includes(code(post.url)) || duplicate(selected,post)) continue;
      const prior = state.presentedAuthors[handle(post.author)];
      if (prior && demandRank(post.text) >= prior) continue;
      selected.push(post);
    }
    state.presented.push(...selected.map(p=>code(p.url)));
    for (const post of selected) state.presentedAuthors[handle(post.author)] = demandRank(post.text);
    return selected.map(post=>({...post,signal:demandRank(post.text)}));
  }
  async function search(queries) {
    for (const query of queries) {
      const key = normalize(query).toLowerCase();
      if (!key || state.queries.includes(key) || state.reason || state.queries.length>=maxQueries) continue;
      state.queries.push(key);
      try {
        const posts = await timed('search',()=>adapter.search(key));
        consecutiveErrors = 0;
        for (const post of posts) {
          const id = code(post.url);
          if (!id || state.seen.includes(id)) continue;
          state.seen.push(id);
          if (fresh(post,14) && demandRank(post.text) && !historical(post)) state.queue.push(post);
        }
      } catch (error) { fail(error); output({query,error:String(error)}); }
      persist();
    }
    output({days:state.days,candidates:candidates(),queriesRemaining:maxQueries-state.queries.length});
  }
  async function qualify(command) {
    const {url,category,need,text} = command;
    const target = canonical(url), id = code(url);
    if (!target || historical({author:target[1],url}) || handle(target[1])===ownHandle || state.done.includes(id) ||
      !['A','B','C'].includes(category) || !normalize(need) || !validReply(text) || replyTexts.has(replyKey(text))) {
      output({skipped:'Invalid, repeated reply, duplicate or unverified qualification',url}); return;
    }
    let post = state.queue.find(p=>code(p.url)===id && handle(p.author)===handle(target[1]));
    if (!post && command.explicitTarget===true) {
      try { post = await timed('source',()=>adapter.source(url)); consecutiveErrors=0; }
      catch (error) { fail(error); output({url,error:String(error)}); return; }
    }
    if (!post || code(post.url)!==id || handle(post.author)!==handle(target[1]) || !eligible(post)) {
      state.done.push(id); state.skipped++; output({skipped:'Closed, stale, duplicate or unverifiable source',url}); return;
    }
    if (!state.inspected.includes(id)) state.inspected.push(id);
    const row = {author:post.author,url:post.url,sourceDate:post.created_at,quote:post.text,category,context:need,text,run,explicitTarget:true,sendOnly:true};
    state.done.push(id);
    if (dry) { state.drafts.push(row); replyTexts.add(replyKey(text)); output({qualified:{author:row.author,url:row.url,need}}); return; }
    Object.assign(row,{action:'reply_pending',createdAt:new Date().toISOString()});
    contacts.push(row); index(row); await save();
    try {
      await timed('publish',()=>adapter.reply(row.url,text));
      consecutiveErrors=0;
      row.submittedAt = new Date().toISOString();
      row.error = 'MCP accepted, readback omitted at user request';
    } catch (error) { fail(error); row.error=String(error); }
    row.action='reply_uncertain'; row.updatedAt=new Date().toISOString();
    await save();
    output({author:row.author,url:row.url,action:row.action,submittedAt:row.submittedAt,submitted:accepted().length,error:row.error});
  }
  try {
    contacts=readContacts(); contacts.forEach(index);
    if (!run) {
      const previous = !dry && fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath,'utf8')) : null;
      run = previous && (!previous.reason || previous.restricted) ? previous.run : `outreach-${Date.now()}`;
      state.run = run;
    }
    if (!dry && fs.existsSync(statePath)) {
      const previous=JSON.parse(fs.readFileSync(statePath,'utf8'));
      if (previous.run===run) { resumed=true; state={...state,...previous,presented:[],presentedAuthors:{}}; }
      if (reached()) { state.reason='10 accepted submissions including verified contacts'; return; }
      if (previous.restricted && previous.run!==run) throw new Error('Resume the restricted run before starting another');
      if (previous.restricted && (!resumeAfter || !Number.isFinite(Date.parse(resumeAfter)) || Date.parse(resumeAfter)>Date.now())) throw new Error('Account restricted; resume only after the platform cooldown expires (provide expiry ISO timestamp)');
      if (!resumed && !previous.reason) throw new Error('Resume unfinished run '+previous.run);
      if (resumed) { state.reason=null; state.restricted=false; }
    }
    if (reached()) { state.reason='10 accepted submissions including verified contacts'; return; }
    if (!dry && contacts.some(row=>row.run===run) && !resumed) throw new Error('Use a new run identifier');
    if (current().length>=maxAttempts) { state.reason='Attempt limit reached'; return; }
    if (handle(await timed('auth',()=>adapter.auth()))!==ownHandle) throw new Error('Incorrect or unverified account');
    authenticated=true;
    output({ready:true,run,dry,days:state.days,confirmed:confirmed().length,submitted:accepted().length,candidates:candidates(),defaultQueries});
    input=createInterface({input:process.stdin});
    for await (const line of input) {
      if (reached() || state.reason) break;
      try {
        const command=JSON.parse(line);
        if (command.op==='finish') { if (!normalize(command.reason)) { output({error:'Provide a reason for ending the incomplete run'}); continue; } state.reason=command.reason; }
        else if (command.op==='search') await search(Array.isArray(command.queries)?command.queries:defaultQueries.filter(q=>!state.queries.includes(q.toLowerCase())).slice(0,4));
        else if (command.op==='widen') {
          if (state.days===14) output({error:'14-day window already active'});
          else { state.days=state.days===3?7:14; output({days:state.days,candidates:candidates()}); }
        } else if (command.op==='skip') {
          const id=code(command.url); if (id&&!state.done.includes(id)) { state.done.push(id); state.skipped++; }
        } else if (command.op==='qualify') {
          for (const decision of Array.isArray(command.decisions)?command.decisions:[command]) {
            if (reached() || state.reason || current().length>=maxAttempts) break;
            const begin=Date.now(), prior=timings.source+timings.publish+timings.journal;
            await qualify(decision);
            timings.qualify+=Math.max(0,Date.now()-begin-(timings.source+timings.publish+timings.journal-prior));
          }
        } else output({error:'Unknown command'});
        persist();
      } catch (error) { state.reason=String(error); }
      if (reached()) state.reason=dry?'10 simulated qualifications':'10 accepted submissions including verified contacts';
      else if (current().length>=maxAttempts) state.reason='Attempt limit reached';
      if (state.reason) break;
    }
  } catch (error) { state.reason=String(error); }
  finally {
    input?.close(); process.stdin.pause(); process.stdin.unref?.();
    state.reason??='Input closed before target reached';
    try {
      if (authenticated) { persist(); if (!dry) updateStats(contacts,state); }
      try { await timed('close',()=>adapter.close()); } catch (error) { state.errors++; state.closeError=String(error); }
      const elapsed=Date.now()-started;
      output({report:{run,dry,elapsedSeconds:elapsed/1000,timingSeconds:Object.fromEntries([...Object.entries(timings),['other',Math.max(0,elapsed-Object.values(timings).reduce((a,b)=>a+b,0))]].map(([k,v])=>[k,v/1000])),
        queries:state.queries.length,results:state.seen.length,checked:state.inspected.length,skipped:state.skipped,errors:state.errors,
        qualified:dry?state.drafts.length:current().length,simulated:dry?state.drafts.length:undefined,confirmed:confirmed().length,submitted:accepted().length,
        uncertain:current().filter(r=>['reply_pending','reply_uncertain'].includes(r.action)).length,failed:current().filter(r=>r.action==='reply_failed').length,
        contacts:accepted().map(({author,url,context,replyUrl,submittedAt})=>({author,url,need:context,replyUrl,submittedAt})),
        drafts:dry?state.drafts.map(({author,url,context})=>({author,url,need:context})):undefined,complete:reached(),reason:state.reason,closeError:state.closeError}});
    } finally { release(); }
  }
}

if (import.meta.url===pathToFileURL(process.argv[1]).href) await main();
