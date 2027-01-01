// Crash intake for the Android app: POST /api/crash
//
// Opens an issue in the app repo, or records a repeat on the existing open
// issue for the same crash fingerprint. The GitHub token stays in the
// deployment environment and is never echoed back.

const crypto = require('crypto');

const REPOS = {
  'com.aria.stream': 'ahmedio3/wacher',
  'com.aria.stream.anime': 'ahmedio3/aria-anime'
};
const DEFAULT_REPO = 'ahmedio3/wacher';

// The anime app posts to this same endpoint; its package name is what tells
// the two apps apart, so its crashes land in its own repo instead of wacher.
function repoFor(packageName) {
  return REPOS[String(packageName || '').trim()] || DEFAULT_REPO;
}
const MAX_BYTES = 64 * 1024;
const META_MARK = 'crash-meta:';
const REPEAT_MARK = '<!-- crash-repeat -->';

// Repeat policy per fingerprint, so a crash storm cannot flood the tracker:
// at most MAX_COMMENTS comments, at least MIN_GAP_MINUTES apart, and at most
// MAX_WRITES GitHub writes over the issue's whole life. Past either cap the
// endpoint answers 200 and writes nothing.
const MIN_GAP_MINUTES = 60;
const MAX_COMMENTS = 10;
const MAX_WRITES = 50;

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) { finish({ error: 'too_large' }); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => finish({ text: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => finish({ error: 'read_failed' }));
  });
}

function str(value, max) {
  if (value == null) return '';
  const s = String(value);
  return s.length > max ? s.slice(0, max) + '\n…' : s;
}

