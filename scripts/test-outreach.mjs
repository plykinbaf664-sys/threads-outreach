import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { extractSearchCards } from '../lib/outreach-browser.mjs';
import { acquireLock, atomicWrite, duplicate, fresh, closed, obvious, validReply, updateStats, demandRank, replyKey } from '../lib/outreach.mjs';

const now = Date.now();
const post = age => ({ created_at: new Date(now - age * 86400000).toISOString() });
assert(fresh(post(3), 3, now));
assert(!fresh(post(4), 3, now));
assert(fresh(post(4), 7, now));
assert(fresh(post(13), 14, now));
assert(!fresh(post(15), 14, now));
assert(!fresh(post(-1), 14, now));
assert(!fresh({}, 14, now));
const rows = [{ author: 'User', url: 'https://www.threads.com/@User/post/code1', action: 'public_reply', run: 'old' },
  { author: 'Second', url: 'https://www.threads.com/@Second/post/code2', action: 'reply_uncertain', run: 'new' }];
assert(duplicate(rows, { author: '@USER', url: 'https://www.threads.com/@USER/post/other' }));
assert(duplicate(rows, { author: 'different', url: 'https://threads.com/@User/post/code1?ref=1' }));
assert(!duplicate(rows, { author: 'different', url: 'https://threads.com/@different/post/new' }));
assert(closed('Уже нашли специалиста!'));
assert(closed('У меня уже есть исполнитель, спасибо всем'));
assert(closed('Спасибо, специалист найден'));
assert(obvious('Предлагаю услуги по CRM'));
assert(validReply('Могу помочь. Напишите https://t.me/aleksandr_plykin'));
assert(!validReply('https://t.me/aleksandr_plykin_fake'));
assert(!validReply('https://t.me/aleksandr_plykin https://other.com'));
assert(!validReply('https://t.me/aleksandr_plykin'));
assert(validReply('Напишите https://t.me/aleksandr_plykin.'));
assert.equal(replyKey('Напишите  https://t.me/aleksandr_plykin.'),replyKey('напишите https://t.me/aleksandr_plykin'));
for (const text of ['Нужен специалист по настройке рекламы на сайт','Ищу видеоредактора для монтажа сайта и reels','Нужно найти клиента на сайт','Ищу таргетолога, чтобы привести трафик на сайт']) assert.equal(demandRank(text),null,text);
assert.equal(demandRank('Ищу таргетолога. Отдельно нужен бот для обработки заявок в CRM.'),'A');
for (const text of ['Ищу вайбкодера','Кто может разработать приложение?','Ищу маркетолога для разработки стратегии','Кто научит ИИ?', 'Ищу спеца по AI-автоматизации','Ищу разработчика бота, пишите в лс','Нужен одностраничный сайт для записи пациентов. Кто возьмётся?']) assert.equal(demandRank(text),'A',text);
for (const text of ['Среди Вас есть те, кому нужен сайт до Нового года? Готов помочь с этим','Ищу тех, кому нужен одностраничный сайт ... Создам для вас сайт за 5000','Ищу работу бизнес ассистентом удаленно','Если вам или кому-то из знакомых нужен сайт, напишите мне. Я сейчас собираю портфолио']) assert.equal(demandRank(text),null,text);

