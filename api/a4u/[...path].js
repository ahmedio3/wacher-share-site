// A thin, locked-down proxy for the app's second stream source (Anime4up).
//
// Why it exists: the site answers from outside Egypt but fails from the user's
// network (an ISP/DNS block), while his own Vercel project is reachable from
// his phone. So the app asks this origin instead, and this origin makes the
// upstream call. It also takes the Origin/Referer/User-Agent guesswork out of
// the client.
//
// Exactly three routes, nothing else:
//   GET  /api/a4u/catalog?<query>        -> {BASE}/wp-json/wp/v2/anime?<query>
//   GET  /api/a4u/page?url=<absolute>    -> that page's HTML, unchanged
//   POST /api/a4u/servers  (form: url, ep, kind, id)
//                                        -> {BASE}<episode>?a4sl_media=1 -> JSON
//
// Read-only: there is no way to make it write anything upstream, and the only
// hosts it will ever call are the ones in BASES. Media (the HLS playlist and
// the Arabic VTT) is fetched by the app straight from the CDN, not through
// here: those carry short-lived tokens and are not blocked.

// The site rotates domains. This is the one place to change it; A4U_BASES can
// override it from the Vercel environment without a deploy.
const BASES = String(process.env.A4U_BASES || 'https://animee4up.com,https://4q.tjucnpr.shop')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const HOSTS = new Set(BASES.map((b) => {
  try { return new URL(b).host.toLowerCase(); } catch (e) { return ''; }
}).filter(Boolean));

const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/120.0.0.0 Mobile Safari/537.36';

// Limits: the client gives a call 20 seconds, so the proxy must answer before
// that; the site's pages are a few hundred KB and its JSON is well under 1 MB.
const TIMEOUT_MS = 20000;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 3;

// Catalogue query keys the client may pass. Anything else is dropped, so this
// cannot be turned into a general purpose WordPress client.
const CATALOG_KEYS = ['search', 'page', 'per_page', 'orderby', 'order'];

function send(res, status, body, type, cache) {
  res.statusCode = status;
  res.setHeader('Content-Type', type || 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cache || 'no-store, max-age=0');
  res.end(body);
}

function fail(res, status, code, detail) {
  send(res, status, JSON.stringify({ ok: false, error: code, detail: detail || undefined }));
}

function allowed(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return HOSTS.has(u.host.toLowerCase());
  } catch (e) {
    return false;
  }
}

const https = require('https');
const http = require('http');

// One request with our headers sent verbatim. Node's fetch silently drops some
// headers (Origin among them) and the site's resolve POST answers 500 without
// it, so the transport is node's own http(s) client instead.
function requestOnce(target, method, headers, body, timeoutMs) {
  return new Promise((resolve) => {
    let url;
    try { url = new URL(target); } catch (e) { return resolve({ error: 'bad_url' }); }
    const lib = url.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };

    // A body without a declared length goes out chunked, and the site's resolve
    // endpoint then hangs until the connection times out. Measured: chunked ->
    // no answer; with content-length -> 200.
    const sendHeaders = Object.assign({}, headers);
    if (body) sendHeaders['content-length'] = Buffer.byteLength(body);

    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port || undefined,
      path: url.pathname + url.search,
      method: method,
      headers: sendHeaders
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) { req.destroy(); finish({ error: 'upstream_too_large' }); return; }
        chunks.push(chunk);
      });
      res.on('end', () => finish({
        status: res.statusCode,
        type: res.headers['content-type'] || 'text/plain; charset=utf-8',
        location: res.headers.location,
        body: Buffer.concat(chunks)
      }));
      res.on('error', () => finish({ error: 'upstream_read_failed' }));
    });

    req.setTimeout(timeoutMs || TIMEOUT_MS, () => { req.destroy(); finish({ error: 'upstream_timeout' }); });
    req.on('error', () => finish({ error: 'upstream_unreachable' }));
    if (body) req.write(body);
    req.end();
  });
}

// Reads at most MAX_BYTES and gives up after TIMEOUT_MS. A redirect is followed
// only when it stays inside the allowlist, so an upstream cannot bounce this
// into some other host.
async function fetchUpstream(url, init) {
  let target = url;
  const method = init.method || 'GET';
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!allowed(target)) return { error: 'host_not_allowed' };

    const r = await requestOnce(target, method, init.headers || {}, init.body, init.timeoutMs);
    if (r.error) return r;

    if (r.status >= 300 && r.status < 400) {
      if (!r.location) return { error: 'upstream_bad_redirect' };
      target = new URL(r.location, target).toString();
      continue;
    }
    return { status: r.status, type: r.type, body: r.body, url: target };
  }
  return { error: 'too_many_redirects' };
}

// ── routes ───────────────────────────────────────────────────────────────

