import fs from 'node:fs';

const urls = [
  'https://www.buzzfeed.com/chelseamarshall/ultimate-showdown',
  'https://www.buzzfeed.com/hattiesoykan/the-ultimate-book-vs-movie-showdown',
  'https://www.buzzfeed.com/perpetua/indie-band-showdown',
  'https://www.buzzfeed.com/matwhitehead/bake-off-showdown',
  'https://www.buzzfeed.com/sarahaspler/would-you-rather-italian-food-showdown'
];

function extractNextData(html) {
  const m = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

function deepFind(obj, pred, depth = 0, seen = new Set()) {
  if (obj == null || depth > 8) return [];
  if (typeof obj !== 'object') return [];
  if (seen.has(obj)) return [];
  seen.add(obj);

  const found = [];
  if (pred(obj)) found.push(obj);

  if (Array.isArray(obj)) {
    for (const v of obj) found.push(...deepFind(v, pred, depth + 1, seen));
    return found;
  }

  for (const v of Object.values(obj)) found.push(...deepFind(v, pred, depth + 1, seen));
  return found;
}

for (const url of urls) {
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 showdown-inspector/1.0',
        'accept': 'text/html,*/*',
      }
    });
    const html = await res.text();
    const nd = extractNextData(html);

    const buzz = nd?.props?.pageProps?.buzz;
    const subBuzzes = Array.isArray(buzz?.sub_buzzes) ? buzz.sub_buzzes : [];
    const bfpTypes = [];
    for (const sb of subBuzzes) {
      const t = sb?.bfp_data?.data?.type;
      if (t) bfpTypes.push(t);
    }

    const hasShowdownWord = /showdown|faceoff|bracket/i.test(html);

    const candidates = deepFind(nd, (x) => {
      if (!x || typeof x !== 'object') return false;
      if (typeof x.type === 'string' && /showdown|faceoff|bracket/i.test(x.type)) return true;
      if (Array.isArray(x.subjects) && x.subjects.length > 0) return true;
      if (Array.isArray(x.items) && x.items.length > 0 && (x.theme || x.should_randomize != null)) return true;
      return false;
    });

    const scriptGlobals = [];
    if (/__SHOWDOWN_DATA__/i.test(html)) scriptGlobals.push('__SHOWDOWN_DATA__');
    if (/__INITIAL_STATE__/i.test(html)) scriptGlobals.push('__INITIAL_STATE__');
    if (/__NEXT_DATA__/i.test(html)) scriptGlobals.push('__NEXT_DATA__');

    console.log(JSON.stringify({
      url,
      status: res.status,
      hasShowdownWord,
      bfpTypes,
      subBuzzCount: subBuzzes.length,
      candidateObjects: candidates.length,
      scriptGlobals,
    }, null, 2));
  } catch (e) {
    console.log(JSON.stringify({ url, error: String(e?.message || e) }, null, 2));
  }
}
