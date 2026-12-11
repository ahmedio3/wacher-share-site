// Latest published release of the app, so the install page can show which
// build it is about to install. Fetched at request time (never hardcoded) and
// cached briefly at the edge. On any failure the page just hides the line.

const REPO = 'ahmedio3/wacher';
const ASSET = 'app-debug.apk'; // the file /releases/latest/download/app-debug.apk serves

function json(res, status, body, seconds) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=' + (seconds || 60) + ', stale-while-revalidate=3600');
  res.end(JSON.stringify(body));
}

async function get(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'wacher-share-site' }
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

  // Only report a release that really carries the APK the install button asks for.
  const hasAsset = Array.isArray(release.assets) && release.assets.some((a) => a && a.name === ASSET);
  if (!hasAsset) return json(res, 200, { ok: false }, 60);

  return json(res, 200, {
    ok: true,
    tag: release.tag_name || '',
    name: release.name || '',
    publishedAt: release.published_at,
    asset: ASSET
  }, 600);
};
