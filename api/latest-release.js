// Latest published release of the app, so the install page can show which
// build it is about to install and point the button at the right APK.
// Fetched at request time (never hardcoded) and cached briefly at the edge.
// On any failure the page just hides the date line and keeps its fallback link.

const REPO = 'ahmedio3/wacher';
const BASE = 'https://github.com/' + REPO + '/releases/latest/download/';

function json(res, status, body, seconds) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // No stale-while-revalidate: a release must show up on the next page load,
  // not on the load after it.
  res.setHeader('Cache-Control', 'public, s-maxage=' + (seconds || 60) + ', max-age=0, must-revalidate');
  res.end(JSON.stringify(body));
}

async function get(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'aria-share-site' }
    });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  const release = await get('https://api.github.com/repos/' + REPO + '/releases/latest');

  if (!release || !release.published_at) {
    // Not an error for the page: it keeps working and drops the date line.
    return json(res, 200, { ok: false }, 60);
  }

  // Take whatever APK the release actually carries, so renaming the build
  // output can never break the install link.
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apk = assets.find((a) => a && typeof a.name === 'string' && /\.apk$/i.test(a.name));
  if (!apk) return json(res, 200, { ok: false }, 60);

  return json(res, 200, {
    ok: true,
    tag: release.tag_name || '',
    name: release.name || '',
    publishedAt: release.published_at,
    asset: apk.name,
    sizeBytes: Number(apk.size) || 0,
    downloadUrl: BASE + encodeURIComponent(apk.name)
  }, 600);
};
