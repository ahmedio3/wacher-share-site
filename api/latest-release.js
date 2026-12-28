// Latest published release of the app, so the install page can show which
// build it is about to install and point the button at the right APK.
// Fetched at request time (never hardcoded) and cached briefly at the edge.
// On any failure the page just hides the date line and keeps its fallback link.

const REPO = 'ahmedio3/aria-anime';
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

// Same reading as /api/releases: the version as one decimal number from its
// first digit to its last (1.0.7 = 1.07, 1.0.51 = 1.051, 1.1.0 = 1.10).
function versionRank(rel) {
  const raw = String((rel && (rel.version || rel.tag || rel.tag_name)) || '');
  const m = raw.match(/^v?(\d+(?:\.\d+)+)/);
  if (!m) return -1;
  const digits = m[1].replace(/\./g, '');
  return digits.length > 1 ? parseFloat(digits.slice(0, 1) + '.' + digits.slice(1)) : parseFloat(digits);
}

// A release's version comes from its tag, else its title, else the build file
// at that tag. Filled before ordering so the comparison sees real versions.
function releaseVersion(rel) {
  return versionFromTag(rel.tag_name) || versionFromName(rel.name);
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
  const candidates = Array.isArray(list) ? list.filter((r) => r && !r.draft && r.tag_name) : [];
  // Newest version first. A release whose version only exists in its build file
  // is looked up here so it is compared by that version, not by its tag.
  for (const rel of candidates) {
    rel.__version = releaseVersion(rel);
    if (!rel.__version && !rel.prerelease) rel.__version = await versionFromBuildFile(rel.tag_name);
  }
  candidates.sort((a, b) => versionRank({ version: b.__version || b.tag_name }) -
                           versionRank({ version: a.__version || a.tag_name }));

  let release = null, apk = null;
  for (const rel of candidates) {
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const found = assets.find((a) => a && typeof a.name === 'string' && /\.apk$/i.test(a.name));
    // A debug build is never the download for a visitor; keep looking.
    // aria-debug.apk is the anime repo's only asset: that is the build a
    // visitor installs. Any other *-debug.apk is still a developer artifact.
    if (found && /-debug\.apk$/i.test(found.name) && !/^aria-debug\.apk$/i.test(found.name)) continue;
    if (found) { release = rel; apk = found; break; }
  }

  if (!release || !release.published_at) {
    // Not an error for the page: it keeps working and drops the date line.
    return json(res, 200, { ok: false }, 60);
  }

  let version = release.__version || '';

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
