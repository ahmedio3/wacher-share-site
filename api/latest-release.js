// Latest published release of the app, so the install page can show which
// build it is about to install and point the button at the right APK.
// Fetched at request time (never hardcoded) and cached briefly at the edge.
// On any failure the page just hides the date line and keeps its fallback link.

const REPO = 'ahmedio3/wacher';
const BASE = 'https://github.com/' + REPO + '/releases/latest/download/';
const RAW = 'https://raw.githubusercontent.com/' + REPO + '/';

// Same reading as /api/releases: v<versionName> tags and "ARIA v1.0.0" titles
// carry the version; a build-<run id> tag never does (it has no dots).
const TAG_VERSION = /^v?(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)$/;
const NAME_VERSION = /(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)(?:[\s\u2013-]+(beta|alpha|rc|preview|dev|snapshot)\b)?/i;

function versionFromTag(tag) {
  const m = String(tag || '').trim().match(TAG_VERSION);
  return m ? 'v' + m[1] : '';
}

function versionFromName(name) {
  const text = String(name || '');
  if (!/\d+\.\d+/.test(text)) return '';
  const m = text.match(NAME_VERSION);
  if (!m) return '';
  return m[2] ? m[1] + ' ' + m[2].toLowerCase() : 'v' + m[1];
}

// A release published before the version moved into the tag still knows its
// version: it is the versionName in the app's build file at that tag.
async function versionFromBuildFile(tag, ms) {
  if (!tag) return '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 2500);
  try {
    const r = await fetch(RAW + encodeURIComponent(tag) + '/app/build.gradle.kts', {
      signal: ctrl.signal,
      headers: { 'user-agent': 'aria-share-site' }
    });
    if (!r.ok) return '';
    const text = await r.text();
    const m = text.match(/versionName\s*=\s*"([^"]+)"/);
    return m ? 'v' + m[1].trim() : '';
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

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

  let version = versionFromTag(release.tag_name) || versionFromName(release.name);
  if (!version && !release.prerelease) version = await versionFromBuildFile(release.tag_name);

  return json(res, 200, {
    ok: true,
    tag: release.tag_name || '',
    name: release.name || '',
    version: version,
    publishedAt: release.published_at,
    asset: apk.name,
    sizeBytes: Number(apk.size) || 0,
    downloadUrl: BASE + encodeURIComponent(apk.name)
  }, 60);
};
