import { db } from './db.js';
import { boot, pageHead, esc, num, dateTime, dayShort, duration, fixAvatars } from './ui.js';

const PAGE_SIZE = 25;

const state = {
  content: null,
  page: 0,
  total: 0,
  rows: [],
  filter: '',
  truncated: false
};

function uidFromHash() {
  const m = String(location.hash || '').match(/^#u=(.+)$/);
  return m ? decodeURIComponent(m[1]) : '';
}

function visibleRows() {
  const q = state.filter.trim().toLowerCase();
  if (!q) return state.rows;
  return state.rows.filter((u) =>
    String(u.displayName || '').toLowerCase().indexOf(q) !== -1 ||
    String(u.id || '').toLowerCase().indexOf(q) !== -1);
}

function userRow(u) {
  const name = u.displayName || 'مستخدم';
  return '<button class="row" type="button" data-uid="' + esc(u.id) + '">' +
    (u.photoUrl
      ? '<img class="av" src="' + esc(u.photoUrl) + '" alt="" referrerpolicy="no-referrer" data-name="' + esc(name) + '">'
      : '<span class="av letter">' + esc(name.charAt(0)) + '</span>') +
    '<span class="main"><span class="t">' + esc(name) + '</span>' +
    '<span class="s mono uid">' + esc(u.id) + '</span></span>' +
    '<span class="end">' +
      (u.likes === null || u.likes === undefined ? '' :
        '<span class="num">' + esc(num(u.likes)) + '</span> إعجاب · ') +
      esc(dateTime(u.updatedAt)) +
    '</span></button>';
}

function listView() {
  const rows = visibleRows();
  const from = state.page * PAGE_SIZE + 1;
  const to = state.page * PAGE_SIZE + rows.length;

  return pageHead('المستخدمون', 'كل حساب في قاعدة البيانات، وكل التفاصيل اللي متخزنة عنه') +
    '<div class="card">' +
      '<div class="filters">' +
        '<input type="search" id="q" class="grow" placeholder="دوّر بالاسم أو بالـuid" value="' +
          esc(state.filter) + '">' +
        '<span class="chip">' + esc(num(state.total)) + ' حساب</span>' +
      '</div>' +
      '<div class="rows" id="rows">' +
        (rows.length ? rows.map(userRow).join('')
          : '<div class="empty">' + (state.filter ? 'مفيش نتائج للبحث ده.' : 'مفيش حسابات لسه.') + '</div>') +
      '</div>' +
      '<div class="pager">' +
        '<button class="btn ghost" type="button" id="prev"' +
          (state.page === 0 ? ' disabled' : '') + '>السابق</button>' +
        '<span>' + (state.rows.length ? from + '–' + to + ' من ' + num(state.total) : '—') + '</span>' +
        '<button class="btn ghost" type="button" id="next"' +
          ((state.page + 1) * PAGE_SIZE >= state.total ? ' disabled' : '') + '>التالي</button>' +
      '</div>' +
      (state.truncated
        ? '<div class="empty">فيه أكتر من 1000 حساب؛ المعروض أول 1000.</div>' : '') +
    '</div>';
}

function bindList() {
  const q = document.getElementById('q');
  q.addEventListener('input', () => {
    state.filter = q.value;
    const box = document.getElementById('rows');
    const rows = visibleRows();
    box.innerHTML = rows.length ? rows.map(userRow).join('')
      : '<div class="empty">مفيش نتائج للبحث ده.</div>';
    bindRowClicks();
  });

  const prev = document.getElementById('prev');
  const next = document.getElementById('next');
  if (prev) prev.addEventListener('click', () => go(state.page - 1));
  if (next) next.addEventListener('click', () => go(state.page + 1));
  bindRowClicks();
}

function bindRowClicks() {
  document.querySelectorAll('#rows .row').forEach((el) => {
    el.addEventListener('click', () => {
      location.hash = 'u=' + encodeURIComponent(el.getAttribute('data-uid'));
    });
  });
}

async function go(page) {
  state.page = Math.max(page, 0);
  state.content.innerHTML = '<div class="card"><div class="skel" style="width:60%"></div></div>';
  const d = await db.users(state.page, PAGE_SIZE);
  state.rows = d.rows;
  state.total = d.total;
  state.truncated = !!d.truncated;
  state.content.innerHTML = listView();
  bindList();
  fixAvatars(state.content);
}

function statLine(label, value) {
  return '<dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd>';
}

function statsCard(d) {
  const s = d.stats;
  if (!s) {
    return '<div class="card"><h2>إحصائيات المشاهدة</h2>' +
      '<div class="empty">مفيش إحصائيات محفوظة على السحابة للحساب ده.</div></div>';
  }

  const maxDay = Math.max.apply(null, s.days.map((x) => x.ms).concat([1]));
  const bars = s.days.slice(0, 14).map((day) =>
    '<div class="bar"><span class="lbl">' + esc(dayShort(day.day)) + '</span>' +
    '<span class="track"><span class="fill" style="width:' +
      Math.round((day.ms / maxDay) * 100) + '%"></span></span>' +
    '<span class="val">' + esc(duration(day.ms)) + '</span></div>').join('');

  const titles = s.titles.slice(0, 12).map((t) =>
    '<div class="row"><span class="main"><span class="t">' + esc(t.title) + '</span>' +
    '<span class="s">' + esc(t.type === 'tv' ? 'مسلسل' : 'فيلم') + ' · ' +
      esc(num(t.episodes)) + ' حلقة · آخر مرة ' + esc(dateTime(new Date(t.last).toISOString())) +
    '</span></span><span class="end"><span class="num">' + esc(duration(t.ms)) + '</span></span></div>').join('');

  const sessions = s.sessions.slice(0, 15).map((x) =>
    '<div class="row"><span class="main"><span class="t">' + esc(x.title || x.mediaKey) + '</span>' +
    '<span class="s">' + (x.season ? 'الموسم ' + esc(x.season) + ' · الحلقة ' + esc(x.episode) + ' · ' : '') +
      esc(dateTime(new Date(x.openedAt).toISOString())) +
      (x.completed ? ' · اتفرج للآخر' : '') + '</span></span>' +
    '<span class="end"><span class="num">' + esc(duration(x.ms)) + '</span></span></div>').join('');

  return '<div class="card"><h2>إحصائيات المشاهدة</h2>' +
    '<div class="stats" style="margin-bottom:14px">' +
      '<div class="stat"><b>' + esc(duration(s.totalMs)) + '</b><span>إجمالي المشاهدة</span></div>' +
      '<div class="stat"><b>' + esc(num(s.totalEpisodes)) + '</b><span>حلقة</span></div>' +
      '<div class="stat"><b>' + esc(num(s.titlesCount)) + '</b><span>عنوان</span></div>' +
      '<div class="stat"><b>' + esc(num(s.sessionsCount)) + '</b><span>جلسة</span></div>' +
    '</div>' +
    '<dl class="kv" style="margin-bottom:14px">' +
      statLine('آخر تحديث للسحابة', dateTime(d.statsUpdatedAt)) +
    '</dl>' +
    (bars ? '<h2 style="margin-top:6px">آخر الأيام</h2><div class="bars" style="margin-bottom:14px">' + bars + '</div>' : '') +
    (titles ? '<h2>العناوين</h2><div class="rows" style="margin-bottom:14px">' + titles + '</div>' : '') +
    (sessions ? '<h2>آخر الجلسات</h2><div class="rows">' + sessions + '</div>' : '') +
  '</div>';
}

function likesCard(d) {
  const rows = d.likes.map((l) =>
    '<div class="row"><span class="main"><span class="t">' + esc(l.title || l.id) + '</span>' +
    '<span class="s mono">' + esc(l.id) + '</span></span>' +
    '<span class="end">' + esc(dateTime(l.likedAt)) + '</span></div>').join('');
  return '<div class="card"><h2>الإعجابات (' + esc(num(d.likes.length)) + ')</h2>' +
    '<div class="rows">' + (rows || '<div class="empty">مفيش إعجابات.</div>') + '</div></div>';
}

async function detailView(uid) {
  state.content.innerHTML =
    '<a class="back" href="/admin/users">→ رجوع لكل الحسابات</a>' +
    '<div class="card"><div class="skel" style="width:50%"></div></div>';

  const d = await db.user(uid);
  const u = d.user;
  const name = u.displayName || 'مستخدم';

  state.content.innerHTML =
    '<a class="back" href="/admin/users">→ رجوع لكل الحسابات</a>' +
    '<div class="card">' +
      '<div style="display:flex;align-items:center;gap:14px;margin-bottom:14px">' +
        (u.photoUrl
          ? '<img class="av" style="width:56px;height:56px" src="' + esc(u.photoUrl) + '" alt="" referrerpolicy="no-referrer" data-name="' + esc(name) + '">'
          : '<span class="av letter" style="width:56px;height:56px;font-size:22px">' + esc(name.charAt(0)) + '</span>') +
        '<div><div style="font-size:17px;font-weight:600">' + esc(name) + '</div>' +
        '<div class="mono" style="color:var(--muted);font-size:12px">' + esc(u.id) + '</div></div>' +
      '</div>' +
      '<dl class="kv">' +
        statLine('آخر ظهور', dateTime(u.updatedAt)) +
        statLine('عدد الإعجابات', num(d.likes.length)) +
      '</dl>' +
    '</div>' +
    statsCard(d) +
    likesCard(d);
  fixAvatars(state.content);
}

boot({
  active: 'users',
  load: async ({ content }) => {
    state.content = content;

    const render = async () => {
      const uid = uidFromHash();
      if (uid) {
        try { await detailView(uid); }
        catch (e) {
          content.innerHTML = '<a class="back" href="/admin/users">→ رجوع لكل الحسابات</a>' +
            '<div class="err"><b>الحساب ده ما اتقراش</b>' + esc((e && e.message) || e) + '</div>';
        }
        return;
      }
      await go(0);
    };

    window.addEventListener('hashchange', render);
    await render();
  }
});
