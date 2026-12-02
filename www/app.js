'use strict';

/* ---------- Capacitor plugins (absent in a plain browser) ---------- */
const Cap = window.Capacitor || null;
const Plugins = (Cap && Cap.Plugins) || {};
const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const LN = isNative ? Plugins.LocalNotifications : null;
const Prefs = isNative ? Plugins.Preferences : null;
const AppPlugin = isNative ? Plugins.App : null;
const StatusBar = isNative ? Plugins.StatusBar : null;

const STORE_KEY = 'checklist.v1';
const THEME_KEY = 'checklist.theme';

/* ---------- Light / night theme ---------- */
let theme = 'light';
try { if (localStorage.getItem(THEME_KEY) === 'dark') theme = 'dark'; } catch (e) { /* ignore */ }
document.documentElement.dataset.theme = theme;

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const bg = theme === 'dark' ? '#16150F' : '#F7F6F0';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', bg);
  if (StatusBar) {
    StatusBar.setBackgroundColor({ color: bg }).catch(() => {});
    StatusBar.setStyle({ style: theme === 'dark' ? 'DARK' : 'LIGHT' }).catch(() => {});
  }
}

function setTheme(next) {
  theme = next;
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* ignore */ }
  if (Prefs) Prefs.set({ key: THEME_KEY, value: theme }).catch(() => {});
  applyTheme();
}
const CHANNEL_ID = 'reminders';

