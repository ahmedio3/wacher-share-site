// Shared shell, gate and formatting for the admin pages. Each page supplies
// only its own loader; everything about who may look, and what a refusal says,
// lives here so no page can get it wrong on its own.

import { auth, watchUser, signIn, signOutNow, finishRedirect, signInMessage } from './auth.js';

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
                'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

export function esc(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

export function num(n) {
  const v = Number(n) || 0;
  return new Intl.NumberFormat('en-US').format(v);
}

function cairo(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}

export function dateTime(iso) {
  const d = cairo(iso);
  if (!d) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Cairo'
  }).formatToParts(d).reduce((acc, p) => (acc[p.type] = p.value, acc), {});
  let h = parseInt(parts.hour, 10);
  const suffix = h < 12 ? 'ص' : 'م';
  h = h % 12 || 12;
  return parts.day + ' ' + MONTHS[Number(parts.month) - 1] + ' ' + parts.year +
    '، ' + h + ':' + parts.minute + ' ' + suffix;
}

export function dayOnly(iso) {
  const d = cairo(iso);
  if (!d) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Africa/Cairo'
  }).formatToParts(d).reduce((acc, p) => (acc[p.type] = p.value, acc), {});
  return parts.day + ' ' + MONTHS[Number(parts.month) - 1] + ' ' + parts.year;
}

// A watch-stat day key is already a Cairo calendar day: YYYY-MM-DD.
// Short form for a chart label: "15 ديسمبر".
export function dayShort(key) {
  const m = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return key || '—';
  return Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1];
}

export function dayKey(key) {
  const m = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return key || '—';
  return Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1];
}

export function duration(msValue) {
  const ms = Number(msValue) || 0;
  if (ms < 60 * 1000) return Math.round(ms / 1000) + ' ث';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return minutes + ' د';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? hours + ' س ' + rest + ' د' : hours + ' س';
  const days = Math.floor(hours / 24);
  const h = hours % 24;
  return h ? days + ' يوم ' + h + ' س' : days + ' يوم';
}

// A photo that will not load becomes the same letter avatar as a missing one,
// instead of the browser's broken-image mark.
export function fixAvatars(root) {
  (root || document).querySelectorAll('img.av').forEach((img) => {
    const swap = () => {
      if (!img.isConnected) return;
      const span = document.createElement('span');
      span.className = 'av letter';
      span.textContent = (img.getAttribute('data-name') || '؟').trim().charAt(0).toUpperCase() || '؟';
      if (img.style.width) {
        span.style.width = img.style.width;
        span.style.height = img.style.height;
        span.style.fontSize = img.style.fontSize;
      }
      img.replaceWith(span);
    };
    img.addEventListener('error', swap, { once: true });
    // A photo that already failed while the markup was being parsed never
    // fires another error event, so it is checked once here as well.
    if (img.complete && img.naturalWidth === 0) swap();
  });
}

export function initial(name) {
  const s = String(name || '').trim();
  return s ? s.charAt(0).toUpperCase() : '؟';
}

// ── shell ────────────────────────────────────────────────────────────────

const NAV = [
  { href: '/admin', key: 'overview', label: 'نظرة عامة' },
  { href: '/admin/users', key: 'users', label: 'المستخدمون' },
  { href: '/admin/errors', key: 'errors', label: 'الأعطال' }
];

export function buildTopbar(active) {
  const bar = document.getElementById('topbar');
  const links = NAV.map((n) =>
    '<a href="' + n.href + '"' + (n.key === active ? ' class="on"' : '') + '>' + esc(n.label) + '</a>'
  ).join('');
  bar.innerHTML =
    '<div class="brand">' +
      '<img src="/favicon-192.png" alt="">' +
      '<b>ARIA</b><span>لوحة الإدارة</span>' +
    '</div>' +
    '<nav class="nav">' + links + '</nav>' +
    '<div class="who" id="who"></div>';

  const out = document.createElement('button');
  out.className = 'out';
  out.type = 'button';
  out.textContent = 'خروج';
  out.addEventListener('click', () => signOutNow());
  document.getElementById('who').appendChild(out);
}

function paintWho(user) {
  const who = document.getElementById('who');
  if (!who) return;
  const old = who.querySelector('.person');
  if (old) old.remove();
  if (!user) return;
  const person = document.createElement('span');
  person.className = 'person';
  person.style.display = 'flex';
  person.style.alignItems = 'center';
  person.style.gap = '8px';
  const label = document.createElement('span');
  label.textContent = user.email || user.displayName || '—';
  if (user.photoURL) {
    const img = document.createElement('img');
    img.src = user.photoURL;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    person.appendChild(img);
  }
  person.appendChild(label);
  who.insertBefore(person, who.firstChild);
}

