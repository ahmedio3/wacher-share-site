// Serves /show/{movie|tv|mal}/{id} with real Open Graph / Twitter metadata so a
// shared link previews with its poster, name and year instead of a blank card.
//
// The SPA is untouched: this returns the same index.html with the meta block
// between the markers replaced. Title data comes from the existing resolve
// endpoint, so there is one data path, and the HTML is cached like it is.

const MARK_START = '<!-- meta:start -->';
const MARK_END = '<!-- meta:end -->';
const DEFAULT_IMAGE = '/og-aria-icon-v3.png';
const BRAND = 'ARIA';

let cachedTemplate = null;

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function seasonsLabel(n) {
  if (n === 1) return 'موسم واحد';
  if (n === 2) return 'موسمان';
  if (n >= 3 && n <= 10) return n + ' مواسم';
  return n + ' موسمًا';
}

function episodesLabel(n) {
  if (n === 1) return 'حلقة واحدة';
  if (n === 2) return 'حلقتان';
  if (n >= 3 && n <= 10) return n + ' حلقات';
  return n + ' حلقة';
}

async function fetchText(url, accept, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 5000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { accept: accept || 'text/html' } });
    if (!r.ok) return null;
    return await r.text();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function metaBlock(o) {
  const tags = [
    '<title>' + esc(o.title) + '</title>',
    '<meta name="description" content="' + esc(o.description) + '">',
    '<meta property="og:site_name" content="' + esc(BRAND) + '">',
    '<meta property="og:type" content="' + esc(o.type) + '">',
    '<meta property="og:title" content="' + esc(o.title) + '">',
    '<meta property="og:description" content="' + esc(o.description) + '">',
    '<meta property="og:url" content="' + esc(o.url) + '">',
    '<meta property="og:image" content="' + esc(o.image) + '">',
    '<meta property="og:image:width" content="' + o.imageWidth + '">',
    '<meta property="og:image:height" content="' + o.imageHeight + '">',
    '<meta property="og:locale" content="ar_AR">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="' + esc(o.title) + '">',
    '<meta name="twitter:description" content="' + esc(o.description) + '">',
    '<meta name="twitter:image" content="' + esc(o.image) + '">'
  ];
  return tags.join('\n');
}

function inject(template, block) {
  const start = template.indexOf(MARK_START);
  const end = template.indexOf(MARK_END);
  if (start !== -1 && end > start) {
    return template.slice(0, start + MARK_START.length) + '\n' + block + '\n' + template.slice(end);
  }
  // Markers missing (someone edited the template): fall back to the head end.
  return template.replace('</head>', block + '\n</head>');
}

module.exports = async function handler(req, res) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'wacher-app.vercel.app';
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const origin = proto + '://' + host;
  const url = new URL(req.url, origin);
  // /show/... is the ARIA app's share path; /anime/show/... is the anime
  // app's own share path (its App Link is pathPrefix "/anime/").
  const match = url.pathname.match(/^(?:\/anime)?\/show\/(movie|tv|mal)\/(\d+)/i);
  const type = match ? match[1].toLowerCase() : '';
  const id = match ? match[2] : '';

  const templatePromise = cachedTemplate
    ? Promise.resolve(cachedTemplate)
    : fetchText(origin + '/index.html').then((html) => {
        if (html) cachedTemplate = html;
        return html;
      });

  const [template, dataText] = await Promise.all([
    templatePromise,
    id
      ? fetchText(origin + '/api/resolve?type=' + type + '&id=' + encodeURIComponent(id), 'application/json')
      : Promise.resolve(null)
  ]);

  if (!template) {
    // The template is the page itself; without it there is nothing to serve.
    res.statusCode = 502;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('temporarily unavailable');
    return;
  }

  let data = null;
  try {
    data = dataText ? JSON.parse(dataText) : null;
  } catch (e) {
    data = null;
  }

  const ok = !!(data && data.ok && data.title);
  const canonical = origin + url.pathname;

  let meta;
  if (ok) {
    const bits = [];
    if (data.year) bits.push(String(data.year));
    if (data.seasons > 0) bits.push(seasonsLabel(data.seasons));
    if (data.episodes > 0) bits.push(episodesLabel(data.episodes));
    meta = {
      title: data.title + (data.year ? ' (' + data.year + ')' : ''),
      description: (bits.length ? bits.join(' · ') + ' — ' : '') + 'افتحه في تطبيق ARIA',
      url: canonical,
      // Anime is a series unless resolve says the MAL entry is a film.
      type: (type === 'tv' || (type === 'mal' && data.kind !== 'movie'))
        ? 'video.tv_show' : 'video.movie',
      image: data.poster || origin + DEFAULT_IMAGE,
      imageWidth: data.poster ? 500 : 1200,
      imageHeight: data.poster ? 750 : 630
    };
  } else {
    // Unknown id: brand-level preview with the fallback image, never a blank card.
    meta = {
      title: BRAND + ' — شاهد أفلامك ومسلسلاتك',
      description: 'تطبيق ARIA لمشاهدة الأفلام والمسلسلات بالترجمة العربية.',
      url: canonical,
      type: 'website',
      image: origin + DEFAULT_IMAGE,
      imageWidth: 1200,
      imageHeight: 630
    };
  }

  const html = inject(template, metaBlock(meta));

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // Same caching shape as the resolve endpoint: a resolved title is stable,
  // an unresolved one may become resolvable.
  res.setHeader('Cache-Control', ok
    ? 'public, s-maxage=86400, stale-while-revalidate=86400'
    : 'public, s-maxage=300, stale-while-revalidate=3600');
  res.end(html);
};
