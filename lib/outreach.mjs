import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

export const telegram = 'https://t.me/aleksandr_plykin';
export const ownHandle = 'aleksandr_plykin';
export const contactsPath = 'data/contacts.json';
export const readContacts = () => JSON.parse(fs.readFileSync(contactsPath, 'utf8'));
export const handle = value => String(value ?? '').replace(/^@/, '').toLowerCase();
export function code(url) {
  try { return new URL(url).pathname.match(/\/post\/([\w-]+)\/?$/)?.[1]; } catch { return undefined; }
}
export const duplicate = (rows, post) => rows.some(row => handle(row.author) === handle(post.author) ||
  (code(post.url) && code(row.url) === code(post.url)));
export function contactIndex(rows) {
  const authors = new Set(), codes = new Set();
  const add = row => { if (handle(row.author)) authors.add(handle(row.author)); if (code(row.url)) codes.add(code(row.url)); };
  rows.forEach(add);
  return { add, has: post => authors.has(handle(post.author)) || codes.has(code(post.url)) };
}
export const fresh = (post, days, now = Date.now()) => {
  const age = now - Date.parse(post.created_at);
  return Number.isFinite(age) && age >= 0 && age <= days * 86400000;
};
export const closed = text => /(?:уже\s+(?:наш[её]л|нашли|нашла|решили|выбрали)|(?:уже\s+)?есть\s+исполнитель|(?:специалист|исполнитель|подрядчик)\s+найден[аы]?|вопрос закрыт|не актуально|неактуально|задача закрыта|already found|position filled|no longer looking)/iu.test(text ?? '');
const separateAutomation = text => /(?:ищу|ищем|нужен|нужна|нужно|кто (?:сделает|настроит|поможет)|требуется)[^.!?\n]{0,65}(?:бот[а-яё]*|crm|амосрм|битрикс|интеграц|автоматиз|систем[а-яё]+ запис)|(?:нужно|надо|хочу) (?:автоматизировать|интегрировать|настроить (?:бот|crm))|(?:отдельно|также|ещ[её])[^.!?\n]{0,65}(?:бот|crm|автоматиз|обработк[а-яё]* заявок|запис[ьи] клиентов)/iu.test(text ?? '');
export function obvious(text) {
  if (closed(text)) return true;
  const excluded = /(?:^|\n)\s*(?:предлагаю услуги|оказываю услуги|вакансия|нанимаем в штат|we offer services|we are hiring)|(?:реклама за процент|лиды за процент|commission.only|vk ads|яндекс метрик|таргетолог|таргетированн[а-яё]+ реклам|настройк[а-яё]* реклам|запуст(?:ить|им) реклам|настро(?:ить|йка|ил) реклам|ведение реклам|привлечени[ея] трафик|привести трафик|закупк[а-яё]* трафик|лидогенераци|монтаж[еаё]*|монтаж[её]р|видеоредактор|редактор видео|субтитр|рилс|reels|генераци[яию] (?:видео|изображений|креативов)|ии.мультфильм|анимаци[яию] видео|найти клиент[а-яё]* на сайт|найти клиент[а-яё]* для сайт)/iu;
  return excluded.test(text ?? '') && !separateAutomation(text);
}
export const replyKey = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!?;:,]+$/u, '');
export function validReply(text) {
  if (typeof text !== 'string' || text.length > 500 || text.includes('—')) return false;
  const links = text.match(/https?:\/\/[^\s<>]+/g) ?? [];
  return links.length === 1 && links[0].replace(/[.,!?;:)}\]]+$/u, '') === telegram &&
    /\p{L}{2,}/u.test(text.replace(links[0], ''));
}
// These are search signals only; the operator decides the actual qualification.
export function demandRank(text) {
  if (/ищу (?:людей|клиентов|предпринимателей)[^.!?\n]{0,45}(?:которым|кому) (?:нужен|нужна|нужно|нужны)|(?:заказчику|клиенту) (?:нужен был|нужна была|нужно было|нужны были)|(?:доделываю|заканчиваю|завершил[а]?|сделал[а]?) (?:проект|заказ)|(?:делаю|создаю|разрабатываю) (?:лендинги|сайты|воронки|чат.?боты)|(?:я маркетолог|я таргетолог|я специалист по маркетингу)[^.!?\n]{0,100}(?:ищу клиентов|помогаю|предлагаю)|(?:помогаю бизнесу|помогаю предпринимателям)[^.!?\n]{0,70}(?:маркетинг|воронк|продаж|автоматиз)/iu.test(text ?? '')) return null;
  if (!text || obvious(text) || /ищу работу|ищу тех,? кому|кому (?:нужен|нужна|нужно)|если.{0,35}(?:нужен|нужна|нужно)|(?:делаю|создаю|разрабатываю|собираю|могу собрать|могу сделать) (?:вам |для вас )?(?:сайт|бот|приложен)|сайт знакомств|готов(?:а)? помочь|собираю портфолио|создам для вас|ищу клиентов|беру заказы/iu.test(text)) return null;
  const scope = /чат.?бот|телеграм.?бот|telegram.?bot|(?:^|[^а-яё])бот[а-яё]*(?![а-яё])|\bcrm\b|битрикс|amocrm|yclients|n8n|воронк|автоматиз|интеграц|(?:ии|ai)[ -]?агент|нейросет|искусственн[а-яё]+ интеллект|сайт[а-яё]*|приложен|вайбкод|разработк|маркетинг|маркетолог|стратеги|бренд|(?:^|[^а-яё])ии(?![а-яё])|\bai\b|обращени[яй]|контент.?систем|дашборд|отч[её]тност|сверк[а-яё]* оплат|обработк[а-яё]* заявок|запис[ьи] клиент|crm|booking system|automation|ai agent|website|app development|workflow|reporting|sales process|customer support/i;
  if (!scope.test(text)) return null;
  const request = /(?:ищу|ищем|нужен|нужна|нужно|нужны|кто (?:может|поможет|сделает|настроит)|посоветуйте|кто научит|кто обучит|looking for|need (?:a|an|someone)|who can)/iu;
  const closeToScope = new RegExp(`(?:${request.source})[^.!?\\n]{0,85}(?:${scope.source})|(?:${scope.source})[^.!?\\n]{0,55}(?:${request.source})`, "iu");
  if (closeToScope.test(text) && !/(?:я (?:разрабатываю|делаю|настраиваю)|могу сделать|беру заказы|готов(?:а)? помочь|заказывайте|my services|we build)/iu.test(text)) return 'A';
  if (/(?:хочу|хотим|планируем|требуется|нужно|как (?:сделать|настроить|внедрить|автоматизировать)|want to|planning to|need to)/iu.test(text)) return 'B';
  if (/(?:не (?:работает|успева|получается|справля)|вручную|теря(?:ем|ются)|зависает|сбой|занимает много времени|struggling|doesn't work|manual|missing leads)/iu.test(text)) return 'C';
  return null;
}
export const compareDemand = (a,b) => String(demandRank(a.text)).localeCompare(String(demandRank(b.text))) || Date.parse(b.created_at)-Date.parse(a.created_at);
export function atomicWrite(path, text) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(temp, text, 'utf8'); fs.renameSync(temp, path); }
  finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

// All local browser callers share this lock. A dead owner can be recovered by
// one caller at a time. A live or unverifiable owner is never displaced.
export function acquireLock() {
  const path = 'data/outreach.lock';
  const recovery = `${path}.recovery`;
  const owner = JSON.stringify({ pid: process.pid, token: randomUUID() });
  try { fs.writeFileSync(path, owner, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    fs.writeFileSync(recovery, owner, { flag: 'wx' });
    try {
      const previous = JSON.parse(fs.readFileSync(path, 'utf8'));
      try { process.kill(previous.pid, 0); throw new Error('Threads session is busy'); }
      catch (err) { if (err.code !== 'ESRCH') throw err; }
      fs.unlinkSync(path);
      fs.writeFileSync(path, owner, { flag: 'wx' });
    } finally { fs.unlinkSync(recovery); }
  }
  return () => { if (fs.existsSync(path) && fs.readFileSync(path, 'utf8') === owner) fs.unlinkSync(path); };
}

export function saveContacts(rows) {
  atomicWrite(contactsPath, JSON.stringify(rows, null, 2) + '\n');
}
export function updateStats(rows, state) {
  const path = 'Leads/Общая статистика.md';
  const original = fs.readFileSync(path, 'utf8');
  const parts = original.split(/(?=^Последний прогон |^Прогон )/m);
  const counts = items => ({ public_reply: items.filter(x => x.action === 'public_reply').length,
    reply_uncertain: items.filter(x => x.action === 'reply_uncertain').length,
    reply_failed: items.filter(x => x.action === 'reply_failed').length,
    reply_pending: items.filter(x => x.action === 'reply_pending').length });
  const lines = (items, current = false) => { const n = counts(items); return [
    `Подтверждённых отправок: ${n.public_reply}`, `Неопределённых отправок: ${n.reply_uncertain}`,
    `Неудачных отправок: ${n.reply_failed}`, `Ожидают проверки${current ? ' отправки' : ''}: ${n.reply_pending}`]; };
  const header = ['Общая статистика Threads Outreach', '', `Уникальных контактов: ${new Set(rows.map(x => handle(x.author)).filter(Boolean)).size}`,
    `Уникальных веток: ${new Set(rows.map(x => code(x.url)).filter(Boolean)).size}`, ...lines(rows), '', ''].join('\n');
  const current = rows.filter(x => x.run === state.run);
  const block = [`Последний прогон ${state.run}`, `Поисковых запросов: ${state.queries.length}`,
    `Уникальных результатов: ${state.seen.length}`, `Ошибок MCP: ${state.errors}`, `Проверенных кандидатов: ${state.inspected.length}`,
    `Проверенных пропусков: ${state.skipped}`, `Целевых веток: ${current.length}`,
    ...['A','B','C'].map(tier => `Лидов ${tier}: ${current.filter(x => x.category === tier).length}`), ...lines(current, true), '', ''].join('\n');
  const history = parts.slice(1).filter(part => !part.startsWith(`Последний прогон ${state.run}\n`) && !part.startsWith(`Прогон ${state.run}\n`)).map(part => part.replace(/^Последний прогон /, 'Прогон '));
  atomicWrite(path, header + block + history.join(''));
}