// ── states ───────────────────────────────────────────────────────────────

export function loading(content) {
  content.innerHTML =
    '<div class="card">' +
      '<div class="skel" style="width:38%;margin-bottom:14px"></div>' +
      '<div class="skel" style="width:72%;margin-bottom:10px"></div>' +
      '<div class="skel" style="width:54%"></div>' +
    '</div>';
}

function signInCard(content, notice) {
  content.innerHTML =
    '<div class="gate">' +
      '<img src="/favicon-192.png" alt="">' +
      '<h1>قسم الإدارة</h1>' +
      '<p>مقفول على حساب صاحب التطبيق. الدخول بحساب Google.</p>' +
      (notice ? '<div class="err" style="margin-bottom:16px;text-align:start"><b>' +
        esc(notice.title) + '</b>' + esc(notice.body) + '</div>' : '') +
      '<button class="btn" type="button" id="signIn">الدخول بحساب Google</button>' +
      '<div class="note">لو ظهر إن الدومين مش مسجّل: Firebase ← Authentication ← Settings ← ' +
        'Authorized domains ← ضيف <b>wacher-app.vercel.app</b>.</div>' +
    '</div>';

  const btn = document.getElementById('signIn');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'بيفتح نافذة الدخول…';
    try {
      await signIn();
    } catch (e) {
      signInCard(content, signInMessage(e));
    }
  });
}

export function blocked(content, title, body, extraHtml) {
  content.innerHTML =
    '<div class="gate">' +
      '<img src="/favicon-192.png" alt="">' +
      '<h1>' + esc(title) + '</h1>' +
      '<p>' + esc(body) + '</p>' +
      (extraHtml || '') +
      '<button class="btn ghost" type="button" id="signOut2">خروج</button>' +
    '</div>';
  const out = document.getElementById('signOut2');
  if (out) out.addEventListener('click', () => signOutNow());
}

function errorCard(content, e) {
  const code = String((e && e.code) || '');
  const message = String((e && e.message) || e || '');

  if (code === 'not_admin') {
    const who = auth.currentUser;
    return blocked(content, 'الحساب ده مش حساب الإدارة',
      'الدخول تم، لكن السيرفر رفض يقرا أي بيانات للحساب ده.' +
      (who && who.email ? ' (' + who.email + ')' : ''));
  }
  if (code === 'admin_not_configured' || code === 'not_configured') {
    return blocked(content, 'الإعداد على السيرفر ناقص', message,
      '<div class="note">المتغير المطلوب على Vercel: <b>' +
        (code === 'admin_not_configured' ? 'ADMIN_EMAILS' : 'FIREBASE_SERVICE_ACCOUNT') +
      '</b>. لحد ما يتحط، مفيش بيانات هتظهر.</div>');
  }
  if (code === 'signed_out' || code === 'bad_token' || code === 'no_token' || code === 'http_401') {
    return signInCard(content, { title: 'الدخول انتهى', body: 'سجّل الدخول تاني.' });
  }

  const known = {
    gh_not_configured: 'GH_CRASH_TOKEN مش مضبوط على السيرفر، فمفيش وصول لبلاغات الأعطال.',
    gh_401: 'توكن GitHub مرفوض.',
    gh_403: 'GitHub رفض الطلب (حدود الاستخدام أو صلاحيات التوكن).',
    gh_404: 'ريبو التطبيق مش موجود بالتوكن ده.',
    gh_unreachable: 'مش قادر أوصل GitHub دلوقتي.',
    reports_unavailable: 'بلاغات الأعطال مش متاحة دلوقتي.'
  }[code];

  content.innerHTML =
    '<div class="err"><b>' + esc(known ? 'حصلت مشكلة' : 'القراءة ما تمّتش') + '</b>' +
    esc(known || message) + (known ? '<div style="margin-top:6px;opacity:.7">' + esc(code) + '</div>' : '') +
    '</div>';
}

// ── boot ─────────────────────────────────────────────────────────────────

// opts: { active, load: async ({user, content}) => void }
export function boot(opts) {
  buildTopbar(opts.active);
  const content = document.getElementById('content');
  let started = false;

  finishRedirect();

  watchUser(async (user) => {
    paintWho(user);
    if (!user) {
      started = false;
      signInCard(content, null);
      return;
    }
    if (started) return;
    started = true;
    loading(content);
    try {
      await opts.load({ user: user, content: content });
    } catch (e) {
      started = false;
      errorCard(content, e);
    }
  });
}

export function pageHead(title, subtitle) {
  return '<div class="head"><h1>' + esc(title) + '</h1>' +
    (subtitle ? '<p>' + esc(subtitle) + '</p>' : '') + '</div>';
}
