// Tiny RSS 2.0 / Atom reader (no dependencies).
const decode = s => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
};

function parseFeed(xml, feedUrl) {
  const channel = tag(xml.replace(/<(item|entry)[\s\S]*$/i, ''), 'title') || new URL(feedUrl).hostname;
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map(b => {
    let link = tag(b, 'link');
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ''; }
    const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    return {
      title: tag(b, 'title'),
      link,
      summary: tag(b, 'description') || tag(b, 'summary'),
      published: date ? new Date(date).toISOString() : null,
      source: channel,
    };
  }).filter(i => i.title);
}

export async function fetchNews(feeds) {
  const results = await Promise.allSettled(feeds.map(async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'hearthkeeper/0.1' } });
    if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
    return parseFeed(await res.text(), url).slice(0, 15);
  }));
  const items = results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
  items.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
  const errors = results.filter(r => r.status === 'rejected').map(r => r.reason.message);
  if (!items.length && errors.length) throw new Error(errors.join('; '));
  return { source: 'rss', items: items.slice(0, 30), errors };
}