async function catalog(req, res) {
  const incoming = req.query || {};
  const params = new URLSearchParams();
  for (const key of CATALOG_KEYS) {
    const value = incoming[key];
    if (value === undefined || value === null) continue;
    const text = String(Array.isArray(value) ? value[0] : value).slice(0, 200);
    if (text) params.set(key, text);
  }
  const query = params.toString();

  // The site's domains come and go; the first that answers wins.
  let last = null;
  for (const base of BASES) {
    const upstream = base + '/wp-json/wp/v2/anime' + (query ? '?' + query : '');
    const r = await fetchUpstream(upstream, {
      headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'ar,en;q=0.9' }
    });
    if (r.error) { last = r.error; continue; }
    if (r.status === 200) {
      // A WordPress 200 with an empty array is a real answer, but a dead domain
      // can look the same; only a non-empty body settles it.
      if (r.body.length > 2) return send(res, 200, r.body, 'application/json; charset=utf-8',
        'public, s-maxage=60, max-age=0, must-revalidate');
      last = 'upstream_empty';
      continue;
    }
    last = 'upstream_' + r.status;
  }
  return fail(res, 502, last || 'upstream_unreachable');
}

async function page(req, res) {
  const raw = req.query && req.query.url;
  const url = String(Array.isArray(raw) ? raw[0] : (raw || '')).slice(0, 2000);
  if (!url) return fail(res, 400, 'missing_url');
  if (!allowed(url)) return fail(res, 403, 'host_not_allowed');

  const origin = new URL(url).origin;
  const r = await fetchUpstream(url, {
    headers: {
      'user-agent': UA,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'ar,en;q=0.9',
      // The site's own player answers 403 without a referer.
      referer: origin + '/'
    }
  });
  if (r.error) return fail(res, 502, r.error);
  if (r.status !== 200) return fail(res, 502, 'upstream_' + r.status);

  // Pages carry nothing worth caching: a player page's token is short-lived.
  return send(res, 200, r.body, r.type, 'no-store, max-age=0');
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) { req.destroy(); resolve(null); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

async function servers(req, res) {
  const text = await readBody(req);
  if (text === null) return fail(res, 413, 'body_too_large');

  const form = new URLSearchParams(text || '');
  const episodeUrl = String(form.get('url') || '').slice(0, 2000);
  const ep = String(form.get('ep') || '').slice(0, 40);
  const kind = String(form.get('kind') || 'watch').slice(0, 20);
  const id = String(form.get('id') || '').slice(0, 80);

  if (!episodeUrl) return fail(res, 400, 'missing_url');
  if (!allowed(episodeUrl)) return fail(res, 403, 'host_not_allowed');
  if (!/^\d+$/.test(ep) || !/^[0-9a-fA-F]+$/.test(id)) return fail(res, 400, 'bad_episode');

  const origin = new URL(episodeUrl).origin;
  const target = episodeUrl + (episodeUrl.includes('?') ? '&' : '?') + 'a4sl_media=1';

  const body = new URLSearchParams({ ep: ep, kind: kind, id: id }).toString();
  const r = await fetchUpstream(target, {
    method: 'POST',
    // The site takes its time on this one; the app gives the call 20 seconds.
    timeoutMs: 25000,
    headers: {
      'user-agent': UA,
      accept: 'application/json, text/javascript, */*; q=0.01',
      'accept-language': 'ar,en;q=0.9',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
      // The site sits behind Cloudflare, which challenges a bare POST from a
      // datacenter address; these are the headers its own player page sends.
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
      'sec-ch-ua': '"Chromium";v="120", "Not:A-Brand";v="99"',
      'sec-ch-ua-mobile': '?1',
      'sec-ch-ua-platform': '"Android"',
      // The resolve POST only answers with the site's own Origin and Referer.
      origin: origin,
      referer: episodeUrl
    },
    body: body
  });
  if (r.error) return fail(res, 502, r.error);
  // A refusal (403 "Origin not allowed", 404, 429) is the site answering, not a
  // proxy failure, so its own status and body go back untouched.
  if (r.status >= 400 && r.status < 500) return send(res, r.status, r.body, r.type, 'no-store, max-age=0');
  if (r.status !== 200) return fail(res, 502, 'upstream_' + r.status);

  return send(res, 200, r.body, 'application/json; charset=utf-8', 'no-store, max-age=0');
}

// ── handler ──────────────────────────────────────────────────────────────

// The route name is the last segment of the path. Vercel exposes a catch-all
// under different names depending on how the file is picked up, so it is read
// from the url itself and only then from the query.
function routeOf(req) {
  const query = req.query || {};
  const fromQuery = query.path || query['...path'] || query.slug;
  if (fromQuery) return Array.isArray(fromQuery) ? fromQuery.join('/') : String(fromQuery);
  try {
    const pathname = new URL(String(req.url || ''), 'http://proxy.invalid').pathname;
    const match = pathname.match(/\/api\/a4u\/?(.*)$/);
    return decodeURIComponent(match ? match[1] : '').replace(/\/+$/, '');
  } catch (e) {
    return '';
  }
}

module.exports = async function handler(req, res) {
  const route = routeOf(req);

  if (route === 'catalog') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method_not_allowed');
    return catalog(req, res);
  }
  if (route === 'page') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method_not_allowed');
    return page(req, res);
  }
  if (route === 'servers') {
    if (req.method !== 'POST') return fail(res, 405, 'method_not_allowed');
    return servers(req, res);
  }
  return fail(res, 404, 'unknown_route');
};

module.exports.config = { api: { bodyParser: false }, maxDuration: 30 };
