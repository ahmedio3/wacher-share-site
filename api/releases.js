// Recent published releases, for the in-page releases sheet.
// One GitHub call, cached briefly at the edge, and never trusted for more
// than the tag/date/size/download link the sheet actually shows.

const REPO = 'ahmedio3/wacher';
const COUNT = 10;
const GH = 'https://api.github.com/repos/' + REPO + '/releases?per_page=' + COUNT;

function json(res, status, body, seconds) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=' + (seconds || 60) + ', max-age=0, must-revalidate');
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  let list = null;
  try {
    const r = await fetch(GH, {
      signal: ctrl.signal,
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'aria-share-site' }
    });
    if (r.ok) list = await r.json();
  } catch (e) {
    list = null;
  } finally {
    clearTimeout(timer);
  }

  if (!Array.isArray(list)) return json(res, 200, { ok: false, releases: [] }, 30);

  const releases = list
    .filter((rel) => rel && !rel.draft && rel.tag_name)
    .map((rel) => {
      const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
      return {
        tag: rel.tag_name,
        publishedAt: rel.published_at || '',
        sizeBytes: apk ? Number(apk.size) || 0 : 0,
        asset: apk ? apk.name : '',
        downloadUrl: apk
          ? 'https://github.com/' + REPO + '/releases/download/' +
            encodeURIComponent(rel.tag_name) + '/' + encodeURIComponent(apk.name)
          : ''
      };
    });

  return json(res, 200, { ok: true, releases: releases }, 60);
};