const cwd = process.cwd();
const tmp = fs.mkdtempSync(path.join(cwd, 'outreach-test-'));
try {
  process.chdir(tmp);
  fs.mkdirSync('data'); fs.mkdirSync('Leads');
  const release = acquireLock();
  assert.throws(acquireLock, /busy/);
  release(); acquireLock()();
  atomicWrite('data/contacts.json', JSON.stringify(rows));
  assert.deepEqual(JSON.parse(fs.readFileSync('data/contacts.json', 'utf8')), rows);
  const stats = 'Leads/Общая статистика.md';
  fs.writeFileSync(stats, 'Сводка\nПоследний прогон old\nПодтверждённых отправок: 1\n');
  const state = { run: 'new', queries: ['crm'], seen: ['code2'], errors: 0, inspected: ['code2'], skipped: 0 };
  updateStats(rows, state); updateStats(rows, state);
  const output = fs.readFileSync(stats, 'utf8');
  assert.match(output, /Уникальных контактов: 2/);
  assert.match(output, /Последний прогон new[\s\S]*Подтверждённых отправок: 0\nНеопределённых отправок: 1/);
  assert.equal(output.match(/Последний прогон new/g).length, 1);
  assert.match(output, /Прогон old/);
  fs.unlinkSync(stats); fs.unlinkSync('data/contacts.json');
  fs.rmdirSync('data'); fs.rmdirSync('Leads');
} finally { process.chdir(cwd); fs.rmdirSync(tmp); }
assert.equal(demandRank('Нужна стратегия продвижения для моего бизнеса'),'A');
assert.equal(demandRank('Ищу людей, которым нужен сайт) Делаю лендинги на заказ'),null);
assert.equal(demandRank('Доделываю проект. Заказчику нужен был чат-бот'),null);
assert.equal(demandRank('Ищу специалиста, который сделает чат-бот для моего бизнеса'),'A');

// A small rendered-DOM fixture with a timestamp-free adjacent card. The
// original implementation climbed into the wrapper and attributed both texts.
function element(tag, attrs={}, children=[], innerText='') {
  const node = {tag, attrs, children, innerText, parentElement:null, href:attrs.href, dateTime:attrs.datetime,
    getClientRects:()=>[{}],
    matches(selector) {
      return selector.split(',').some(part=>{
        const name=part.match(/^[a-z]+/i)?.[0];
        if (name && name!==tag) return false;
        const attr=part.match(/\[([^=\]*]+)(\*?=)?"?([^"\]]*)"?\]/);
        if (!attr) return true;
        if (!(attr[1] in attrs)) return false;
        return !attr[2] || (attr[2]==='*='?attrs[attr[1]].includes(attr[3]):attrs[attr[1]]===attr[3]);
      });
    },
    querySelectorAll(selector) { return children.flatMap(child=>[...(child.matches(selector)?[child]:[]),...child.querySelectorAll(selector)]); },
    querySelector(selector) {return this.querySelectorAll(selector)[0];},
    closest(selector) { for(let n=this;n;n=n.parentElement) if(n.matches(selector)) return n; return null; },
    contains(other) {for(let n=other;n;n=n.parentElement) if(n===this)return true; return false;},
  };
  for (const child of children) child.parentElement=node;
  return node;
}
const renderedText = value => element('div',{dir:'auto'},[],value);
const stamp = (author,id) => element('a',{href:`https://www.threads.com/@${author}/post/${id}`},[element('time',{datetime:new Date(now-1000).toISOString()},[],'1d')]);
const profile = author => element('a',{href:`https://www.threads.com/@${author}`},[],author);
const actualCard = element('div',{},[profile('buyer'),stamp('buyer','original'),renderedText('Original author text'),renderedText('Translate'),renderedText('1 / 9')]);
const adjacentCard = element('div',{},[renderedText('Unrelated adjacent card text')]);
const unmarked = element('div',{},[stamp('unknown','unmarked'),renderedText('Unverified text')]);
const wrapper = element('div',{},[actualCard,adjacentCard,unmarked]);
const body = element('body',{},[wrapper]);
try {
  globalThis.document={body,querySelectorAll:selector=>body.querySelectorAll(selector)};
  globalThis.location={href:'https://www.threads.com/search'};
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  const cards=extractSearchCards().posts;
  assert.equal(cards.length,1);
  assert.equal(cards[0].text,'Original author text');
  assert.equal(cards[0].url,'https://www.threads.com/@buyer/post/original');
} finally { delete globalThis.document; delete globalThis.location; delete globalThis.getComputedStyle; }
console.log('Outreach guardrails and statistics passed');

