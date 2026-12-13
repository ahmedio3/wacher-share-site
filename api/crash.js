// Crash intake for the Android app: POST /api/crash
//
// Opens an issue in the app repo, or comments on the existing open issue for
// the same crash fingerprint so repeat crashes do not flood the tracker.
// The GitHub token stays in the deployment environment; it is never echoed.

const crypto = require('crypto');

const REPO = 'ahmedio3/wacher';
const MAX_BYTES = 64 * 1024;
const FP_MARK = 'crash-fingerprint:';
const REPEAT_MARK = '<!-- crash-repeat -->';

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

function fingerprint(exception, stack) {
  const head = String(stack || '').split('\n').slice(0, 3).join('\n');
  return crypto.createHash('sha256').update(String(exception || '') + '\n' + head).digest('hex').slice(0, 16);
}

async function gh(token, path, init) {
  const r = await fetch('https://api.github.com' + path, Object.assign({
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'wacher-crash-endpoint',
      'x-github-api-version': '2022-11-28'
    }
  }, init));
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  return { ok: r.ok, status: r.status, data };
}

function issueBody(c, fp, keyless) {
  return [
    '<!-- ' + FP_MARK + ' ' + fp + ' -->',
    '### تفاصيل الكراش',
    '',
    '| | |',
    '|---|---|',
    '| الإصدار | ' + oneLine(c.appVersion, 40) + ' (' + oneLine(c.versionCode, 20) + ') |',
    '| الجهاز | ' + oneLine(c.device, 120) + ' |',
    '| أندرويد | ' + oneLine(c.android, 60) + ' |',
    '| الوقت | ' + oneLine(c.timestamp, 60) + ' |',
    '| الخيط | ' + oneLine(c.thread, 120) + ' |',
    keyless ? '| المفتاح | بدون مفتاح (وضع تحذير) |' : '| المفتاح | مطابق |',
    '',
    '**الرسالة**',
    '```',
    str(c.message, 2000) || '(فاضية)',
    '```',
    '',
    '**الاستثناء**',
    '```',
    str(c.exception, 2000) || '(فاضي)',
    '```',
    '',
    '**الـstack**',
    '```',
    str(c.stack, 20000) || '(فاضي)',
    '```'
  ].join('\n');
}

function repeatBody(c, n, keyless) {
  return [
    REPEAT_MARK,
    'تكرار جديد (# ' + n + ') — ' + oneLine(c.timestamp, 60),
    '',
    '| | |',
    '|---|---|',
    '| الإصدار | ' + oneLine(c.appVersion, 40) + ' (' + oneLine(c.versionCode, 20) + ') |',
    '| الجهاز | ' + oneLine(c.device, 120) + ' |',
    '| أندرويد | ' + oneLine(c.android, 60) + ' |',
    keyless ? '| المفتاح | بدون مفتاح (وضع تحذير) |' : '| المفتاح | مطابق |',
    '',
    '```',
    str(String(c.stack || '').split('\n').slice(0, 12).join('\n'), 3000) || '(فاضي)',
    '```'
  ].join('\n');
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.end();
    return;
  }
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method_not_allowed' });

  // Shared key: the app sends it in X-Crash-Key.
  // While installed builds still post without it, a missing or wrong key is
  // accepted and recorded on the issue. Set CRASH_KEY_ENFORCE=1 to reject
  // those requests with 401 once a build that sends the key is out.
  const expectedKey = process.env.CRASH_KEY || '';
  const givenKey = req.headers['x-crash-key'];
  const givenBuf = Buffer.from(typeof givenKey === 'string' ? givenKey : '');
  const expectedBuf = Buffer.from(expectedKey);
  const keyOk = expectedKey.length > 0 && givenBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(givenBuf, expectedBuf);
  const enforce = process.env.CRASH_KEY_ENFORCE === '1';
  if (enforce && !keyOk) return send(res, 401, { ok: false, error: 'unauthorized' });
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

  const crash = {
    appVersion: payload.appVersion,
    versionCode: payload.versionCode,
    device: payload.device,
    android: payload.android,
    timestamp: payload.timestamp || new Date().toISOString(),
    thread: payload.thread,
    exception: payload.exception,
    stack: payload.stack,
    message: payload.message
  };
  if (!oneLine(crash.exception, 200) && !oneLine(crash.message, 200)) {
    return send(res, 400, { ok: false, error: 'missing_exception_and_message' });
  }

  const fp = fingerprint(crash.exception, crash.stack);

  // Same crash already open? Comment on it instead of opening a duplicate.
  // The open-issue list is checked first because the search index lags behind
  // a just-created issue; search then covers older issues beyond that page.
  let issue = null;
  const open = await gh(token, '/repos/' + REPO + '/issues?state=open&per_page=100&sort=created&direction=desc');
  if (open.ok && Array.isArray(open.data)) {
    issue = open.data.find((it) => !it.pull_request &&
      String(it.body || '').indexOf(FP_MARK + ' ' + fp) !== -1) || null;
  }
  if (!issue) {
    const search = await gh(token, '/search/issues?per_page=5&q=' +
      encodeURIComponent('repo:' + REPO + ' is:issue is:open in:body "' + FP_MARK + ' ' + fp + '"'));
    if (search.ok && search.data && Array.isArray(search.data.items) && search.data.items.length) {
      issue = search.data.items[0];
    }
  }

  if (issue) {
    let n = 1;
    const comments = await gh(token, '/repos/' + REPO + '/issues/' + issue.number + '/comments?per_page=100');
    if (comments.ok && Array.isArray(comments.data)) {
      n = comments.data.filter((c) => String(c.body || '').indexOf(REPEAT_MARK) !== -1).length + 1;
    }
    const posted = await gh(token, '/repos/' + REPO + '/issues/' + issue.number + '/comments', {
      method: 'POST',
      body: JSON.stringify({ body: repeatBody(crash, n, keyless) })
    });
    if (!posted.ok) return send(res, 502, { ok: false, error: 'github_comment_failed', status: posted.status });
    return send(res, 200, {
      ok: true,
      created: false,
      issue: issue.number,
      url: issue.html_url,
      repeat: n,
      keyless: keyless
    });
  }

  const title = ('[crash] ' + oneLine(crash.exception, 90) + ' — ' + oneLine(crash.message, 90)).trim();
  const created = await gh(token, '/repos/' + REPO + '/issues', {
    method: 'POST',
    body: JSON.stringify({ title: title.slice(0, 200), body: issueBody(crash, fp, keyless) })
  });

  if (!created.ok || !created.data || !created.data.number) {
    return send(res, 502, { ok: false, error: 'github_issue_failed', status: created.status });
  }
  return send(res, 200, {
    ok: true,
    created: true,
    issue: created.data.number,
    url: created.data.html_url,
    keyless: keyless
  });
};
