import { db } from './db.js';
import { boot, pageHead, esc, num, dateTime, fixAvatars } from './ui.js';

function stat(value, label, cls) {
  return '<div class="stat' + (cls ? ' ' + cls : '') + '">' +
    '<b>' + esc(num(value)) + '</b><span>' + esc(label) + '</span></div>';
}

function userRow(u) {
  const name = u.displayName || 'مستخدم';
  return '<a class="row" href="/admin/users#u=' + encodeURIComponent(u.id) + '">' +
    (u.photoUrl
      ? '<img class="av" src="' + esc(u.photoUrl) + '" alt="" referrerpolicy="no-referrer" data-name="' + esc(name) + '">'
      : '<span class="av letter">' + esc(name.charAt(0)) + '</span>') +
    '<span class="main"><span class="t">' + esc(name) + '</span>' +
    '<span class="s mono uid">' + esc(u.id.slice(0, 12)) + '…</span></span>' +
    '<span class="end">' + esc(dateTime(u.updatedAt)) + '</span></a>';
}

function showRow(s) {
  return '<div class="row">' +
    '<span class="main"><span class="t">' + esc(s.title || s.id) + '</span>' +
    '<span class="s">' + esc(s.mediaType === 'tv' ? 'مسلسل' : 'فيلم') + '</span></span>' +
    '<span class="end"><span class="num">' + esc(num(s.likeCount)) + '</span> إعجاب</span></div>';
}

function reportRow(r) {
  return '<a class="row" href="' + esc(r.url) + '" target="_blank" rel="noopener">' +
    '<span class="main"><span class="t">' + esc(r.exception || r.message || r.title) + '</span>' +
    '<span class="s">' + esc(r.device || '—') + ' · ' + esc(r.versionName || '—') + '</span></span>' +
    '<span class="end"><span class="tag ' + (r.kind === 'crash' ? 'crash' : 'error') + '">' +
      (r.kind === 'crash' ? 'كراش' : 'خطأ') + '</span>' + esc(dateTime(r.last)) + '</span></a>';
}

boot({
  active: 'overview',
  load: async ({ content }) => {
    const d = await db.overview();
    const c = d.counts;

    content.innerHTML =
      pageHead('نظرة عامة', 'كل الأرقام دي مقروءة من قاعدة البيانات ومن بلاغات التطبيق دلوقتي') +
      '<div class="stats">' +
        stat(c.users, 'حساب') +
        stat(c.likes, 'إعجاب') +
        stat(c.shows, 'عنوان') +
        stat(c.crashes, 'كراش', c.crashes ? 'warn' : '') +
        stat(c.errors, 'خطأ', c.errors ? 'warn' : '') +
        stat(c.openReports, 'بلاغ مفتوح') +
      '</div>' +
      '<div class="split">' +
        '<div class="card"><h2>أحدث الحسابات</h2><div class="rows">' +
          (d.newestUsers.length ? d.newestUsers.map(userRow).join('')
            : '<div class="empty">مفيش حسابات لسه.</div>') +
        '</div></div>' +
        '<div class="card"><h2>الأكثر إعجابًا</h2><div class="rows">' +
          (d.topShows.length ? d.topShows.map(showRow).join('')
            : '<div class="empty">مفيش إعجابات لسه.</div>') +
        '</div></div>' +
      '</div>' +
      '<div class="card" style="margin-top:14px"><h2>أحدث البلاغات</h2><div class="rows">' +
        (d.reportsError
          ? '<div class="empty">بلاغات الأعطال مش متاحة: ' + esc(d.reportsError) + '</div>'
          : (d.latestReports.length ? d.latestReports.map(reportRow).join('')
            : '<div class="empty">مفيش كراشات أو أخطاء متسجلة. ده خبر حلو.</div>')) +
      '</div></div>';

    fixAvatars(content);
  }
});
