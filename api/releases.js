// Recent published releases, for the in-page releases sheet.
// One GitHub call, cached briefly at the edge, and never trusted for more
// than the tag/date/size/download link the sheet actually shows.

const REPO = 'ahmedio3/aria-anime';
const COUNT = 10;
// Ask for more than we show: debug builds are dropped below, and the sheet
// should still fill up when a few of them sit in the newest releases.
const GH = 'https://api.github.com/repos/' + REPO + '/releases?per_page=15';
// A debug build is a developer artifact, never a download for a visitor. Read
// off the asset name so a debug build cannot slip in under another tag.
// The anime repo ships exactly one asset, and it is called aria-debug.apk, so
// that one name is the build a visitor installs rather than a stray artifact.
const DEBUG_ASSET = /-debug\.apk$/i;
const PUBLIC_DEBUG_ASSET = /^aria-debug\.apk$/i;
const RAW = 'https://raw.githubusercontent.com/' + REPO + '/';

// Releases are moving to v<versionName> tags with an "ARIA v1.0.0" title.
// build-<run id> tags carry no dots, so they can never be read as a version.
const TAG_VERSION = /^v?(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)$/;
// A title can name a version without a tag that does: "ARIA 0.2 beta" is a
// release whose display version is "0.2 beta", not a build id and not 1.0.
const NAME_VERSION = /(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)(?:[\s\u2013-]+(beta|alpha|rc|preview|dev|snapshot)\b)?/i;

function versionFromTag(tag) {
  const m = String(tag || '').trim().match(TAG_VERSION);
  return m ? 'v' + m[1] : '';
}

function versionFromName(name) {
  const text = String(name || '');
  // Only a title that actually carries a number is a version; a bare name is not.
  if (!/\d+\.\d+/.test(text)) return '';
  const m = text.match(NAME_VERSION);
  if (!m) return '';
  // "ARIA 0.2 beta" reads as "0.2 beta"; "ARIA v1.0.0" reads as "v1.0.0".
  return m[2] ? m[1] + ' ' + m[2].toLowerCase() : 'v' + m[1];
}

// Older releases were tagged build-<run id> before the version went into the
// tag. Their version is still knowable: it is the versionName in the app's
// build file at that tag. Kept in memory so a warm function does not refetch.
const buildFileCache = new Map();

async function versionFromBuildFile(tag, ms) {
  const key = String(tag || '');
  if (!key) return '';
  const hit = buildFileCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.version;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 2500);
  let version = '';
  try {
    const r = await fetch(RAW + encodeURIComponent(key) + '/app/build.gradle.kts', {
      signal: ctrl.signal,
      headers: { 'user-agent': 'aria-share-site' }
    });
    if (r.ok) {
      const text = await r.text();
      const m = text.match(/versionName\s*=\s*"([^"]+)"/);
      if (m) version = 'v' + m[1].trim();
    }
  } catch (e) {
    version = '';
  } finally {
    clearTimeout(timer);
  }
  buildFileCache.set(key, { version: version, at: Date.now() });
  return version;
}

