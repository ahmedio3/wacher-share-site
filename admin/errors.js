import { db } from './db.js';
import { boot, pageHead, esc, num, dateTime } from './ui.js';

const PAGE_SIZE = 25;

const state = {
  content: null,
  kind: 'all',
  version: 'all',
  state: 'all',
  page: 0,
  total: 0,
  allTotal: 0,
  versions: [],
  rows: [],
  open: {}
};

function chips(current, options) {
  return options.map((o) =>
    '<button class="chip' + (o.value === current ? ' on' : '') + '" type="button" data-group="' +
      esc(o.group) + '" data-value="' + esc(o.value) + '">' + esc(o.label) + '</button>').join('');
}

function reportDetail(r) {
  return '<div class="card" style="margin:8px 0 14px">' +
    '<dl class="kv" style="margin-bottom:12px">' +
      '<dt>النوع</dt><dd>' + (r.kind === 'crash' ? 'كراش قاتل' : 'خطأ غير قاتل') + '</dd>' +
      '<dt>عدد المرات</dt><dd>' + esc(num(r.count)) + '</dd>' +
      '<dt>أول بلاغ</dt><dd>' + esc(dateTime(r.createdAt)) + '</dd>' +
      '<dt>آخر مرة</dt><dd>' + esc(dateTime(r.last)) + '</dd>' +
      '<dt>النسخة</dt><dd class="mono">' + esc(r.versionName || '—') + ' (' + esc(r.versionCode || '—') + ')</dd>' +
      '<dt>الجهاز</dt><dd>' + esc(r.device || '—') + '</dd>' +
      '<dt>أندرويد</dt><dd>' + esc(r.android || '—') + '</dd>' +
      '<dt>الخيط</dt><dd class="mono">' + esc(r.thread || '—') + '</dd>' +
      (r.route ? '<dt>الشاشة</dt><dd class="mono">' + esc(r.route) + '</dd>' : '') +
      (r.uid ? '<dt>الحساب</dt><dd class="mono">' + esc(r.uid) + '</dd>' : '') +
      (r.keyless ? '<dt>المفتاح</dt><dd>وصل بدون مفتاح (وضع تحذير)</dd>' : '') +
      '<dt>Issue</dt><dd><a href="' + esc(r.url) + '" target="_blank" rel="noopener" style="color:var(--gold)">#' +
        esc(r.number) + ' على GitHub</a></dd>' +
    '</dl>' +
    '<h2>الرسالة</h2>' +
    '<pre class="stack">' + esc(r.message || '(فاضية)') + '</pre>' +
    '<h2 style="margin-top:12px">الاستثناء</h2>' +
    '<pre class="stack">' + esc(r.exception || '(فاضي)') + '</pre>' +
    '<h2 style="margin-top:12px">الـstack</h2>' +
    '<pre class="stack">' + esc(r.stackTrace || '(فاضي)') + '</pre>' +
  '</div>';
}

function row(r) {
  const open = !!state.open[r.id];
  return '<button class="row" type="button" data-id="' + esc(r.id) + '">' +
    '<span class="main"><span class="t">' + esc(r.exception || r.message || r.title) + '</span>' +
    '<span class="s">' + esc(r.device || '—') + ' · أندرويد ' + esc(r.android || '—') +
      ' · ' + esc(r.versionName || '—') + (r.count > 1 ? ' · ' + esc(num(r.count)) + ' مرة' : '') +
    '</span></span>' +
    '<span class="end">' +
      '<span class="tag ' + (r.kind === 'crash' ? 'crash' : 'error') + '">' +
        (r.kind === 'crash' ? 'كراش' : 'خطأ') + '</span>' +
      '<span class="tag ' + (r.state === 'open' ? 'open' : 'closed') + '">' +
        (r.state === 'open' ? 'مفتوح' : 'مقفول') + '</span>' +
      esc(dateTime(r.last)) +
    '</span></button>' +
    (open ? reportDetail(r) : '');
}

function view() {
  const kindChips = chips(state.kind, [
    { group: 'kind', value: 'all', label: 'الكل' },
    { group: 'kind', value: 'crash', label: 'كراش' },
    { group: 'kind', value: 'error', label: 'خطأ' }
  ]);
  const stateChips = chips(state.state, [
    { group: 'state', value: 'all', label: 'أي حالة' },
    { group: 'state', value: 'open', label: 'مفتوح' },
    { group: 'state', value: 'closed', label: 'مقفول' }
  ]);
  const versions = ['<option value="all">كل النسخ</option>'].concat(
    state.versions.map((v) => '<option value="' + esc(v) + '"' +
      (v === state.version ? ' selected' : '') + '>' + esc(v) + '</option>')).join('');

  const from = state.page * PAGE_SIZE + 1;
  const to = state.page * PAGE_SIZE + state.rows.length;

  return pageHead('الأعطال والكراشات', 'البلاغات اللي التطبيق بيبعتها لـ/api/crash، مباشرة من GitHub') +
    '<div class="card">' +
      // One group per line: the kind, then the status, then the version and the
      // count. They never share a line, at any width.
      '<div class="filter-rows">' +
        '<div class="filters">' + kindChips + '</div>' +
        '<div class="filters">' + stateChips + '</div>' +
        '<div class="filters">' +
          '<select id="version">' + versions + '</select>' +
          '<span class="chip">' + esc(num(state.total)) + ' بلاغ</span>' +
        '</div>' +
      '</div>' +
      '<div class="rows" id="rows">' +
        (state.rows.length ? state.rows.map(row).join('')
          : '<div class="empty">' + (state.allTotal
            ? 'مفيش بلاغات مطابقة للفلتر ده.'
            : 'مفيش بلاغات لسه. مفيش كراشات متسجلة على الريبو.') + '</div>') +
      '</div>' +
      '<div class="pager">' +
        '<button class="btn ghost" type="button" id="prev"' + (state.page === 0 ? ' disabled' : '') + '>السابق</button>' +
        '<span>' + (state.rows.length ? from + '–' + to + ' من ' + num(state.total) : '—') + '</span>' +
        '<button class="btn ghost" type="button" id="next"' +
          ((state.page + 1) * PAGE_SIZE >= state.total ? ' disabled' : '') + '>التالي</button>' +
      '</div>' +
    '</div>';
}

function bind() {
  document.querySelectorAll('.chip[data-group]').forEach((el) => {
    el.addEventListener('click', () => {
      state[el.getAttribute('data-group')] = el.getAttribute('data-value');
      load(0);
    });
  });
  const version = document.getElementById('version');
  if (version) version.addEventListener('change', () => {
    state.version = version.value;
    load(0);
  });
  const prev = document.getElementById('prev');
  const next = document.getElementById('next');
  if (prev) prev.addEventListener('click', () => load(state.page - 1));
  if (next) next.addEventListener('click', () => load(state.page + 1));

  document.querySelectorAll('#rows .row').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-id');
      state.open[id] = !state.open[id];
      state.content.innerHTML = view();
      bind();
    });
  });
}

async function load(page) {
  state.page = Math.max(page, 0);
  state.content.innerHTML = '<div class="card"><div class="skel" style="width:60%"></div></div>';
  const d = await db.errors({
    kind: state.kind,
    version: state.version,
    state: state.state,
    page: state.page,
    size: PAGE_SIZE
  });
  state.rows = d.rows;
  state.total = d.total;
  state.allTotal = d.allTotal;
  state.versions = d.versions;
  state.content.innerHTML = view();
  bind();
}

boot({
  active: 'errors',
  load: async ({ content }) => {
    state.content = content;
    await load(0);
  }
});
