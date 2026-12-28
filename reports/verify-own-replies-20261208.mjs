import fs from 'node:fs';
import { getPage, getContext } from '../node_modules/@bintangtimurlangit/threads-mcp/build/browser/session.js';

const contacts = JSON.parse(fs.readFileSync('data/contacts.json', 'utf8'));
const activeRun = contacts.filter(contact => contact.run === '20261208');
const expected = activeRun.map(({ author, url, text }) => ({ author, url, text }));

try {
  const page = await getPage();
  await page.goto('https://www.threads.com/@aleksandr_plykin/replies', {
    waitUntil: 'domcontentloaded', timeout: 45000,
  });
  await page.locator('a[href*="/@aleksandr_plykin/post/"]').first()
    .waitFor({ timeout: 15000 }).catch(() => null);
  const verified = new Map();
  for (let pass = 0; pass < 7; pass++) {
    const unchecked = expected.filter(contact => !verified.has(contact.author));
    const found = await page.evaluate(contacts => {
      const normalize = (value = '') => value.replace(/https?:\/\//g, '').replace(/\s+/g, ' ').trim();
      const matches = (visible, expected) => {
        const text = normalize(visible);
        const words = normalize(expected).split(' ');
        return text.includes(words.slice(0, 13).join(' ')) && text.includes('t.me/aleksandr_plykin');
      };
      const postLinks = [...document.querySelectorAll('a[href*="/post/"]')].filter(link => link.innerText.trim());
      const ownLinks = postLinks.filter(link => link.href.includes('/@aleksandr_plykin/post/'));
      const codeOf = url => new URL(url).pathname.split('/').filter(Boolean).at(-1);
      return contacts.flatMap(contact => {
        const match = ownLinks.find(link => {
          for (let group = link; group && group !== document.body; group = group.parentElement) {
            const ownCodes = new Set(ownLinks.filter(candidate => group.contains(candidate))
              .map(candidate => codeOf(candidate.href)));
            if (ownCodes.size > 1) break;
            if (!matches(group.innerText, contact.text)) continue;
            const sourceLinks = [...group.querySelectorAll('a[href*="/post/"]')];
            if (sourceLinks.some(source => codeOf(source.href) === codeOf(contact.url))) return true;
          }
          const index = postLinks.indexOf(link);
          const source = postLinks[index - 1];
          if (!source || codeOf(source.href) !== codeOf(contact.url)) return false;
          const range = document.createRange();
          range.setStartAfter(link);
          const next = postLinks[index + 1];
          if (next) range.setEndBefore(next);
          else range.setEndAfter(document.body.lastChild);
          return matches(range.toString(), contact.text);
        });
        return match ? [{ author: contact.author, url: contact.url, replyUrl: match.href,
          publishedAt: match.querySelector('time')?.dateTime }] : [];
      });
    }, unchecked);
    for (const match of found) verified.set(match.author, match);
    if (verified.size === expected.length) break;
    const tail = page.locator('a[href*="/@aleksandr_plykin/post/"]').last();
    if (!await tail.count()) break;
    await tail.scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => null);
    await page.mouse.wheel(0, 950);
    await page.waitForTimeout(750);
  }
  const visible = await page.locator('a[href*="/@aleksandr_plykin/post/"]').count();
  const signals = await page.evaluate(contacts => {
    const text = document.body.innerText.replace(/\s+/g, ' ');
    return contacts.filter(contact => text.includes(contact.text.split(/\s+/).slice(0, 8).join(' ')))
      .map(contact => contact.author);
  }, expected);
  console.log(JSON.stringify({ checked: expected.length, visible, signals, url: page.url(), verified: [...verified.values()] }));
} finally {
  const context = await getContext().catch(() => null);
  await context?.close();
}
