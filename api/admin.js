// Every database read the /admin pages make goes through this one function.
// The pages never talk to Firestore or GitHub themselves: they send their
// Firebase ID token, the server checks it against the admin identity, and only
// then reads. The service account key and the GitHub token live in the Vercel
// environment and never leave this file.
//
// Read-only on purpose. There is no write path here at all.
//
// Two sources, both already existing:
//   • Firestore, through the Admin SDK: users, watch stats, likes, shows.
//   • GitHub issues, through the same token /api/crash already writes with:
//     crash and error reports arrive there, one issue per fingerprint, with a
//     hidden "crash-meta:" JSON block in the body and repeat comments.

const admin = require('firebase-admin');

const REPO = 'ahmedio3/wacher';
const META_MARK = 'crash-meta:';
const REPEAT_MARK = '<!-- crash-repeat -->';

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.end(JSON.stringify(body));
}

function fail(res, status, code, message) {
  send(res, status, { ok: false, code: code, message: message });
}

// The key is pasted into the Vercel environment variable as the service account
// JSON. A base64 copy is accepted too, so a paste that breaks the line breaks
// still works. A private key that arrived with literal "\n" is repaired here.
function serviceAccount() {
  const raw = String(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) return null;
  try {
    const text = raw.charAt(0) === '{' ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(text);
    if (!sa.project_id || !sa.client_email || !sa.private_key) return null;
    sa.private_key = String(sa.private_key).replace(/\\n/g, '\n');
    return sa;
  } catch (e) {
    return null;
  }
}

let app = null;
function firestore() {
  if (!app) {
    const sa = serviceAccount();
    if (!sa) return { error: 'missing_key' };
    try {
      app = admin.apps.length
        ? admin.app()
        : admin.initializeApp({ credential: admin.credential.cert(sa), projectId: sa.project_id });
    } catch (e) {
      return { error: 'bad_key' };
    }
  }
  return { db: admin.firestore(app) };
}

// Who is allowed in. Both are set in the Vercel environment; with neither set
// nobody is allowed, and the pages say so instead of showing an empty shell.
function adminIdentity() {
  const list = (v) => String(v || '').split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  return {
    emails: list(process.env.ADMIN_EMAILS).map((s) => s.toLowerCase()),
    uids: list(process.env.ADMIN_UIDS)
  };
}

// Firestore values do not survive JSON on their own.
function plain(value) {
  if (value === null || value === undefined) return value;
  if (typeof value.toDate === 'function') {
    try { return value.toDate().toISOString(); } catch (e) { return null; }
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = plain(value[k]);
    return out;
  }
  return value;
}

function ms(value) {
  const t = Date.parse(value || '');
  return isNaN(t) ? 0 : t;
}

function docRows(snap) {
  return snap.docs.map((d) => Object.assign({ id: d.id }, plain(d.data())));
}

async function countOf(query) {
  try {
    const snap = await query.count().get();
    return snap.data().count;
  } catch (e) {
    const snap = await query.limit(1000).get();
    return snap.size;
  }
}

// ── crash and error reports, from the GitHub issues /api/crash writes ─────

function parseMeta(body) {
  const text = String(body || '');
  const i = text.indexOf(META_MARK);
  if (i === -1) return null;
  const start = i + META_MARK.length;
  const end = text.indexOf(' -->', start);
  if (end === -1) return null;
  try { return JSON.parse(text.slice(start, end).trim()); } catch (e) { return null; }
}

// The issue list is one GitHub call; a warm function keeps it for a minute so
// the overview and the errors page do not each spend a request per visit.
let reportCache = { at: 0, rows: null, error: null };

async function reports() {
  if (reportCache.rows && Date.now() - reportCache.at < 60 * 1000) return reportCache;
  if (reportCache.error && Date.now() - reportCache.at < 60 * 1000) return reportCache;

  const token = process.env.GH_CRASH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    reportCache = { at: Date.now(), rows: null, error: 'gh_not_configured' };
    return reportCache;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  let list = null;
  try {
    const r = await fetch('https://api.github.com/repos/' + REPO +
      '/issues?state=all&per_page=100&sort=created&direction=desc', {
      signal: ctrl.signal,
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'user-agent': 'aria-admin',
        'x-github-api-version': '2022-11-28'
      }
    });
    if (r.ok) list = await r.json();
    else reportCache = { at: Date.now(), rows: null, error: 'gh_' + r.status };
  } catch (e) {
    reportCache = { at: Date.now(), rows: null, error: 'gh_unreachable' };
  } finally {
    clearTimeout(timer);
  }
  if (!Array.isArray(list)) {
    if (!reportCache.rows) reportCache = { at: Date.now(), rows: null, error: reportCache.error || 'gh_bad_response' };
    return reportCache;
  }

  const rows = [];
  for (const issue of list) {
    if (!issue || issue.pull_request) continue;
    const meta = parseMeta(issue.body);
    if (!meta) continue;
    rows.push({
      id: issue.number,
      number: issue.number,
      title: issue.title || '',
      url: issue.html_url || '',
      state: issue.state || 'open',
      labels: (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
      createdAt: issue.created_at || '',
      updatedAt: issue.updated_at || '',
      comments: Number(issue.comments) || 0,
      kind: meta.severity === 'non-fatal' ? 'error' : 'crash',
      severity: meta.severity || 'fatal',
      count: Number(meta.count) || 1,
      last: meta.last || issue.updated_at || '',
      keyless: !!meta.keyless,
      versionName: meta.appVersion || '',
      versionCode: meta.versionCode || '',
      device: meta.device || '',
      android: meta.android || '',
      thread: meta.thread || '',
      route: meta.route || '',
      exception: meta.exception || '',
      message: meta.message || '',
      stackTrace: meta.stack || ''
    });
  }

  reportCache = { at: Date.now(), rows: rows, error: null };
  return reportCache;
}