// Exercise the same runner with an injected fake adapter in a separate cwd.
const mock = fs.mkdtempSync(path.join(cwd,'outreach-test-'));
try {
  fs.mkdirSync(path.join(mock,'data')); fs.mkdirSync(path.join(mock,'Leads'));
  const journal=path.join(mock,'data','contacts.json');
  fs.writeFileSync(journal,'[]');
  fs.writeFileSync(path.join(mock,'Leads','Общая статистика.md'),'Сводка\n');
  const posts=Array.from({length:14},(_,i)=>({author:`buyer${i}`,url:`https://www.threads.com/@buyer${i}/post/id${i}`,text:`Нужен сайт для записи клиентов ${i}`,created_at:new Date(now-10000).toISOString()}));
  fs.writeFileSync(path.join(mock,'posts.json'),JSON.stringify(posts));
  const decisions=posts.map((p,i)=>({url:p.url,category:'A',need:`Настройка записи ${i}`,text:`Могу настроить запись в системе ${i}. Напишите https://t.me/aleksandr_plykin`}));
  const session=path.join(cwd,'reports','outreach-session-20261203.mjs');
  const entry=path.join(mock,'fixture.mjs');
  fs.writeFileSync(entry,`import fs from 'node:fs'; import { main } from ${JSON.stringify(new URL('file:///'+session.replaceAll('\\','/')).href)};
const posts=JSON.parse(fs.readFileSync('posts.json')); const record=x=>fs.appendFileSync('calls.log',x+'\\n');
await main({auth:async()=>{record('auth');return 'aleksandr_plykin'},search:async()=>{record('search');return posts},source:async url=>{record('source');return posts.find(p=>p.url===url)},reply:async(url)=>{record('reply '+url);if(url.endsWith('/id0'))throw Error('uncertain acknowledgement')},close:async()=>{record('close')}},process.argv.slice(2));`);
  function runMock(commands, mode='--send', run='mock-run-01') {
    const r=spawnSync(process.execPath,[entry,mode,run],{cwd:mock,input:commands.map(x=>JSON.stringify(x)).join('\n')+'\n',encoding:'utf8',timeout:30000});
    assert.equal(r.status,0,r.stderr||String(r.error));
    return r.stdout.trim().split('\n').map(JSON.parse).find(x=>x.report).report;
  }
  const before=fs.readFileSync(journal,'utf8');
  const dryReport=runMock([{op:'search',queries:['нужен сайт']},{op:'qualify',decisions}], '--dry','mock-dry-01');
  assert.equal(dryReport.simulated,10); assert(dryReport.complete); assert.equal(fs.readFileSync(journal,'utf8'),before);
  assert(!fs.readFileSync(path.join(mock,'calls.log'),'utf8').includes('reply '));
  fs.writeFileSync(path.join(mock,'calls.log'),'');
  const first=runMock([{op:'search',queries:['нужен сайт']},{op:'qualify',decisions:decisions.slice(0,4)}]);
  assert.equal(first.submitted,3); assert.equal(first.uncertain,4); assert(!first.complete);
  const second=runMock([{op:'qualify',decisions:[decisions[0],{...decisions[4],text:decisions[1].text},...decisions.slice(4)]}]);
  assert.equal(second.submitted,10); assert.equal(second.uncertain,11); assert(second.complete); assert.equal(second.confirmed,0);
  let calls=fs.readFileSync(path.join(mock,'calls.log'),'utf8');
  assert.equal(calls.match(/^reply /gm).length,11); assert(!calls.includes('source'));
  fs.writeFileSync(path.join(mock,'calls.log'),'');
  const done=runMock([]); assert(done.complete); assert.equal(done.submitted,10);
  calls=fs.readFileSync(path.join(mock,'calls.log'),'utf8'); assert(!calls.includes('auth')); assert(!calls.includes('reply '));
  const saved=JSON.parse(fs.readFileSync(journal)); assert.equal(saved.length,11); assert.equal(new Set(saved.map(row=>row.url)).size,11);
  console.log('Mock DOM batch, dry isolation, uncertain acknowledgement, resume and immediate stop-at-10 passed');
} finally {
  assert.equal(path.dirname(fs.realpathSync(mock)),fs.realpathSync(cwd));
  assert(path.basename(mock).startsWith('outreach-test-'));
  fs.rmSync(mock,{recursive:true,force:true});
}