/* ---------- Icons ---------- */
const svg = (w, body, sw = 2) =>
  `<svg aria-hidden="true" width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const I = {
  moon: () => svg(20, '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"></path>'),
  sun: () => svg(20, '<circle cx="12" cy="12" r="4"></circle><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"></path>'),
  check: (w = 16, sw = 3) => svg(w, '<path d="M5 12.5l4.5 4.5L19 7.5"></path>', sw),
  back: () => svg(20, '<path d="M15 5l-7 7 7 7"></path>', 2.2),
  bell: (w = 22) => svg(w, '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16z"></path><path d="M10 20.5a2 2 0 0 0 4 0"></path>', 2.1),
  pencil: () => svg(21, '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"></path><path d="M13.5 6.5l4 4"></path>', 2.1),
  trash: () => svg(18, '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"></path>'),
  reset: () => svg(18, '<path d="M20 11a8 8 0 1 0-2.3 5.7"></path><path d="M20 4v7h-7"></path>'),
  chev: () => svg(20, '<path d="M9 5l7 7-7 7"></path>'),
  plus: () => svg(20, '<path d="M12 5v14"></path><path d="M5 12h14"></path>', 2.4),
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Data ---------- */
let data = { v: 1, nextNid: 1, lists: [] };

function defaultRemind() {
  return { on: false, many: false, at: '18:00', every: 2, from: '09:00', to: '21:00', days: 'all' };
}

function newList(name, text) {
  return {
    id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    nid: data.nextNid++,
    name, text, done: {},
    remind: defaultRemind(),
  };
}

/** Items of a list text: [{gap:true} | {name}] with outer blank lines dropped. */
function parse(text) {
  const rows = [];
  for (const line of (text || '').split('\n')) {
    const name = line.trim();
    rows.push(name ? { name } : { gap: true });
  }
  while (rows.length && rows[0].gap) rows.shift();
  while (rows.length && rows[rows.length - 1].gap) rows.pop();
  return rows;
}

function stats(list) {
  const names = parse(list.text).filter((r) => !r.gap).map((r) => r.name);
  const left = names.filter((n) => !list.done[n]);
  return { total: names.length, done: names.length - left.length, left };
}

async function load() {
  let raw = null;
  try {
    if (Prefs) raw = (await Prefs.get({ key: STORE_KEY })).value;
  } catch (e) { /* fall back to localStorage */ }
  if (!raw) {
    try { raw = localStorage.getItem(STORE_KEY); } catch (e) { /* ignore */ }
  }
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.lists)) data = parsed;
    } catch (e) { /* keep defaults */ }
  }
  for (const l of data.lists) l.remind = Object.assign(defaultRemind(), l.remind || {});
}

let saveTimer = null;
function save() {
  const raw = JSON.stringify(data);
  try { localStorage.setItem(STORE_KEY, raw); } catch (e) { /* ignore */ }
  if (Prefs) Prefs.set({ key: STORE_KEY, value: raw }).catch(() => {});
  clearTimeout(saveTimer);
  saveTimer = setTimeout(reschedule, 600);
}

const byId = (id) => data.lists.find((l) => l.id === id);

/* ---------- Reminders ---------- */
const toMin = (t) => { const [h, m] = (t || '0:0').split(':').map(Number); return h * 60 + m; };
const fmt = (m) => Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');

function reminderTimes(r) {
  if (!r.many) return [toMin(r.at)];
  const from = toMin(r.from), to = toMin(r.to), step = r.every * 60;
  const out = [];
  for (let m = from; m <= to; m += step) out.push(m);
  return out;
}

// Capacitor weekday numbers: 1 = Sunday ... 7 = Saturday
const DAY_SETS = { all: null, weekdays: [2, 3, 4, 5, 6], weekends: [7, 1] };
const DAY_WORDS = { all: 'каждый день', weekdays: 'по будням', weekends: 'по выходным' };

function reminderSummary(r) {
  const times = reminderTimes(r);
  if (!times.length) return null;
  if (!r.many) return `Один раз ${DAY_WORDS[r.days]} в ${fmt(times[0])}.`;
  const n = times.length;
  const many = (n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14)) ? 'раза' : 'раз';
  return `${n} ${many} ${DAY_WORDS[r.days]}: ${times.map(fmt).join(', ')}.`;
}

let scheduling = Promise.resolve();
function reschedule() {
  if (!LN) return Promise.resolve();
  scheduling = scheduling.then(doReschedule).catch((e) => console.warn('reschedule failed', e));
  return scheduling;
}

async function doReschedule() {
  const pending = await LN.getPending();
  if (pending && pending.notifications && pending.notifications.length) {
    await LN.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
  }
  const perm = await LN.checkPermissions();
  if (perm.display !== 'granted') return;

  const notifications = [];
  for (const list of data.lists) {
    const r = list.remind;
    if (!r.on) continue;
    const s = stats(list);
    if (!s.left.length) continue; // everything bought: stay quiet
    const title = `${list.name}: осталось ${s.left.length}`;
    const shown = s.left.slice(0, 4).join(', ');
    const body = s.left.length > 4 ? `${shown} и ещё ${s.left.length - 4}` : shown;
    const days = DAY_SETS[r.days];
    let k = 0;
    for (const m of reminderTimes(r)) {
      const hour = Math.floor(m / 60), minute = m % 60;
      for (const weekday of (days || [null])) {
        const on = weekday ? { weekday, hour, minute } : { hour, minute };
        notifications.push({
          id: list.nid * 128 + (k++ % 128),
          title, body,
          channelId: CHANNEL_ID,
          smallIcon: 'ic_stat_list',
          iconColor: '#F5C518',
          extra: { listId: list.id },
          schedule: { on, allowWhileIdle: true },
        });
      }
    }
  }
  if (notifications.length) await LN.schedule({ notifications });
}

async function ensurePermission() {
  if (!LN) return 'unsupported';
  let p = await LN.checkPermissions();
  if (p.display !== 'granted') p = await LN.requestPermissions();
  return p.display;
}

/* ---------- UI state ---------- */
const ui = {
  screen: 'lists',  // lists | list | edit | new
  listId: null,
  sheet: false,
  confirmDelete: false,
  confirmClear: false,
  permError: false,
  draft: null,
};

const app = document.getElementById('app');

/* The screen the user was on is saved, so that after switching to another app
   (Android may close this one in the background) the same list opens again. */
const UI_KEY = 'checklist.ui';
let uiScroll = 0;
function saveUi() {
  if (ui.screen === 'edit' || ui.screen === 'new') {
    const ed = document.getElementById('text') ? readEditor() : null;
    if (ed) ui.draft = ed;
  }
  const raw = JSON.stringify({ screen: ui.screen, listId: ui.listId, draft: ui.draft, scroll: uiScroll });
  try { localStorage.setItem(UI_KEY, raw); } catch (e) { /* ignore */ }
  if (Prefs) Prefs.set({ key: UI_KEY, value: raw }).catch(() => {});
}
async function loadUi() {
  // Opened anew by the user (not brought back after switching apps): start on all lists.
  try {
    if (Prefs && (await Prefs.get({ key: 'checklist.launch' })).value === 'fresh') return;
  } catch (e) { /* unknown: restore as before */ }
  let raw = null;
  try { if (Prefs) raw = (await Prefs.get({ key: UI_KEY })).value; } catch (e) { /* ignore */ }
  if (!raw) { try { raw = localStorage.getItem(UI_KEY); } catch (e) { /* ignore */ } }
  if (!raw) return;
  try {
    const st = JSON.parse(raw);
    if (!['lists', 'list', 'edit', 'new'].includes(st.screen)) return;
    if ((st.screen === 'list' || st.screen === 'edit') && !byId(st.listId)) return;
    ui.screen = st.screen;
    ui.listId = st.listId || null;
    ui.draft = st.draft || null;
    uiScroll = st.scroll || 0;
  } catch (e) { /* start from the lists */ }
}
let uiTimer = null;
function saveUiSoon() { clearTimeout(uiTimer); uiTimer = setTimeout(saveUi, 300); }

function go(screen, listId) {
  ui.screen = screen;
  if (listId !== undefined) ui.listId = listId;
  ui.sheet = false;
  ui.confirmDelete = false;
  ui.confirmClear = false;
  ui.draft = null;
  uiScroll = 0;
  render();
  const body = app.querySelector('.body');
  if (body) body.scrollTop = 0;
  saveUi();
}

function render() {
  const list = byId(ui.listId);
  if ((ui.screen === 'list' || ui.screen === 'edit') && !list) ui.screen = 'lists';
  let html = '';
  if (ui.screen === 'lists') html = renderLists();
  else if (ui.screen === 'list') html = renderList(list);
  else if (ui.screen === 'edit') html = renderEdit(list);
  else if (ui.screen === 'new') html = renderNew();
  if (ui.sheet && list) html += renderSheet(list);
  app.innerHTML = html;
  syncEditor();
}

/* ---------- Text editor with a checkbox at the start of every item ----------
   The textarea stays a plain text field. Under it a copy of the text is drawn
   line by line (so done items can be struck through), and a checkbox is placed
   next to the first visual line of every item. Wrapped continuations and empty
   lines get no checkbox. */
const ED_PAD_TOP = 12;
const ED_LINE = 32;   // line height, px
const ED_BOX = 18;

function editorHtml(text, placeholder) {
  return `<div class="editor">
      <div class="ed-gutter"><div class="ed-boxes"></div></div>
      <div class="ed-back" aria-hidden="true"><div class="ed-lines"></div></div>
      <textarea id="text" class="text" spellcheck="true" autocapitalize="sentences"${placeholder ? ` placeholder="${placeholder}"` : ''}>${esc(text)}</textarea>
    </div>`;
}

function syncEditor() {
  const ta = document.getElementById('text');
  const linesEl = app.querySelector('.ed-lines');
  const boxesEl = app.querySelector('.ed-boxes');
  if (!ta || !linesEl || !boxesEl) return;
  const list = ui.screen === 'edit' ? byId(ui.listId) : null;
  const done = (list && list.done) || {};
  const lines = ta.value.split('\n');
  linesEl.innerHTML = lines.map((line) => {
    const name = line.trim();
    return `<div class="ed-line${name && done[name] ? ' done' : ''}">${line ? esc(line) : '\u200b'}</div>`;
  }).join('');
  const rows = linesEl.children;
  let boxes = '';
  lines.forEach((line, i) => {
    const name = line.trim();
    if (!name) return;
    const d = !!done[name];
    const top = ED_PAD_TOP + rows[i].offsetTop + (ED_LINE - ED_BOX) / 2;
    boxes += `<button class="ed-box${d ? ' on' : ''}" style="top:${top}px" data-act="${list ? 'etoggle' : ''}" data-name="${esc(name)}" role="checkbox" aria-checked="${d}" aria-label="${esc(name)}" tabindex="-1">${I.check(11, 3.4)}</button>`;
  });
  boxesEl.innerHTML = boxes;
  scrollEditor();
}

function scrollEditor() {
  const ta = document.getElementById('text');
  if (!ta) return;
  const t = `translateY(${-ta.scrollTop}px)`;
  const l = app.querySelector('.ed-lines'), b = app.querySelector('.ed-boxes');
  if (l) l.style.transform = t;
  if (b) b.style.transform = t;
}

const plural = (n, one, few, many) =>
  n % 10 === 1 && n % 100 !== 11 ? one : (n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14)) ? few : many;

/** Re-render without losing the scroll position of the list. */
function renderKeep() {
  const body = app.querySelector('.body');
  const top = body ? body.scrollTop : 0;
  render();
  const nb = app.querySelector('.body');
  if (nb) nb.scrollTop = top;
}

/** Removes done items; empty lines left without a group around them go too. */
function removeDone(list) {
  const out = [];
  for (const line of list.text.split('\n')) {
    const name = line.trim();
    if (name && list.done[name]) continue;
    if (!name && (!out.length || !out[out.length - 1].trim())) continue;
    out.push(line);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  list.text = out.join('\n');
  list.done = {};
}

let toastTimer = null;
function showUndo(text, onUndo) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.innerHTML = `<span></span><button type="button">Вернуть</button>`;
  t.querySelector('span').textContent = text;
  t.querySelector('button').addEventListener('click', () => { t.remove(); clearTimeout(toastTimer); onUndo(); });
  document.body.append(t);
  toastTimer = setTimeout(() => t.remove(), 5000);
}

/* ---------- Screens ---------- */
function renderLists() {
  const n = data.lists.length;
  let body = '';
  if (!n) {
    body = `<div class="empty"><p>Здесь будут ваши списки: продукты, аптека, дела на даче.</p>
      <button class="new-list" data-act="new">${I.plus()}Создать первый список</button></div>`;
  } else {
    body = '<div class="lists">' + data.lists.map((l) => {
      const s = stats(l);
      const pct = s.total ? Math.round(s.done / s.total * 100) : 0;
      const bell = l.remind.on ? `<span class="bell-mark" role="img" aria-label="Напоминания включены">${I.bell(16)}</span>` : '';
      const meta = s.total
        ? `<span class="bar"><i style="width:${pct}%"></i></span><span class="count">${s.done} из ${s.total}</span>`
        : '<span class="count">Пустой список</span>';
      return `<button class="list-card" data-act="open" data-id="${l.id}">
          <span class="info"><span class="title"><span>${esc(l.name)}</span>${bell}</span><span class="meta">${meta}</span></span>
          <span class="chev">${I.chev()}</span>
        </button>`;
    }).join('') + `<button class="new-list" data-act="new">${I.plus()}Новый список</button></div>`;
  }
  if (window.APP_VERSION) body += `<p class="version">Версия ${esc(window.APP_VERSION)}</p>`;
  return `<div class="screen">
    <header class="head top"><div class="theme-row">
      <button class="icon-btn" data-act="theme" aria-label="${theme === 'dark' ? 'Светлая тема' : 'Ночная тема'}">${theme === 'dark' ? I.sun() : I.moon()}</button>
    </div></header>
    <main class="body">${body}</main>
  </div>`;
}

function renderList(list) {
  const rows = parse(list.text);
  const s = stats(list);
  const pct = s.total ? Math.round(s.done / s.total * 100) : 0;
  const r = list.remind;
  const bellCls = r.on ? 'on' : 'off';
  const bellLabel = r.on ? 'Напоминания включены, изменить' : 'Включить напоминания';
  let body;
  if (!s.total) {
    body = `<div class="empty"><p>Список пока пустой.</p>
      <button class="pill primary" data-act="edit">${I.pencil()}Добавить товары</button></div>`;
  } else {
    body = '<div class="card">' + rows.map((row) => {
      if (row.gap) return '<div class="gap"></div>';
      const d = !!list.done[row.name];
      return `<div class="item${d ? ' done' : ''}">
          <button class="tick" data-act="toggle" data-name="${esc(row.name)}" role="checkbox" aria-checked="${d}" aria-label="${esc(row.name)}"><span class="box">${I.check(11, 3.4)}</span></button><span class="name">${esc(row.name)}</span>
        </div>`;
    }).join('') + '</div>' +
      (!s.done ? '' : ui.confirmClear
        ? `<div class="confirm" style="padding-top:16px"><span>Удалить ${s.done} ${plural(s.done, 'пункт', 'пункта', 'пунктов')}?</span>
            <button class="danger-btn" data-act="clear-yes">Удалить</button>
            <button class="ghost" data-act="clear-no">Отмена</button></div>`
        : `<div class="foot"><button class="ghost" data-act="reset">${I.reset()}Снять отметки</button>
            <button class="ghost delete" data-act="clear-done">${I.trash()}Удалить отмеченные</button></div>`);
  }
  return `<div class="screen">
    <header class="head">
      <button class="back" data-act="lists">${I.back()}Списки</button>
      <div class="row">
        <h1>${esc(list.name)}</h1>
        <div class="icons">
          <button class="icon-btn ${bellCls}" data-act="sheet" aria-label="${bellLabel}">${I.bell()}</button>
          <button class="icon-btn" data-act="edit" aria-label="Изменить список">${I.pencil()}</button>
        </div>
      </div>
      ${s.total ? `<div class="progress"><div class="bar"><i style="width:${pct}%"></i></div><div class="count">Куплено ${s.done} из ${s.total}</div></div>` : ''}
    </header>
    <main class="body">${body}</main>
  </div>`;
}

function renderEdit(list) {
  const d = ui.draft || { name: list.name, text: list.text };
  const del = ui.confirmDelete
    ? `<div class="confirm"><span>Удалить «${esc(list.name)}»?</span>
        <button class="danger-btn" data-act="delete-yes">Удалить</button>
        <button class="ghost" data-act="delete-no">Отмена</button></div>`
    : `<button class="ghost delete" data-act="delete">Удалить список</button>`;
  return `<div class="screen">
    <header class="head top">
      <div class="row">
        <label for="name" class="sr">Название списка</label>
        <input id="name" class="title-input" value="${esc(d.name)}" autocomplete="off" enterkeyhint="done">
        <button class="pill primary" data-act="save">${I.check(18, 2.6)}Готово</button>
      </div>
    </header>
    <div class="edit-body">
      <label for="text" class="sr">Товары</label>
      ${editorHtml(d.text, '')}
      ${del}
    </div>
  </div>`;
}

function renderNew() {
  const d = ui.draft || { name: '', text: '' };
  return `<div class="screen">
    <header class="head">
      <button class="back" data-act="lists">${I.back()}Отмена</button>
      <div class="row">
        <label for="name" class="sr">Название списка</label>
        <input id="name" class="title-input" placeholder="Название" value="${esc(d.name)}" autocomplete="off" enterkeyhint="next">
        <button class="pill primary" data-act="create">${I.check(18, 2.6)}Создать</button>
      </div>
    </header>
    <div class="edit-body">
      <label for="text" class="sr">Товары</label>
      ${editorHtml(d.text, 'Например:&#10;Хлеб&#10;Молоко&#10;&#10;Губки для посуды')}
    </div>
  </div>`;
}

function renderSheet(list) {
  const r = list.remind;
  const chip = (active, act, val, label) =>
    `<button class="chip${active ? ' active' : ''}" data-act="${act}" data-v="${val}" aria-pressed="${active}">${label}</button>`;
  let inner = '';
  if (r.on) {
    const summary = reminderSummary(r);
    inner = `
      <div class="segment" role="group" aria-label="Как часто">
        <button class="${r.many ? '' : 'active'}" data-act="many" data-v="0" aria-pressed="${!r.many}">Раз в день</button>
        <button class="${r.many ? 'active' : ''}" data-act="many" data-v="1" aria-pressed="${r.many}">Несколько раз</button>
      </div>
      ${r.many ? `
        <div style="display:flex;flex-direction:column;gap:8px">
          <span class="field-label">Каждые</span>
          <div class="chips c4">${[1, 2, 3, 4].map((h) => chip(r.every === h, 'every', h, h + ' ч')).join('')}</div>
        </div>
        <div class="time-row">
          <label for="from" class="field-label">С</label>
          <input id="from" class="time" type="time" value="${r.from}" data-field="from">
          <label for="to" class="field-label">до</label>
          <input id="to" class="time" type="time" value="${r.to}" data-field="to">
        </div>` : `
        <div class="row">
          <label for="at" class="field-label">Во сколько</label>
          <input id="at" class="time" type="time" value="${r.at}" data-field="at">
        </div>`}
      <div class="chips c3" role="group" aria-label="Дни">
        ${chip(r.days === 'all', 'days', 'all', 'Каждый день')}
        ${chip(r.days === 'weekdays', 'days', 'weekdays', 'Будни')}
        ${chip(r.days === 'weekends', 'days', 'weekends', 'Выходные')}
      </div>
      ${summary
        ? `<div class="note">${I.bell(20)}<span>${summary} Когда всё отмечено, напоминания не приходят.</span></div>`
        : `<div class="note warn"><span>Время «до» должно быть позже, чем «с».</span></div>`}`;
  }
  const perm = ui.permError
    ? `<div class="note warn"><span>Уведомления запрещены. Разрешите их для приложения «Списки» в настройках телефона.</span></div>`
    : '';
  const browser = !LN && r.on
    ? `<div class="note warn"><span>В браузере уведомления не приходят. Установите приложение на телефон.</span></div>`
    : '';
  return `<div class="overlay" data-act="close-sheet"></div>
    <section class="sheet" role="dialog" aria-modal="true" aria-label="Уведомления для списка ${esc(list.name)}">
      <div class="grip"></div>
      <div><h2>Уведомления</h2><p class="sub">для списка «${esc(list.name)}»</p></div>
      <button class="switch-row" data-act="remind-on" aria-pressed="${r.on}">
        <span class="txt"><b>Напоминать</b><small>Только если есть невыполненные пункты</small></span>
        <span class="switch${r.on ? ' on' : ''}"></span>
      </button>
      ${perm}${browser}${inner}
      <button class="wide" data-act="close-sheet">Готово</button>
    </section>`;
}

/* ---------- Actions ---------- */
function readEditor() {
  const name = (document.getElementById('name')?.value || '').trim();
  const text = (document.getElementById('text')?.value || '').replace(/\s+$/, '');
  return { name, text };
}

function saveEdit() {
  const list = byId(ui.listId);
  if (!list) return go('lists');
  const { name, text } = readEditor();
  list.name = name || list.name || 'Без названия';
  list.text = text;
  const names = new Set(parse(text).filter((r) => !r.gap).map((r) => r.name));
  for (const k of Object.keys(list.done)) if (!names.has(k)) delete list.done[k];
  save();
  go('list');
}

function createList() {
  const { name, text } = readEditor();
  if (!name && !text) return go('lists');
  const list = newList(name || 'Новый список', text);
  data.lists.push(list);
  save();
  go(text ? 'list' : 'edit', list.id);
}

function back() {
  if (ui.sheet) { ui.sheet = false; render(); return true; }
  if (ui.screen === 'edit') { saveEdit(); return true; }
  if (ui.screen === 'new') { createList(); return true; }
  if (ui.screen === 'list') { go('lists'); return true; }
  return false;
}

app.addEventListener('click', async (e) => {
  if (suppressClick) { e.preventDefault(); e.stopPropagation(); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  const list = byId(ui.listId);

  switch (act) {
    case 'theme': setTheme(theme === 'dark' ? 'light' : 'dark'); return render();
    case 'open': return go('list', el.dataset.id);
    case 'lists': return go('lists');
    case 'new': return go('new');
    case 'edit': return go('edit');
    case 'save': return saveEdit();
    case 'create': return createList();
    case 'etoggle': {
      if (!list) return;
      const name = el.dataset.name;
      if (list.done[name]) delete list.done[name]; else list.done[name] = true;
      save();
      syncEditor();
      return;
    }
    case 'toggle': {
      const name = el.dataset.name;
      if (list.done[name]) delete list.done[name]; else list.done[name] = true;
      ui.confirmClear = false;
      save();
      const body = app.querySelector('.body');
      const top = body ? body.scrollTop : 0;
      render();
      const nb = app.querySelector('.body');
      if (nb) nb.scrollTop = top;
      return;
    }
    case 'reset': list.done = {}; ui.confirmClear = false; save(); return renderKeep();
    case 'clear-done': ui.confirmClear = true; return renderKeep();
    case 'clear-no': ui.confirmClear = false; return renderKeep();
    case 'clear-yes': {
      const id = list.id;
      const before = { text: list.text, done: { ...list.done } };
      removeDone(list);
      ui.confirmClear = false;
      save();
      renderKeep();
      showUndo('Отмеченные пункты удалены', () => {
        const l = byId(id);
        if (!l) return;
        l.text = before.text;
        l.done = before.done;
        save();
        if (ui.screen === 'list' && ui.listId === l.id) renderKeep();
      });
      return;
    }
    case 'delete': ui.draft = readEditor(); ui.confirmDelete = true; return render();
    case 'delete-no': ui.draft = readEditor(); ui.confirmDelete = false; return render();
    case 'delete-yes':
      data.lists = data.lists.filter((l) => l.id !== list.id);
      save();
      return go('lists', null);
    case 'sheet': ui.sheet = true; ui.permError = false; return render();
    case 'close-sheet': ui.sheet = false; return render();
    case 'remind-on': {
      if (!list.remind.on && LN) {
        const p = await ensurePermission();
        if (p !== 'granted') { ui.permError = true; return render(); }
      }
      ui.permError = false;
      list.remind.on = !list.remind.on;
      save(); return render();
    }
    case 'many': list.remind.many = el.dataset.v === '1'; save(); return render();
    case 'every': list.remind.every = +el.dataset.v; save(); return render();
    case 'days': list.remind.days = el.dataset.v; save(); return render();
  }
});

app.addEventListener('change', (e) => {
  const f = e.target.dataset && e.target.dataset.field;
  const list = byId(ui.listId);
  if (!f || !list || !e.target.value) return;
  list.remind[f] = e.target.value;
  save(); render();
});

app.addEventListener('input', (e) => {
  if (e.target.id === 'text') syncEditor();
  if (e.target.id === 'name' || e.target.id === 'text') saveUiSoon();
});
app.addEventListener('scroll', (e) => { if (e.target.id === 'text') scrollEditor(); }, true);
window.addEventListener('resize', () => syncEditor());
// Tapping a checkbox in the editor must not close the keyboard.
app.addEventListener('mousedown', (e) => { if (e.target.closest('.ed-box')) e.preventDefault(); });

app.addEventListener('scroll', (e) => {
  if (e.target.classList && e.target.classList.contains('body') && ui.screen === 'list') {
    uiScroll = e.target.scrollTop;
    saveUiSoon();
  }
}, true);

window.addEventListener('pagehide', saveUi);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveUi(); });

app.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'name') {
    e.preventDefault();
    document.getElementById('text')?.focus();
  }
});

/* ---------- Reorder lists: hold a card, then drag ---------- */
const HOLD_MS = 350;     // how long to hold before the card lifts
const MOVE_TOL = 8;      // finger movement that means "scrolling", not holding
const EDGE = 80;         // distance from the top/bottom edge where auto-scroll starts
const MAX_SPEED = 16;    // auto-scroll speed, px per frame
let press = null;
let drag = null;
let suppressClick = false;
let lastTouch = 0;

const pointOf = (e) => {
  const t = e.touches ? (e.touches[0] || e.changedTouches[0]) : e;
  return { x: t.clientX, y: t.clientY };
};

function pressStart(e) {
  if (ui.screen !== 'lists' || drag) return;
  if (e.type === 'mousedown' && (e.button !== 0 || Date.now() - lastTouch < 800)) return;
  if (e.type === 'touchstart') lastTouch = Date.now();
  const card = e.target.closest('.list-card[data-id]');
  if (!card) return;
  const p = pointOf(e);
  press = { card, x: p.x, y: p.y };
  press.timer = setTimeout(() => { if (press) startDrag(press.card, press.y); }, HOLD_MS);
}

function startDrag(card, y) {
  const body = app.querySelector('.body');
  const list = app.querySelector('.lists');
  const cards = [...list.querySelectorAll('.list-card[data-id]')];
  const from = cards.indexOf(card);
  press = null;
  if (from < 0 || cards.length < 2) return;
  const gap = parseFloat(getComputedStyle(list).rowGap) || 14;
  const slots = cards.map((c) => ({ top: c.offsetTop, h: c.offsetHeight }));
  drag = { card, cards, from, to: from, slots, step: slots[from].h + gap, startY: y, y, body, startScroll: body.scrollTop };
  list.classList.add('reordering');
  card.classList.add('dragging');
  try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) { /* ignore */ }
  drag.raf = requestAnimationFrame(autoScroll);
}

function layoutDrag() {
  const d = drag;
  const dy = d.y - d.startY + (d.body.scrollTop - d.startScroll);
  d.card.style.transform = `translateY(${dy}px) scale(1.02)`;
  const center = d.slots[d.from].top + d.slots[d.from].h / 2 + dy;
  let to = d.from;
  for (let i = d.from + 1; i < d.slots.length; i++) if (center > d.slots[i].top + d.slots[i].h / 2) to = i;
  for (let i = d.from - 1; i >= 0; i--) if (center < d.slots[i].top + d.slots[i].h / 2) to = i;
  d.to = to;
  d.cards.forEach((c, i) => {
    if (i === d.from) return;
    let shift = 0;
    if (d.from < to && i > d.from && i <= to) shift = -d.step;
    if (d.from > to && i < d.from && i >= to) shift = d.step;
    c.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}

function autoScroll() {
  if (!drag) return;
  const r = drag.body.getBoundingClientRect();
  let v = 0;
  if (drag.y < r.top + EDGE) v = -MAX_SPEED * Math.min(1, (r.top + EDGE - drag.y) / EDGE);
  else if (drag.y > r.bottom - EDGE) v = MAX_SPEED * Math.min(1, (drag.y - (r.bottom - EDGE)) / EDGE);
  if (v) {
    const before = drag.body.scrollTop;
    drag.body.scrollTop = before + v;
    if (drag.body.scrollTop !== before) layoutDrag();
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

function pressMove(e) {
  if (drag) {
    if (e.cancelable) e.preventDefault(); // the page must not scroll under the finger
    drag.y = pointOf(e).y;
    layoutDrag();
    return;
  }
  if (!press) return;
  const p = pointOf(e);
  if (Math.abs(p.x - press.x) > MOVE_TOL || Math.abs(p.y - press.y) > MOVE_TOL) {
    clearTimeout(press.timer);
    press = null;
  } else {
    press.y = p.y;
  }
}

function pressEnd() {
  if (press) { clearTimeout(press.timer); press = null; }
  if (!drag) return;
  const { from, to, body } = drag;
  cancelAnimationFrame(drag.raf);
  drag = null;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 350);
  const scroll = body.scrollTop;
  if (from !== to) {
    const [moved] = data.lists.splice(from, 1);
    data.lists.splice(to, 0, moved);
    save();
  }
  render();
  const nb = app.querySelector('.body');
  if (nb) nb.scrollTop = scroll;
}

app.addEventListener('touchstart', pressStart, { passive: true });
document.addEventListener('touchmove', pressMove, { passive: false });
document.addEventListener('touchend', pressEnd);
document.addEventListener('touchcancel', pressEnd);
app.addEventListener('mousedown', pressStart);
document.addEventListener('mousemove', pressMove);
document.addEventListener('mouseup', pressEnd);
app.addEventListener('contextmenu', (e) => { if (e.target.closest('.list-card')) e.preventDefault(); });

/* ---------- Move items in the editor: hold a checkbox, then drag ---------- */
let edPress = null;
let edDrag = null;

function edLineRows() {
  const linesEl = app.querySelector('.ed-lines');
  return linesEl ? [...linesEl.children].map((r) => ({ top: ED_PAD_TOP + r.offsetTop, h: r.offsetHeight })) : [];
}

function edPressStart(e) {
  if (edDrag || !(ui.screen === 'edit' || ui.screen === 'new')) return;
  if (e.type === 'mousedown' && (e.button !== 0 || Date.now() - lastTouch < 800)) return;
  const box = e.target.closest('.ed-box');
  if (!box) return;
  if (e.type === 'touchstart') lastTouch = Date.now();
  const p = pointOf(e);
  edPress = { box, x: p.x, y: p.y };
  edPress.timer = setTimeout(() => { if (edPress) edStartDrag(edPress.box, edPress.y); }, HOLD_MS);
}

function edStartDrag(box, y) {
  edPress = null;
  const ta = document.getElementById('text');
  const editor = app.querySelector('.editor');
  if (!ta || !editor) return;
  const lines = ta.value.split('\n');
  const boxes = [...app.querySelectorAll('.ed-box')];
  // the n-th checkbox belongs to the n-th non-empty line
  const nonEmpty = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  const from = nonEmpty[boxes.indexOf(box)];
  if (from === undefined) return;
  const rows = edLineRows();
  const er = editor.getBoundingClientRect();
  const grab = (y - er.top + ta.scrollTop) - rows[from].top;
  const ghost = document.createElement('div');
  ghost.className = 'ed-ghost' + (box.classList.contains('on') ? ' on' : '');
  ghost.innerHTML = `<span class="ed-box${box.classList.contains('on') ? ' on' : ''}">${I.check(11, 3.4)}</span><span class="ed-ghost-text"></span>`;
  ghost.querySelector('.ed-ghost-text').textContent = lines[from].trim();
  const drop = document.createElement('div');
  drop.className = 'ed-drop';
  editor.append(ghost, drop);
  const lineEl = app.querySelector('.ed-lines').children[from];
  if (lineEl) lineEl.classList.add('moving');
  box.classList.add('moving');
  ta.blur();
  edDrag = { ta, editor, lines, from, to: from, rows, grab, ghost, drop, y };
  try { if (navigator.vibrate) navigator.vibrate(15); } catch (err) { /* ignore */ }
  edLayout();
  edDrag.raf = requestAnimationFrame(edAutoScroll);
}

function edLayout() {
  const d = edDrag;
  const er = d.editor.getBoundingClientRect();
  const st = d.ta.scrollTop;
  const contentY = d.y - er.top + st;
  d.ghost.style.top = `${Math.max(0, Math.min(er.height - ED_LINE, contentY - d.grab - st))}px`;
  // insertion point: before the first line whose middle is below the finger
  let to = d.lines.length;
  for (let k = 0; k < d.rows.length; k++) {
    if (contentY < d.rows[k].top + d.rows[k].h / 2) { to = k; break; }
  }
  d.to = to;
  const last = d.rows[d.rows.length - 1];
  const lineTop = to < d.rows.length ? d.rows[to].top : last.top + last.h;
  d.drop.style.top = `${lineTop - st - 1}px`;
  d.drop.hidden = (to === d.from || to === d.from + 1);
}

function edAutoScroll() {
  if (!edDrag) return;
  const r = edDrag.editor.getBoundingClientRect();
  let v = 0;
  if (edDrag.y < r.top + EDGE * 0.6) v = -MAX_SPEED * Math.min(1, (r.top + EDGE * 0.6 - edDrag.y) / (EDGE * 0.6));
  else if (edDrag.y > r.bottom - EDGE * 0.6) v = MAX_SPEED * Math.min(1, (edDrag.y - (r.bottom - EDGE * 0.6)) / (EDGE * 0.6));
  if (v) {
    const before = edDrag.ta.scrollTop;
    edDrag.ta.scrollTop = before + v;
    if (edDrag.ta.scrollTop !== before) { scrollEditor(); edLayout(); }
  }
  edDrag.raf = requestAnimationFrame(edAutoScroll);
}

function edPressMove(e) {
  if (edDrag) {
    if (e.cancelable) e.preventDefault();
    edDrag.y = pointOf(e).y;
    edLayout();
    return;
  }
  if (!edPress) return;
  const p = pointOf(e);
  if (Math.abs(p.x - edPress.x) > MOVE_TOL || Math.abs(p.y - edPress.y) > MOVE_TOL) {
    clearTimeout(edPress.timer);
    edPress = null;
  }
}

function edPressEnd() {
  if (edPress) { clearTimeout(edPress.timer); edPress = null; }
  if (!edDrag) return;
  const { ta, lines, from, to, ghost, drop } = edDrag;
  cancelAnimationFrame(edDrag.raf);
  edDrag = null;
  ghost.remove();
  drop.remove();
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 350);
  if (to !== from && to !== from + 1) {
    const out = lines.slice();
    const [moved] = out.splice(from, 1);
    out.splice(to > from ? to - 1 : to, 0, moved);
    const st = ta.scrollTop;
    ta.value = out.join('\n');
    ta.scrollTop = st;
    saveUiSoon();
  }
  syncEditor();
}

app.addEventListener('touchstart', edPressStart, { passive: true });
document.addEventListener('touchmove', edPressMove, { passive: false });
document.addEventListener('touchend', edPressEnd);
document.addEventListener('touchcancel', edPressEnd);
app.addEventListener('mousedown', edPressStart);
document.addEventListener('mousemove', edPressMove);
document.addEventListener('mouseup', edPressEnd);
app.addEventListener('contextmenu', (e) => { if (e.target.closest('.ed-box')) e.preventDefault(); });

/* ---------- Move items in a list: hold an item, then drag ---------- */
let liPress = null;
let liDrag = null;

function liPressStart(e) {
  if (liDrag || ui.screen !== 'list' || ui.sheet) return;
  if (e.type === 'mousedown' && (e.button !== 0 || Date.now() - lastTouch < 800)) return;
  const item = e.target.closest('.card .item');
  if (!item) return;
  if (e.type === 'touchstart') lastTouch = Date.now();
  const p = pointOf(e);
  liPress = { item, x: p.x, y: p.y };
  liPress.timer = setTimeout(() => { if (liPress) liStartDrag(liPress.item, liPress.y); }, HOLD_MS);
}

function liStartDrag(item, y) {
  liPress = null;
  const card = item.closest('.card');
  const body = app.querySelector('.body');
  const children = [...card.children];
  const from = children.indexOf(item);
  if (from < 0) return;
  const rows = children.map((c) => ({ top: c.offsetTop, h: c.offsetHeight }));
  const cr = card.getBoundingClientRect();
  const grab = (y - cr.top) - rows[from].top;
  const ghost = document.createElement('div');
  ghost.className = 'li-ghost' + (item.classList.contains('done') ? ' done' : '');
  ghost.innerHTML = `<span class="box">${I.check(11, 3.4)}</span><span class="name"></span>`;
  ghost.querySelector('.name').textContent = item.querySelector('.name').textContent;
  ghost.style.height = rows[from].h + 'px';
  const drop = document.createElement('div');
  drop.className = 'li-drop';
  card.append(ghost, drop);
  item.classList.add('moving');
  liDrag = { card, body, from, to: from, rows, grab, ghost, drop, y };
  try { if (navigator.vibrate) navigator.vibrate(15); } catch (err) { /* ignore */ }
  liLayout();
  liDrag.raf = requestAnimationFrame(liAutoScroll);
}

function liLayout() {
  const d = liDrag;
  const cr = d.card.getBoundingClientRect();
  const yIn = d.y - cr.top;
  const maxTop = d.card.clientHeight - d.rows[d.from].h;
  d.ghost.style.top = `${Math.max(0, Math.min(maxTop, yIn - d.grab))}px`;
  let to = d.rows.length;
  for (let k = 0; k < d.rows.length; k++) {
    if (yIn < d.rows[k].top + d.rows[k].h / 2) { to = k; break; }
  }
  d.to = to;
  const last = d.rows[d.rows.length - 1];
  const lineTop = to < d.rows.length ? d.rows[to].top : last.top + last.h;
  d.drop.style.top = `${lineTop - 1}px`;
  d.drop.hidden = (to === d.from || to === d.from + 1);
}

function liAutoScroll() {
  if (!liDrag) return;
  const r = liDrag.body.getBoundingClientRect();
  let v = 0;
  if (liDrag.y < r.top + EDGE) v = -MAX_SPEED * Math.min(1, (r.top + EDGE - liDrag.y) / EDGE);
  else if (liDrag.y > r.bottom - EDGE) v = MAX_SPEED * Math.min(1, (liDrag.y - (r.bottom - EDGE)) / EDGE);
  if (v) {
    const before = liDrag.body.scrollTop;
    liDrag.body.scrollTop = before + v;
    if (liDrag.body.scrollTop !== before) liLayout();
  }
  liDrag.raf = requestAnimationFrame(liAutoScroll);
}

function liPressMove(e) {
  if (liDrag) {
    if (e.cancelable) e.preventDefault();
    liDrag.y = pointOf(e).y;
    liLayout();
    return;
  }
  if (!liPress) return;
  const p = pointOf(e);
  if (Math.abs(p.x - liPress.x) > MOVE_TOL || Math.abs(p.y - liPress.y) > MOVE_TOL) {
    clearTimeout(liPress.timer);
    liPress = null;
  }
}

function liPressEnd() {
  if (liPress) { clearTimeout(liPress.timer); liPress = null; }
  if (!liDrag) return;
  const { from, to, body } = liDrag;
  cancelAnimationFrame(liDrag.raf);
  liDrag = null;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 350);
  const list = byId(ui.listId);
  const scroll = body.scrollTop;
  if (list && to !== from && to !== from + 1) {
    const lines = list.text.split('\n');
    let lead = 0;
    while (lead < lines.length && !lines[lead].trim()) lead++;
    const [moved] = lines.splice(from + lead, 1);
    lines.splice((to > from ? to - 1 : to) + lead, 0, moved);
    list.text = lines.join('\n');
    save();
  }
  render();
  const nb = app.querySelector('.body');
  if (nb) nb.scrollTop = scroll;
}

app.addEventListener('touchstart', liPressStart, { passive: true });
document.addEventListener('touchmove', liPressMove, { passive: false });
document.addEventListener('touchend', liPressEnd);
document.addEventListener('touchcancel', liPressEnd);
app.addEventListener('mousedown', liPressStart);
document.addEventListener('mousemove', liPressMove);
document.addEventListener('mouseup', liPressEnd);
app.addEventListener('contextmenu', (e) => { if (e.target.closest('.card .item')) e.preventDefault(); });

/* ---------- Start ---------- */
(async function start() {
  await load();
  await loadUi();
  render();
  if (ui.screen === 'list' && uiScroll) {
    const body = app.querySelector('.body');
    if (body) body.scrollTop = uiScroll;
  }

  if (StatusBar) {
    try {
      const v = Prefs ? (await Prefs.get({ key: THEME_KEY })).value : null;
      if (v === 'dark' || v === 'light') { theme = v; render(); }
    } catch (e) { /* keep the local choice */ }
    applyTheme();
  }

  if (AppPlugin) {
    AppPlugin.addListener('backButton', () => {
      if (!back()) AppPlugin.minimizeApp ? AppPlugin.minimizeApp() : AppPlugin.exitApp();
    });
    AppPlugin.addListener('pause', saveUi);
  }

  if (LN) {
    try {
      await LN.createChannel({ id: CHANNEL_ID, name: 'Напоминания о списках', description: 'Напоминания о невыполненных пунктах', importance: 4, visibility: 1 });
    } catch (e) { /* older Android: no channels */ }
    LN.addListener('localNotificationActionPerformed', (ev) => {
      const id = ev && ev.notification && ev.notification.extra && ev.notification.extra.listId;
      if (id && byId(id)) go('list', id);
    });
    reschedule();
  }
})();
