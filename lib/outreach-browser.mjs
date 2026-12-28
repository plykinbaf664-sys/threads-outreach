import { BASE_URL, onPage, isLoggedIn, resolveOwnHandle, closeContext } from '../node_modules/@bintangtimurlangit/threads-mcp/build/browser/session.js';
import { registerReadTools } from '../node_modules/@bintangtimurlangit/threads-mcp/build/tools/read.js';
import { registerWriteTools } from '../node_modules/@bintangtimurlangit/threads-mcp/build/tools/write.js';

export const defaultQueries = [
  'нужна воронка', 'ищу специалиста по воронкам', 'автоворонка', 'нужен чат бот',
  'ищу маркетолога', 'нужна стратегия', 'нужен сайт', 'ищу вайбкодера', 'нужна CRM',
  'автоматизация бизнеса', 'внедрить ИИ', 'собрать ИИ', 'нужен ИИ агент', 'ИИ сотрудники',
  'обучение ИИ', 'консультация по ИИ', 'автоматизация контента', 'кто может разработать',
  'кто может настроить', 'посоветуйте специалиста',
];

// Executed in the page, using rendered text and timestamp permalinks only.
export function extractSearchCards() {
  const permalink = anchor => {
    const url = new URL(anchor.href, location.href);
    if (!/^(?:www\.)?threads\.(?:net|com)$/.test(url.hostname)) return null;
    return url.pathname.match(/^\/@([\w.]+)\/post\/([\w-]+)\/?$/);
  };
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  const cards = [];
  for (const time of document.querySelectorAll('time[datetime]')) {
    const anchor = time.closest('a[href]');
    const match = anchor && permalink(anchor);
    if (!match || !visible(time)) continue;
    const cardSelector = 'article,[role="article"],[data-pressable-container="true"]';
    const textSelector = 'div[dir="auto"],span[dir="auto"]';
    const profilePath = `/@${match[1].toLowerCase()}`;
    let text = '';
    for (let parent = anchor.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const links = [...parent.querySelectorAll('a[href*="/post/"]')].map(permalink).filter(Boolean);
      if (links.some(link => link[2] !== match[2])) break;
      const authorLink = [...parent.querySelectorAll('a[href]')].some(link => {
        const url = new URL(link.href, location.href);
        return /^(?:www\.)?threads\.(?:net|com)$/.test(url.hostname) && url.pathname.replace(/\/$/,'').toLowerCase() === profilePath;
      });
      if (!parent.matches(cardSelector) && !authorLink) continue;
      const parts = [...parent.querySelectorAll(textSelector)].filter(node => {
        const control = node.closest('a,button,[role="button"]');
        return visible(node) && (!control || control === parent || !parent.contains(control)) && !node.querySelector(textSelector);
      });
      text = parts.map(node => node.innerText.trim()).filter(value => value && value !== match[1] && value !== time.innerText.trim() &&
        !/^(?:translate|see translation|перевести|показать перевод|\d+\s*\/\s*\d+)$/iu.test(value)).join('\n');
      if (text) break;
    }
    if (!text) continue;
    cards.push({author:match[1],url:`https://www.threads.com/@${match[1]}/post/${match[2]}`,created_at:time.dateTime,text});
  }
  return {posts:cards, restriction:[...document.querySelectorAll('[role="dialog"],[role="alert"]')].filter(visible).map(el=>el.innerText).join('\n')};
}

export function createBrowserAdapter() {
  const callbacks = new Map();
  const registration = {registerTool(name, _schema, callback) {
    if (['get_thread','reply_to_thread'].includes(name)) callbacks.set(name, callback);
  }};
  registerReadTools(registration);
  registerWriteTools(registration);
  return {
    async auth() { return await isLoggedIn() && await resolveOwnHandle(); },
    async search(query) {
      return onPage(async page => {
        await page.goto(`${BASE_URL}/search?q=${encodeURIComponent(query)}&serp_type=default&filter=recent`, {waitUntil:'domcontentloaded',timeout:25000});
        await page.locator('time[datetime]').first().waitFor({state:'visible',timeout:5000}).catch(()=>{});
        const posts = new Map();
        for (let batch=0; batch<3; batch++) {
          const result = await page.evaluate(extractSearchCards);
          if (/temporarily restricted|try again later|rate.limit|spam|blocked|not signed in|log in to continue|checkpoint|challenge required/i.test(result.restriction)) throw new Error(result.restriction);
          if (/\/login|\/challenge|\/checkpoint/i.test(page.url())) throw new Error('Not signed in or checkpoint');
          const before = posts.size;
          for (const post of result.posts) posts.set(post.url,post);
          if (batch === 2 || (batch > 0 && posts.size === before)) break;
          await page.mouse.wheel(0, 1300);
          await page.waitForTimeout(700);
        }
        return [...posts.values()];
      });
    },
    async source(url) {
      const result = await callbacks.get('get_thread')({url});
      if (result.isError || !result.structuredContent?.post) throw new Error(result.content?.[0]?.text || 'Source unavailable');
      return result.structuredContent.post;
    },
    async reply(url,text) {
      const result = await callbacks.get('reply_to_thread')({url,text});
      const message = result.content?.[0]?.text ?? '';
      if (result.isError || !message.startsWith('✅ Replied:')) throw new Error(message.split('\n\n⏳')[0] || 'No successful reply acknowledgement');
      return message;
    },
    close:closeContext,
  };
}