// ── reads ────────────────────────────────────────────────────────────────

async function overview(db) {
  const usersRef = db.collection('users');
  const showsRef = db.collection('shows');

  const [usersSnap, showsSnap, usersCount, showsCount, reportList] = await Promise.all([
    usersRef.limit(1000).get(),
    showsRef.limit(1000).get(),
    countOf(usersRef).catch(() => 0),
    countOf(showsRef).catch(() => 0),
    reports()
  ]);

  const users = docRows(usersSnap).sort((a, b) => ms(b.updatedAt) - ms(a.updatedAt));
  const shows = docRows(showsSnap);
  const likes = shows.reduce((sum, s) => sum + (Number(s.likeCount) || 0), 0);
  const rows = reportList.rows || [];

  return {
    counts: {
      users: usersCount || users.length,
      shows: showsCount || shows.length,
      likes: likes,
      crashes: rows.filter((r) => r.kind === 'crash').length,
      errors: rows.filter((r) => r.kind === 'error').length,
      openReports: rows.filter((r) => r.state === 'open').length,
      reports: rows.length
    },
    reportsError: reportList.error || null,
    newestUsers: users.slice(0, 6),
    topShows: shows.slice().sort((a, b) => (Number(b.likeCount) || 0) - (Number(a.likeCount) || 0)).slice(0, 6),
    latestReports: rows.slice().sort((a, b) => ms(b.last) - ms(a.last)).slice(0, 6)
  };
}

async function usersList(db, body) {
  const size = Math.min(Math.max(Number(body.size) || 25, 5), 100);
  const page = Math.max(Number(body.page) || 0, 0);

  const snap = await db.collection('users').limit(1000).get();
  const rows = docRows(snap).sort((a, b) => ms(b.updatedAt) - ms(a.updatedAt));
  const slice = rows.slice(page * size, page * size + size);

  // A like count per row, from the account's own mirror. Done in small batches
  // so a page of rows costs a page of counts, not one query per account.
  for (let i = 0; i < slice.length; i += 8) {
    await Promise.all(slice.slice(i, i + 8).map(async (row) => {
      try {
        const c = await db.collection('users').doc(row.id).collection('likedShows').count().get();
        row.likes = c.data().count;
      } catch (e) {
        row.likes = null;
      }
    }));
  }

  return { total: rows.length, page: page, size: size, rows: slice, truncated: snap.size >= 1000 };
}

function summariseStats(blob) {
  if (!blob || typeof blob !== 'object') return null;
  const titles = Object.keys(blob.titles || {}).map((key) => {
    const t = blob.titles[key] || {};
    return {
      key: key,
      title: t.title || key,
      type: t.type || 'movie',
      poster: t.poster || '',
      episodes: Number(t.episodes) || 0,
      ms: Number(t.ms) || 0,
      last: Number(t.last) || 0
    };
  }).sort((a, b) => b.ms - a.ms);

  const days = Object.keys(blob.days || {}).map((key) => ({
    day: key,
    ms: Number((blob.days[key] || {}).ms) || 0,
    episodes: Number((blob.days[key] || {}).episodes) || 0
  })).sort((a, b) => (a.day < b.day ? 1 : -1));

  const sessions = (Array.isArray(blob.sessions) ? blob.sessions : []).map((s) => ({
    title: s.t || '',
    mediaKey: s.k || '',
    type: s.ty || '',
    season: Number(s.s) || 0,
    episode: Number(s.e) || 0,
    openedAt: Number(s.a) || 0,
    endedAt: Number(s.b) || 0,
    ms: Number(s.w) || 0,
    completed: !!s.c
  })).sort((a, b) => b.openedAt - a.openedAt);

  return {
    totalMs: Number(blob.totalMs) || 0,
    totalEpisodes: Number(blob.totalEpisodes) || 0,
    titlesCount: titles.length,
    sessionsCount: sessions.length,
    titles: titles.slice(0, 30),
    days: days.slice(0, 21),
    sessions: sessions.slice(0, 40)
  };
}