function oneLine(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

// Source failures carry a different signed URL, token, timestamp and byte
// count every time, and the stack's first line repeats the message, so a
// raw fingerprint opened a new issue per report. Normalise the volatile
// parts away (keeping the host, so different failing hosts stay separate)
// and the same failure lands on one issue as a repeat.
function normalizeForFingerprint(text) {
  return String(text || '')
    .replace(/https?:\/\/([^\s"'<>\/?#]+)[^\s"'<>]*/gi, 'https://$1/')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d[\d:.,]*/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function fingerprint(exception, stack) {
  const head = String(stack || '').split('\n').slice(0, 3).join('\n');
  const normalized = normalizeForFingerprint(String(exception || '') + '\n' + head);
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

async function gh(token, path, init) {
  const r = await fetch('https://api.github.com' + path, Object.assign({
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'aria-crash-endpoint',
      'x-github-api-version': '2022-11-28'
    }
  }, init));
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  return { ok: r.ok, status: r.status, data };
}

// The issue body is rebuilt from this record on every write, so "عدد المرات"
// and "آخر مرة" always match the counters the endpoint keeps.
function issueBody(meta) {
  return [
    '<!-- ' + META_MARK + ' ' + JSON.stringify(meta) + ' -->',
    '### تفاصيل الكراش',
    '',
    '| | |',
    '|---|---|',
    '| التطبيق | ' + oneLine(meta.packageName, 60) + ' |',
    '| الإصدار | ' + oneLine(meta.appVersion, 40) + ' (' + oneLine(meta.versionCode, 20) + ') |',
    '| الجهاز | ' + oneLine(meta.device, 120) + ' |',
    '| أندرويد | ' + oneLine(meta.android, 60) + ' |',
    '| النوع | ' + (meta.severity === 'non-fatal' ? 'غير قاتل (non-fatal)' : 'قاتل (fatal)') + ' |',
    '| الخيط | ' + oneLine(meta.thread, 120) + ' |',
    '| الشاشة | ' + (oneLine(meta.route, 80) || '—') + ' |',
    meta.keyless ? '| المفتاح | بدون مفتاح (وضع تحذير) |' : '| المفتاح | مطابق |',
    '| عدد المرات | ' + Number(meta.count || 1) + ' |',
    '| آخر مرة | ' + oneLine(meta.last, 60) + ' |',
    '',
    '**الرسالة**',
    '```',
    str(meta.message, 2000) || '(فاضية)',
    '```',
    '',
    '**الاستثناء**',
    '```',
    str(meta.exception, 2000) || '(فاضي)',
    '```',
    '',
    '**الـstack**',
    '```',
    str(meta.stack, 20000) || '(فاضي)',
    '```'
  ].join('\n');
}

function parseMeta(body) {
  const text = String(body || '');
  const i = text.indexOf(META_MARK);
  if (i === -1) return null;
  const start = i + META_MARK.length;
  const end = text.indexOf(' -->', start);
  if (end === -1) return null;
  try {
    return JSON.parse(text.slice(start, end).trim());
  } catch (e) {
    return null;
  }
}

function repeatBody(crash, n, keyless) {
  return [
    REPEAT_MARK,
    'تكرار جديد (# ' + n + ') — ' + oneLine(crash.timestamp, 60) +
      (crash.severity === 'non-fatal' ? ' · غير قاتل' : ' · قاتل'),
    '',
    '| | |',
    '|---|---|',
    '| الإصدار | ' + oneLine(crash.appVersion, 40) + ' (' + oneLine(crash.versionCode, 20) + ') |',
    '| الجهاز | ' + oneLine(crash.device, 120) + ' |',
    '| أندرويد | ' + oneLine(crash.android, 60) + ' |',
    '| الشاشة | ' + (oneLine(crash.route, 80) || '—') + ' |',
    keyless ? '| المفتاح | بدون مفتاح (وضع تحذير) |' : '| المفتاح | مطابق |',
    '',
    '```',
    str(String(crash.stack || '').split('\n').slice(0, 12).join('\n'), 3000) || '(فاضي)',
    '```'
  ].join('\n');
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Crash-Key');
    res.end();
    return;
  }
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed' });

  // Shared key: the app sends it in X-Crash-Key. While installed builds still
  // post without it, a missing or wrong key is accepted and recorded on the
  // issue. Set CRASH_KEY_ENFORCE=1 to reject those with 401 once a build that
  // sends the key is out.
  const expectedKey = process.env.CRASH_KEY || '';
  const givenKey = req.headers['x-crash-key'];
  const givenBuf = Buffer.from(typeof givenKey === 'string' ? givenKey : '');
  const expectedBuf = Buffer.from(expectedKey);
  const keyOk = expectedKey.length > 0 && givenBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(givenBuf, expectedBuf);
  if (process.env.CRASH_KEY_ENFORCE === '1' && !keyOk) {
    return send(res, 401, { ok: false, error: 'unauthorized' });
  }
  const keyless = !keyOk;

  const token = process.env.GH_CRASH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) return send(res, 500, { ok: false, error: 'not_configured' });

  const raw = await readBody(req);
  if (raw.error === 'too_large') return send(res, 413, { ok: false, error: 'body_too_large', maxBytes: MAX_BYTES });
  if (raw.error) return send(res, 400, { ok: false, error: 'body_unreadable' });

  let payload;
  try {
    payload = JSON.parse(raw.text || '');
  } catch (e) {
    return send(res, 400, { ok: false, error: 'invalid_json' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return send(res, 400, { ok: false, error: 'invalid_json' });
  }

  const severity = payload.severity === 'non-fatal' ? 'non-fatal' : 'fatal';
  const crash = {
    severity: severity,
    appVersion: payload.appVersion,
    versionCode: payload.versionCode,
    device: payload.device,
    android: payload.android,
    timestamp: payload.timestamp || new Date().toISOString(),
    thread: payload.thread,
    // The screen the user was on, e.g. "stats" or "detail/123/tv". Older
    // builds send nothing here, which is fine: it shows as "—".
    route: payload.route,
    packageName: payload.packageName,
    exception: payload.exception,
    stack: payload.stack,
    message: payload.message
  };
  if (!oneLine(crash.exception, 200) && !oneLine(crash.message, 200)) {
    return send(res, 400, { ok: false, error: 'missing_exception_and_message' });
  }

  const repo = repoFor(crash.packageName);
  const fp = fingerprint(String(crash.packageName || '') + ' ' + crash.exception, crash.stack);

  // Same crash already open? Record the repeat there instead of a duplicate.
  // The open-issue list is checked first because the search index lags behind
  // a just-created issue; search then covers older issues beyond that page.
  let issue = null;
  const open = await gh(token, '/repos/' + repo + '/issues?state=open&per_page=100&sort=created&direction=desc');
  if (open.ok && Array.isArray(open.data)) {
    issue = open.data.find((it) => !it.pull_request &&
      (String(it.body || '').indexOf(META_MARK + ' ') !== -1 && parseMeta(it.body) && parseMeta(it.body).fp === fp)) || null;
  }
  if (!issue) {
    const search = await gh(token, '/search/issues?per_page=5&q=' +
      encodeURIComponent('repo:' + repo + ' is:issue is:open in:body "' + META_MARK + '" "' + fp + '"'));
    if (search.ok && search.data && Array.isArray(search.data.items) && search.data.items.length) {
      issue = search.data.items[0];
    }
  }

  if (issue) {
    const meta = parseMeta(issue.body) || {};
    const comments = await gh(token, '/repos/' + repo + '/issues/' + issue.number + '/comments?per_page=100');
    const list = comments.ok && Array.isArray(comments.data) ? comments.data : [];
    const repeats = list.filter((c) => String(c.body || '').indexOf(REPEAT_MARK) !== -1);
    const writes = Number(meta.writes || 0);
    const count = Number(meta.count || 1);
    const lastAt = repeats.length ? repeats[repeats.length - 1].created_at : issue.created_at;
    const gapMinutes = (Date.now() - new Date(lastAt).getTime()) / 60000;

    // Caps: answer 200 and write nothing.
    if (writes >= MAX_WRITES || gapMinutes < MIN_GAP_MINUTES) {
      return send(res, 200, {
        ok: true,
        created: false,
        skipped: writes >= MAX_WRITES ? 'write_cap' : 'too_soon',
        issue: issue.number,
        severity: severity,
        count: count,
        keyless: keyless
      });
    }

    const nextCount = count + 1;
    const nowIso = crash.timestamp || new Date().toISOString();
    const commentWanted = repeats.length < MAX_COMMENTS;

    if (commentWanted) {
      const posted = await gh(token, '/repos/' + repo + '/issues/' + issue.number + '/comments', {
        method: 'POST',
        body: JSON.stringify({ body: repeatBody(crash, nextCount, keyless) })
      });
      if (!posted.ok) return send(res, 502, { ok: false, error: 'github_comment_failed', status: posted.status });
    }

    const nextMeta = Object.assign({}, meta, {
      fp: fp,
      count: nextCount,
      writes: writes + 1,
      last: nowIso,
      severity: severity,
      keyless: keyless,
      appVersion: crash.appVersion,
      versionCode: crash.versionCode,
      device: crash.device,
      android: crash.android,
      thread: crash.thread,
      route: crash.route,
      packageName: crash.packageName,
      exception: crash.exception,
      stack: crash.stack,
      message: crash.message
    });
    const bump = await gh(token, '/repos/' + repo + '/issues/' + issue.number, {
      method: 'PATCH',
      body: JSON.stringify({ body: issueBody(nextMeta) })
    });
    if (!bump.ok) return send(res, 502, { ok: false, error: 'github_update_failed', status: bump.status });

    return send(res, 200, {
      ok: true,
      created: false,
      issue: issue.number,
      url: issue.html_url,
      severity: severity,
      count: nextCount,
      updated: commentWanted ? 'comment' : 'body',
      keyless: keyless
    });
  }

  const title = ('[crash] ' + oneLine(crash.exception, 90) + ' — ' + oneLine(crash.message, 90)).trim();
  const meta = {
    fp: fp,
    count: 1,
    writes: 1,
    last: crash.timestamp,
    severity: severity,
    keyless: keyless,
    appVersion: crash.appVersion,
    versionCode: crash.versionCode,
    device: crash.device,
    android: crash.android,
    thread: crash.thread,
    route: crash.route,
    packageName: crash.packageName,
    exception: crash.exception,
    stack: crash.stack,
    message: crash.message
  };
  const labels = [severity === 'non-fatal' ? 'non-fatal' : 'crash'];
  let created = await gh(token, '/repos/' + repo + '/issues', {
    method: 'POST',
    body: JSON.stringify({ title: title.slice(0, 200), body: issueBody(meta), labels: labels })
  });
  if (!created.ok && created.status === 422) {
    // Label missing in the repo: still record the crash, just without it.
    created = await gh(token, '/repos/' + repo + '/issues', {
      method: 'POST',
      body: JSON.stringify({ title: title.slice(0, 200), body: issueBody(meta) })
    });
  }
  if (!created.ok || !created.data || !created.data.number) {
    return send(res, 502, { ok: false, error: 'github_issue_failed', status: created.status });
  }
  return send(res, 200, {
    ok: true,
    created: true,
    issue: created.data.number,
    url: created.data.html_url,
    severity: severity,
    count: 1,
    keyless: keyless
  });
};