// A release body that carries nothing a visitor can read: GitHub writes only
// "**Full Changelog**: <compare url>" unless the release was given real notes.
// An empty body counts too, since the sheet would show nothing at all.
function changelogOnly(body) {
  const text = String(body || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return true;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return true;
  return lines.every((line) =>
    /^(?:#{1,6}\s*)?\**full changelog\**\s*:?\s*<?https?:\/\/\S+>?$/i.test(line));
}

// The commit subject is written for developers: "[release] 1.3.3: …". The
// bracketed tag and the version prefix say nothing to a visitor, so they come
// off, and the rest is shown as the release's one-line summary.
function cleanCommitTitle(message) {
  let text = String(message || '').split('\n')[0].trim();
  text = text.replace(/^(?:\[[^\]]*\]\s*)+/, '');
  text = text.replace(/^v?\d+(?:\.\d+){1,3}\s*[:\u2013-]\s*/, '');
  text = text.replace(/^(?:release|chore|feat|fix|build|perf|refactor)\s*[:\uff1a]\s*/i, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > 200) text = text.slice(0, 197).trimEnd() + '\u2026';
  return text;
}

// Commit subjects are the same for every visit, so a warm function keeps them.
const commitCache = new Map();

async function commitTitleFor(tag, token, ms) {
  const key = String(tag || '');
  if (!key) return '';
  const hit = commitCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.title;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 2500);
  let title = '';
  try {
    const headers = { accept: 'application/vnd.github+json', 'user-agent': 'aria-share-site' };
    // The deployment already holds a token for the crash endpoint; using it
    // keeps this off the shared unauthenticated limit.
    if (token) headers.authorization = 'Bearer ' + token;
    const r = await fetch('https://api.github.com/repos/' + REPO + '/commits/' +
      encodeURIComponent(key), { signal: ctrl.signal, headers: headers });
    if (r.ok) {
      const data = await r.json();
      title = cleanCommitTitle(data && data.commit && data.commit.message);
    }
  } catch (e) {
    title = '';
  } finally {
    clearTimeout(timer);
  }
  commitCache.set(key, { title: title, at: Date.now() });
  return title;
}

// The version decides the order, read as one decimal number from its first
// digit to its last: 1.0.7 is 1.07, 1.0.51 is 1.051, 1.1.0 is 1.10. So 1.0.7
// is newer than 1.0.51, and 1.1.0 is newer than both. Not publish date, and
// not GitHub's list order (it returned v1.0.51 above a later v1.0.7).
function versionRank(rel) {
  const raw = String((rel && (rel.version || rel.tag || rel.tag_name)) || '');
  const m = raw.match(/^v?(\d+(?:\.\d+)+)/);
  // A tag with no dotted version is not comparable; it sorts to the bottom.
  if (!m) return -1;
  const digits = m[1].replace(/\./g, '');
  return digits.length > 1 ? parseFloat(digits.slice(0, 1) + '.' + digits.slice(1)) : parseFloat(digits);
}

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

  // Newest first by version, before anything is dropped, so the rows the sheet
  // shows are always the ten newest releases, in the right order.
  const usable = list
    .filter((rel) => rel && !rel.draft && rel.tag_name)
    .sort((a, b) => versionRank(b) - versionRank(a));
  const releases = [];
  for (const rel of usable) {
    if (releases.length >= COUNT) break;
    const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name || ''));
    if (apk && DEBUG_ASSET.test(apk.name || '') && !PUBLIC_DEBUG_ASSET.test(apk.name || '')) continue;
    let version = versionFromTag(rel.tag_name) || versionFromName(rel.name);
    // Only a published release is worth a second lookup; a debug or branch
    // build keeps its build-<run id> name and reads as that.
    if (!version && !rel.prerelease && apk) {
      version = await versionFromBuildFile(rel.tag_name);
    }
    releases.push({
      tag: rel.tag_name,
      version: version,
      name: rel.name || '',
      notes: typeof rel.body === 'string' ? rel.body : '',
      prerelease: !!rel.prerelease,
      publishedAt: rel.published_at || '',
      sizeBytes: apk ? Number(apk.size) || 0 : 0,
      asset: apk ? apk.name : '',
      downloadUrl: apk
        ? 'https://github.com/' + REPO + '/releases/download/' +
          encodeURIComponent(rel.tag_name) + '/' + encodeURIComponent(apk.name)
        : ''
    });
  }

  // Only releases with nothing to read get a commit title. A release with real
  // notes is never touched.
  const token = process.env.GH_CRASH_TOKEN || process.env.GITHUB_TOKEN || '';
  await Promise.all(releases.map(async (rel) => {
    if (!changelogOnly(rel.notes)) return;
    rel.commitTitle = await commitTitleFor(rel.tag, token, 2500);
  }));

  return json(res, 200, { ok: true, releases: releases }, 60);
};
