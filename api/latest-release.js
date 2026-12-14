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

function publishedMs(rel) {
  const t = Date.parse(rel.published_at || rel.created_at || '');
  return isNaN(t) ? 0 : t;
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
  // The newest release of any kind, not GitHub's "latest": a prerelease is
  // still the newest thing on the page, and the line above the button must
  // never name a different release than the sheet's top row.
  const list = await get('https://api.github.com/repos/' + REPO + '/releases?per_page=15');
  // Publish time, not version number and not GitHub's list order: 1.0.51 sorts
  // above 1.0.7 numerically, and GitHub returned it first even though 1.0.7
  // was published later.
  const candidates = Array.isArray(list)
    ? list.filter((r) => r && !r.draft && r.tag_name).sort((a, b) => publishedMs(b) - publishedMs(a))
    : [];

  let release = null, apk = null;
  for (const rel of candidates) {
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const found = assets.find((a) => a && typeof a.name === 'string' && /\.apk$/i.test(a.name));
    // A debug build is never the download for a visitor; keep looking.
    if (found && /-debug\.apk$/i.test(found.name)) continue;
    if (found) { release = rel; apk = found; break; }
  }

  if (!release || !release.published_at) {
    // Not an error for the page: it keeps working and drops the date line.
    return json(res, 200, { ok: false }, 60);
  }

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
    // Pinned to this release's own tag: the stable "latest" URL would follow
    // GitHub's latest pointer, which skips a prerelease the page is showing.
    downloadUrl: 'https://github.com/' + REPO + '/releases/download/' +
      encodeURIComponent(release.tag_name) + '/' + encodeURIComponent(apk.name)
  }, 60);
};