async function userDetail(db, body) {
  const uid = String(body.uid || '').trim();
  if (!uid) return { error: 'missing_uid' };
  const ref = db.collection('users').doc(uid);

  const [userSnap, statsSnap, likesSnap] = await Promise.all([
    ref.get(),
    ref.collection('watchStats').doc('summary').get().catch(() => null),
    ref.collection('likedShows').limit(300).get().catch(() => null)
  ]);

  if (!userSnap.exists) return { error: 'not_found' };

  let stats = null;
  let statsRaw = null;
  let statsUpdatedAt = null;
  if (statsSnap && statsSnap.exists) {
    statsRaw = statsSnap.get('json') || null;
    statsUpdatedAt = plain(statsSnap.get('updatedAt'));
    try { stats = summariseStats(typeof statsRaw === 'string' ? JSON.parse(statsRaw) : statsRaw); }
    catch (e) { stats = null; }
  }

  const likes = likesSnap
    ? docRows(likesSnap).sort((a, b) => ms(b.likedAt) - ms(a.likedAt))
    : [];

  return {
    user: Object.assign({ id: uid }, plain(userSnap.data())),
    stats: stats,
    statsUpdatedAt: statsUpdatedAt,
    statsMissing: !stats,
    likes: likes
  };
}

async function reportsList(body) {
  const size = Math.min(Math.max(Number(body.size) || 25, 5), 100);
  const page = Math.max(Number(body.page) || 0, 0);
  const kind = String(body.kind || 'all');
  const version = String(body.version || 'all');
  const state = String(body.state || 'all');

  const list = await reports();
  if (!list.rows) return { error: list.error || 'reports_unavailable' };

  const all = list.rows;
  const versions = Array.from(new Set(all.map((r) => r.versionName).filter(Boolean))).sort();
  let rows = all;
  if (kind === 'crash' || kind === 'error') rows = rows.filter((r) => r.kind === kind);
  if (version !== 'all') rows = rows.filter((r) => r.versionName === version);
  if (state === 'open' || state === 'closed') rows = rows.filter((r) => r.state === state);

  return {
    total: rows.length,
    allTotal: all.length,
    versions: versions,
    kind: kind,
    version: version,
    state: state,
    page: page,
    size: size,
    rows: rows.slice(page * size, page * size + size)
  };
}

// ── handler ──────────────────────────────────────────────────────────────

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return fail(res, 405, 'method_not_allowed', 'POST only');
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  if (!body || typeof body !== 'object') return fail(res, 400, 'bad_body', 'body must be JSON');

  const identity = adminIdentity();
  if (!identity.emails.length && !identity.uids.length) {
    return fail(res, 503, 'admin_not_configured',
      'ADMIN_EMAILS is not set on the server, so nobody is allowed in yet.');
  }

  const store = firestore();
  if (store.error) {
    return fail(res, 503, 'not_configured',
      store.error === 'missing_key'
        ? 'FIREBASE_SERVICE_ACCOUNT is not set on the server.'
        : 'FIREBASE_SERVICE_ACCOUNT could not be read as a service account key.');
  }

  const token = String(body.idToken || '').trim();
  if (!token) return fail(res, 401, 'no_token', 'sign in first');

  let decoded;
  try {
    decoded = await admin.auth(app).verifyIdToken(token, true);
  } catch (e) {
    return fail(res, 401, 'bad_token', 'the sign-in could not be verified');
  }

  const email = String(decoded.email || '').toLowerCase();
  const allowed = (email && identity.emails.indexOf(email) !== -1) ||
                  identity.uids.indexOf(decoded.uid) !== -1;
  if (!allowed) {
    return fail(res, 403, 'not_admin', 'this account is not the admin account');
  }

  const db = store.db;
  const action = String(body.a || '');
  try {
    if (action === 'overview') return send(res, 200, Object.assign({ ok: true }, await overview(db)));
    if (action === 'users') return send(res, 200, Object.assign({ ok: true }, await usersList(db, body)));
    if (action === 'user') {
      const detail = await userDetail(db, body);
      if (detail.error) return fail(res, 404, detail.error, 'that account was not found');
      return send(res, 200, Object.assign({ ok: true }, detail));
    }
    if (action === 'errors') {
      const list = await reportsList(body);
      if (list.error) return fail(res, 502, list.error, 'the crash reports could not be read');
      return send(res, 200, Object.assign({ ok: true }, list));
    }
    return fail(res, 400, 'unknown_action', 'unknown action');
  } catch (e) {
    return fail(res, 500, 'read_failed', String((e && e.message) || e));
  }
};
