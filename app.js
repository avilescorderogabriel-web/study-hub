/* Study Hub
 * A small web app whose data lives in a private GitHub repo.
 * This page is only the shell: nothing personal is stored in this public repo.
 * Every save is a commit in the data repo, so its history doubles as an undo log.
 */
'use strict';

const APP_VERSION = '1.3.0';
const DEFAULTS = { owner: 'avilescorderogabriel-web', repo: 'study-hub-data', branch: 'main' };
const FILES = ['lists', 'tasks', 'weeks', 'library', 'equipment', 'regwatch', 'college', 'profdev'];
const REQUIRED = ['lists', 'tasks', 'weeks'];
const COLLECTIONS = { tasks: { arr: 'tasks', id: 'id' }, equipment: { arr: 'equipment', id: 'id' }, library: { arr: 'docs', id: 'id' } };
const SYSTEM_ORDER = ['Pretreatment', 'Water / WFI', 'Pure steam', 'Plant steam', 'Clean compressed air',
  'Facility water', 'Heating hot water (HVAC)', 'Chilled water (HVAC)', 'Domestic hot water (plumbing)'];
const LS_CFG = 'studyhub.cfg.v1';
const LS_CACHE = 'studyhub.cache.v1.';
const LS_PENDING = 'studyhub.pending.v1';
const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

const S = {
  cfg: null,
  files: {},
  pending: {},
  timers: {},
  saving: false,
  status: 'idle',
  statusMsg: '',
  view: 'dashboard',
  taskFilter: 'open',
  taskArea: 'all',
  taskQuery: '',
  editing: null,
  eqQuery: '',
  eqSystem: 'all',
  eqLearning: 'all',
  viewingEq: null,
  libQuery: '',
  libWeek: 'all',
  libStatus: 'all',
  libAccess: 'all',
  viewingDoc: null,
  banner: '',
  setupMsg: '',
  loadedAt: null,
};

/* ---------------------------------------------------------------- utilities */
const $ = (sel, root = document) => root.querySelector(sel);
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => isoDate(new Date());

function parseDate(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function addDays(s, n) {
  const d = parseDate(s);
  if (!d) return s;
  d.setDate(d.getDate() + n);
  return isoDate(d);
}
function fmtDate(s, withYear = false) {
  const d = parseDate(s);
  if (!d) return '';
  const opts = { weekday: 'short', month: 'numeric', day: 'numeric' };
  if (withYear) opts.year = '2-digit';
  return d.toLocaleDateString(undefined, opts);
}
function comingFriday() {
  const d = new Date();
  d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7));
  return isoDate(d);
}
function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);

function lsGet(k) {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
function lsSet(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ }
}
function lsDel(k) {
  try { localStorage.removeItem(k); } catch (e) { /* ignore */ }
}

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function deviceLabel() {
  const ua = navigator.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Android/.test(ua)) return 'Android';
  return 'browser';
}

/* ---------------------------------------------------------------- GitHub API */
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function api(path, opts = {}) {
  const { owner, repo, token } = S.cfg;
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}`;
  return fetch(url, {
    cache: 'no-store',
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
  });
}

async function apiErr(res, what) {
  let msg = '';
  try { msg = (await res.json()).message || ''; } catch (e) { /* no body */ }
  return new ApiError(res.status, `${what}: ${res.status} ${msg}`.trim());
}

async function loadFile(name) {
  const res = await api(`data/${name}.json?ref=${encodeURIComponent(S.cfg.branch)}`);
  if (!res.ok) throw await apiErr(res, `Loading ${name}`);
  const j = await res.json();
  return { data: JSON.parse(b64decode(j.content)), sha: j.sha };
}

/* ---------------------------------------------------------------- cache and pending changes */
function cacheFile(name) {
  if (S.files[name]) lsSet(LS_CACHE + name, S.files[name]);
}
function persistPending() {
  const out = {};
  for (const [name, p] of Object.entries(S.pending)) {
    out[name] = { changed: [...p.changed], deleted: [...p.deleted], rev: p.rev };
  }
  lsSet(LS_PENDING, out);
}
function restorePending() {
  const raw = lsGet(LS_PENDING) || {};
  for (const [name, p] of Object.entries(raw)) {
    S.pending[name] = { changed: new Set(p.changed || []), deleted: new Set(p.deleted || []), rev: p.rev || 0 };
  }
}
function pendingFor(name) {
  if (!S.pending[name]) S.pending[name] = { changed: new Set(), deleted: new Set(), rev: 0 };
  return S.pending[name];
}
const hasPending = (p) => !!p && (p.changed.size > 0 || p.deleted.size > 0);
const anyPending = () => Object.values(S.pending).some(hasPending);

function markChanged(name, id, deleted = false) {
  const p = pendingFor(name);
  if (deleted) { p.deleted.add(id); p.changed.delete(id); } else { p.changed.add(id); }
  p.rev += 1;
  persistPending();
  cacheFile(name);
  scheduleSave(name);
}

/* Merge local edits (by record id) into the latest remote copy. Remote wins for untouched records. */
function mergeInto(name, remoteData, localData, p) {
  const c = COLLECTIONS[name];
  if (!c || !localData) return localData || remoteData;
  const remote = remoteData[c.arr] || [];
  const local = localData[c.arr] || [];
  const byId = new Map(remote.map((x) => [x[c.id], x]));
  for (const id of p.changed) {
    const rec = local.find((x) => x[c.id] === id);
    if (rec) byId.set(id, rec);
  }
  for (const id of p.deleted) byId.delete(id);
  const remoteIds = new Set(remote.map((x) => x[c.id]));
  const out = remote.filter((x) => byId.has(x[c.id])).map((x) => byId.get(x[c.id]));
  for (const [id, rec] of byId) if (!remoteIds.has(id)) out.push(rec);
  return { ...remoteData, [c.arr]: out };
}

function scheduleSave(name, delay = 1200) {
  clearTimeout(S.timers[name]);
  S.timers[name] = setTimeout(() => saveFile(name), delay);
  setStatus('pending', 'Unsaved changes');
}

async function saveFile(name, attempt = 0) {
  const f = S.files[name];
  const p = S.pending[name];
  if (!f || !hasPending(p)) return;
  if (S.saving) { scheduleSave(name, 800); return; }
  S.saving = true;
  setStatus('saving', 'Saving…');
  const snapRev = p.rev;
  try {
    f.data.updated = new Date().toISOString();
    const body = {
      message: `Update ${name} from Study Hub (${deviceLabel()})`,
      content: b64encode(JSON.stringify(f.data, null, 1) + '\n'),
      sha: f.sha,
      branch: S.cfg.branch,
    };
    const res = await api(`data/${name}.json`, { method: 'PUT', body: JSON.stringify(body) });
    if (res.status === 409 || res.status === 422) {
      if (attempt >= 2) throw await apiErr(res, `Saving ${name}`);
      const remote = await loadFile(name);
      f.data = mergeInto(name, remote.data, f.data, p);
      f.sha = remote.sha;
      S.banner = 'Another device changed your data. I merged both sets of changes.';
      S.saving = false;
      render();
      return await saveFile(name, attempt + 1);
    }
    if (!res.ok) throw await apiErr(res, `Saving ${name}`);
    const j = await res.json();
    f.sha = j.content.sha;
    if (p.rev === snapRev) { p.changed.clear(); p.deleted.clear(); }
    persistPending();
    cacheFile(name);
    setStatus(anyPending() ? 'pending' : 'saved', anyPending() ? 'Unsaved changes' : 'Saved');
  } catch (e) {
    if (e instanceof ApiError) {
      handleError(e);
    } else {
      setStatus('offline', 'Offline: changes kept on this device, will retry');
      clearTimeout(S.timers[name]);
      S.timers[name] = setTimeout(() => saveFile(name), 30000);
    }
  } finally {
    S.saving = false;
  }
}

async function refreshAll() {
  setStatus('loading', 'Loading…');
  try {
    const results = await Promise.all(FILES.map((f) =>
      loadFile(f).then((r) => [f, r]).catch((e) => {
        if (e instanceof ApiError && e.status === 404 && !REQUIRED.includes(f)) return [f, null];
        throw e;
      })));
    for (const [f, r] of results) {
      if (!r) continue;
      const p = S.pending[f];
      if (hasPending(p)) {
        S.files[f] = { data: mergeInto(f, r.data, S.files[f] && S.files[f].data, p), sha: r.sha };
        scheduleSave(f, 50);
      } else {
        S.files[f] = r;
      }
      cacheFile(f);
    }
    S.loadedAt = new Date();
    if (!anyPending()) setStatus('saved', 'Up to date');
    if (S.view === 'setup') S.view = 'dashboard';
    render();
  } catch (e) {
    if (e instanceof ApiError) handleError(e);
    else { setStatus('offline', 'Offline: showing the copy saved on this device'); render(); }
  }
}

function handleError(e) {
  if (e.status === 401) {
    S.setupMsg = 'GitHub rejected the token (expired, revoked or mistyped). Paste a new one.';
    S.view = 'setup';
    setStatus('error', 'Not connected');
  } else if (e.status === 404 || e.status === 403) {
    S.setupMsg = `GitHub said ${e.status} for the data repo. Check the owner and repo names, and that the token has Contents: Read and write on that repo. (${e.message})`;
    S.view = 'setup';
    setStatus('error', 'Not connected');
  } else {
    S.banner = `Something went wrong: ${e.message}`;
    setStatus('error', 'Error');
  }
  render();
}

function setStatus(status, msg) {
  S.status = status;
  S.statusMsg = msg;
  const el = $('#status');
  if (el) { el.className = `status ${status}`; el.textContent = msg; }
}

/* ---------------------------------------------------------------- data helpers */
const lists = () => (S.files.lists && S.files.lists.data.lists) || {};
const tasks = () => (S.files.tasks && S.files.tasks.data.tasks) || [];
const weeks = () => ((S.files.weeks && S.files.weeks.data.weeks) || []).slice().sort((a, b) => (a.weekOf < b.weekOf ? -1 : 1));
const isOpen = (t) => t.status !== 'Done' && t.status !== 'Deferred';
const equipment = () => (S.files.equipment && S.files.equipment.data.equipment) || [];
const libraryDocs = () => (S.files.library && S.files.library.data.docs) || [];
const short = (v) => String(v || '').split(' (')[0].trim();
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
const liveTasks = () => tasks().filter((t) => t.task && String(t.task).trim());

function nextTaskId() {
  let max = 0;
  for (const t of tasks()) {
    const m = /^T-(\d+)$/.exec(t.id || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `T-${String(max + 1).padStart(3, '0')}`;
}

function dueClass(t) {
  if (!t.due || !isOpen(t)) return '';
  const today = todayStr();
  if (t.due < today) return 'overdue';
  if (t.due <= addDays(today, 7)) return 'soon';
  return '';
}

function currentWeek() {
  const ws = weeks();
  if (!ws.length) return null;
  const today = todayStr();
  const started = ws.filter((w) => w.weekOf <= today).length;
  const w = ws[Math.max(0, started - 1)];
  return { w, started: started > 0 && today < addDays(w.weekOf, 7), total: ws.length };
}

/* ---------------------------------------------------------------- rendering */
function render() {
  const app = $('#app');
  if (S.view === 'setup') { app.innerHTML = viewSetup(); return; }
  app.innerHTML = header() + `<main class="main">${S.banner ? bannerHtml() : ''}${viewBody()}</main>` + modalHtml();
  if (S.view === 'tasks') renderTaskList();
  if (S.view === 'equipment') renderEqList();
  if (S.view === 'library') renderDocList();
}

function header() {
  const tabs = [['dashboard', 'Dashboard'], ['tasks', 'Tasks'], ['library', 'Library'], ['equipment', 'Equipment'], ['settings', 'Settings']];
  return `<header class="top">
    <div class="top-row">
      <div class="brand"><span class="logo">SH</span><span>Study Hub</span></div>
      <div id="status" class="status ${S.status}">${esc(S.statusMsg)}</div>
    </div>
    <nav class="tabs">${tabs.map(([v, l]) =>
      `<button class="tab ${S.view === v ? 'active' : ''}" data-action="nav" data-view="${v}">${l}</button>`).join('')}
      <span class="tab soon" title="Coming in the next versions">Primers · Reg Watch: next</span>
    </nav>
  </header>`;
}

function bannerHtml() {
  return `<div class="banner"><span>${esc(S.banner)}</span><button class="link" data-action="dismiss-banner">Dismiss</button></div>`;
}

function viewBody() {
  if (S.view === 'tasks') return viewTasks();
  if (S.view === 'equipment') return viewEquipment();
  if (S.view === 'library') return viewLibrary();
  if (S.view === 'settings') return viewSettings();
  return viewDashboard();
}

function kpi(label, value, sub = '', cls = '') {
  return `<div class="kpi ${cls}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div>${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ''}</div>`;
}

function viewDashboard() {
  const today = todayStr();
  const in7 = addDays(today, 7);
  const live = liveTasks();
  const open = live.filter(isOpen);
  const overdue = open.filter((t) => t.due && t.due < today);
  const soon = open.filter((t) => t.due && t.due >= today && t.due <= in7);
  const done = live.filter((t) => t.status === 'Done');

  const docs = (S.files.library && S.files.library.data.docs) || [];
  const docsRead = docs.filter((d) => d.status === 'Read' || d.status === 'Studied').length;
  const eq = (S.files.equipment && S.files.equipment.data.equipment) || [];
  const eqKnown = eq.filter((e) => e.learning === 'Can explain' || e.learning === 'Can troubleshoot').length;
  const reg = (S.files.regwatch && S.files.regwatch.data.items) || [];
  const regNew = reg.filter((r) => r.triage === 'New').length;
  const col = (S.files.college && S.files.college.data.items) || [];
  const colSoon = col.filter((c) => c.due && c.due >= today && c.due <= addDays(today, 14) && c.status !== 'Done').length;

  const cw = currentWeek();
  let weekHtml = '<p class="muted">No weekly plan yet.</p>';
  if (cw) {
    const w = cw.w;
    const end = addDays(w.weekOf, 7);
    const wt = live.filter((t) => t.due && t.due >= w.weekOf && t.due < end);
    const wd = wt.filter((t) => t.status === 'Done').length;
    weekHtml = `<div class="week-head"><strong>Week ${esc(w.wk)} of ${cw.total}</strong> <span class="muted">${cw.started ? 'this week' : 'starts'} ${esc(fmtDate(w.weekOf))}</span></div>
      <dl class="week">
        <dt>Work study</dt><dd>${esc(w.theme)}</dd>
        <dt>Equipment</dt><dd>${esc(w.equipment)}</dd>
        <dt>Readings</dt><dd>${esc(w.readings)}</dd>
        ${w.college ? `<dt>College</dt><dd>${esc(w.college)}</dd>` : ''}
        ${w.profdev ? `<dt>Prof dev</dt><dd>${esc(w.profdev)}</dd>` : ''}
        <dt>Progress</dt><dd>${wt.length ? `${wd} of ${wt.length} tasks done` : 'No tasks due this week'}${w.plannedHrs ? ` · ${esc(w.plannedHrs)} hrs planned` : ''}</dd>
      </dl>`;
  }

  const next = open.filter((t) => t.due).sort((a, b) => (a.due === b.due ? (a.id < b.id ? -1 : 1) : a.due < b.due ? -1 : 1)).slice(0, 8);
  const areas = lists().Area || [];
  const areaRows = areas.map((a) => {
    const at = live.filter((t) => t.area === a);
    if (!at.length) return '';
    const ad = at.filter((t) => t.status === 'Done').length;
    const hrs = at.filter((t) => t.status !== 'Done').reduce((s, t) => s + (Number(t.hrs) || 0), 0);
    return `<div class="area"><div class="area-top"><span>${esc(a)}</span><span class="muted">${ad}/${at.length} · ${hrs.toFixed(1)} h left</span></div>
      <div class="bar"><div class="bar-fill" style="width:${pct(ad, at.length)}%"></div></div></div>`;
  }).join('');

  return `<section class="hello"><h1>${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))}</h1></section>
    <section class="kpis">
      ${kpi('Open tasks', open.length)}
      ${kpi('Overdue', overdue.length, '', overdue.length ? 'bad' : '')}
      ${kpi('Due in 7 days', soon.length)}
      ${kpi('Tasks done', `${pct(done.length, live.length)}%`, `${done.length} of ${live.length}`)}
      ${kpi('Library read', `${pct(docsRead, docs.length)}%`, `${docsRead} of ${docs.length} docs`)}
      ${kpi('Equipment you can explain', `${pct(eqKnown, eq.length)}%`, `${eqKnown} of ${eq.length}`)}
      ${kpi('Reg Watch to triage', regNew, '', regNew ? 'warn' : '')}
      ${kpi('College due in 14 days', colSoon)}
    </section>
    <div class="cols">
      <section class="card"><h2>This week</h2>${weekHtml}</section>
      <section class="card"><h2>Next up</h2>
        ${next.length ? `<ul class="tasklist compact">${next.map(taskRow).join('')}</ul>` : '<p class="muted">Nothing open with a due date.</p>'}
        <button class="link" data-action="nav" data-view="tasks">All tasks</button>
      </section>
    </div>
    <section class="card"><h2>Progress by area</h2>${areaRows || '<p class="muted">No tasks yet.</p>'}</section>`;
}

function taskRow(t) {
  const dc = dueClass(t);
  const done = t.status === 'Done';
  const meta = [
    t.due ? `<span class="due ${dc}">${dc === 'overdue' ? 'Overdue · ' : ''}${esc(fmtDate(t.due))}</span>` : '',
    t.area ? `<span class="chip">${esc(t.area)}</span>` : '',
    t.status && t.status !== 'Not started' && !done ? `<span class="chip st">${esc(t.status)}</span>` : '',
    t.priority === 'High' && !done ? '<span class="chip hi">High</span>' : '',
  ].filter(Boolean).join('');
  return `<li class="task ${done ? 'done' : ''}" data-action="open-task" data-id="${esc(t.id)}">
    <input type="checkbox" class="check" data-action="done" data-id="${esc(t.id)}" ${done ? 'checked' : ''} aria-label="Mark done">
    <div class="task-body"><div class="task-title">${esc(t.task)}</div><div class="task-meta">${meta}</div></div>
  </li>`;
}

function viewTasks() {
  const areas = lists().Area || [];
  const filters = [['open', 'Open'], ['overdue', 'Overdue'], ['week', 'Due in 7 days'], ['done', 'Done'], ['all', 'All']];
  return `<section class="toolbar">
      <input id="task-search" class="search" type="search" placeholder="Search tasks" value="${esc(S.taskQuery)}">
      <select id="task-filter">${filters.map(([v, l]) => `<option value="${v}" ${S.taskFilter === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="task-area"><option value="all">All areas</option>${areas.map((a) => `<option ${S.taskArea === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
      <button class="btn primary" data-action="new-task">+ New task</button>
    </section>
    <section class="toolbar secondary">
      <button class="btn" data-action="roll-overdue">Move overdue to Friday</button>
      <button class="btn" data-action="export-csv">Export CSV</button>
      <span id="task-count" class="muted"></span>
    </section>
    <ul id="task-list" class="tasklist"></ul>`;
}

function filteredTasks() {
  const today = todayStr();
  const q = S.taskQuery.trim().toLowerCase();
  let out = liveTasks();
  if (S.taskFilter === 'open') out = out.filter(isOpen);
  else if (S.taskFilter === 'overdue') out = out.filter((t) => isOpen(t) && t.due && t.due < today);
  else if (S.taskFilter === 'week') out = out.filter((t) => isOpen(t) && t.due && t.due <= addDays(today, 7));
  else if (S.taskFilter === 'done') out = out.filter((t) => t.status === 'Done');
  if (S.taskArea !== 'all') out = out.filter((t) => t.area === S.taskArea);
  if (q) out = out.filter((t) => [t.task, t.topic, t.ref, t.notes, t.id].join(' ').toLowerCase().includes(q));
  const key = (t) => (S.taskFilter === 'done' ? (t.doneOn || '') : (t.due || '9999-99-99'));
  out.sort((a, b) => {
    const ka = key(a); const kb = key(b);
    if (ka !== kb) return S.taskFilter === 'done' ? (ka < kb ? 1 : -1) : (ka < kb ? -1 : 1);
    return a.id < b.id ? -1 : 1;
  });
  return out;
}

function renderTaskList() {
  const ul = $('#task-list');
  if (!ul) return;
  const items = filteredTasks();
  ul.innerHTML = items.length ? items.map(taskRow).join('') : '<li class="empty muted">No tasks match.</li>';
  const c = $('#task-count');
  if (c) c.textContent = `${items.length} shown`;
}

function viewEquipment() {
  const L = lists();
  const systems = groupSystems(equipment()).map(([sys]) => sys);
  const learn = L['Learning status'] || [];
  return `<section class="toolbar">
      <input id="eq-search" class="search" type="search" placeholder="Search equipment" value="${esc(S.eqQuery)}">
      <select id="eq-system"><option value="all">All systems</option>${systems.map((x) => `<option ${S.eqSystem === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <select id="eq-learning"><option value="all">Any status</option>${learn.map((x) => `<option ${S.eqLearning === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
    </section>
    <p id="eq-count" class="muted small"></p>
    <div id="eq-list"></div>`;
}

function groupSystems(items) {
  const groups = new Map();
  for (const e of items) {
    const k = e.system || 'Other';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const rank = (k) => { const i = SYSTEM_ORDER.indexOf(k); return i < 0 ? 99 : i; };
  return [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || (a[0] < b[0] ? -1 : 1));
}

function filteredEquipment() {
  const q = S.eqQuery.trim().toLowerCase();
  return equipment().filter((e) => {
    if (S.eqSystem !== 'all' && e.system !== S.eqSystem) return false;
    if (S.eqLearning !== 'all' && (e.learning || 'Not started') !== S.eqLearning) return false;
    if (!q) return true;
    return [e.id, e.type, e.system, e.maker, e.model, e.what, e.how, e.logic, e.specs, e.notes]
      .join(' ').toLowerCase().includes(q);
  });
}

function eqRow(e) {
  const learning = e.learning || 'Not started';
  const sub = [e.id, short(e.maker), short(e.model)].filter((x) => x && x !== 'TBD').join(' · ');
  return `<li class="eq" data-action="open-eq" data-id="${esc(e.id)}">
    <div class="eq-body"><div class="eq-title">${esc(e.type)}</div><div class="eq-sub">${esc(sub)}</div></div>
    <span class="chip learn learn-${slug(learning)}">${esc(learning)}</span>
  </li>`;
}

function renderEqList() {
  const box = $('#eq-list');
  if (!box) return;
  const items = filteredEquipment();
  const groups = groupSystems(items);
  box.innerHTML = items.length
    ? groups.map(([sys, arr]) => `<section class="eq-group"><h2>${esc(sys)} <span class="muted small">${arr.length}</span></h2>
        <ul class="eqlist">${arr.map(eqRow).join('')}</ul></section>`).join('')
    : '<p class="empty muted">No equipment matches.</p>';
  const c = $('#eq-count');
  const known = equipment().filter((e) => e.learning === 'Can explain' || e.learning === 'Can troubleshoot').length;
  if (c) c.textContent = `${items.length} shown · you can explain ${known} of ${equipment().length}`;
}

function refsHtml(refs) {
  const docs = new Map(libraryDocs().map((d) => [d.id, d]));
  const parts = String(refs || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return '<span class="muted">None yet</span>';
  return `<ul class="refs">${parts.map((id) => {
    const d = docs.get(id);
    if (!d) return `<li>${esc(id)}</li>`;
    const label = `<strong>${esc(d.id)}</strong> ${esc(d.title)}`;
    const status = d.status && d.status !== 'Not started' ? ` <span class="chip">${esc(d.status)}</span>` : '';
    return `<li>${d.link ? `<a href="${esc(d.link)}" target="_blank" rel="noopener">${label}</a>` : label}${status}</li>`;
  }).join('')}</ul>`;
}

function eqModalHtml() {
  const e = equipment().find((x) => x.id === S.viewingEq);
  if (!e) return '';
  const L = lists();
  const sec = (label, val) => (val ? `<dt>${label}</dt><dd>${esc(val)}</dd>` : '');
  return `<div class="modal-bg" data-action="modal-bg">
    <div class="modal wide" role="dialog" aria-modal="true" aria-label="${esc(e.type)}">
      <form id="eq-form" class="form" data-id="${esc(e.id)}">
        <div class="modal-head"><h2>${esc(e.id)} <span class="muted small">${esc(e.system)}</span></h2><button type="button" class="link" data-action="close-modal">Close</button></div>
        <h3 class="eq-h">${esc(e.type)}</h3>
        <p class="muted eq-mm">${esc(e.maker)}${e.model ? ` · ${esc(e.model)}` : ''}</p>
        <div class="grid2">
          <label>Learning status<select name="learning">${opt(L['Learning status'] || [], e.learning || 'Not started')}</select></label>
          <label>Last studied<input name="lastStudied" type="date" value="${esc(e.lastStudied)}"></label>
        </div>
        <dl class="eq-detail">
          ${sec('What it does', e.what)}
          ${sec('How it works', e.how)}
          ${sec('Control logic', e.logic)}
          ${sec('Specs and what to look for', e.specs)}
          ${sec('Typical system class', e.typicalClass)}
          ${sec('Codes and standards', e.codes)}
          ${sec('Questions to answer', e.questions)}
          <dt>Library</dt><dd>${refsHtml(e.refs)}</dd>
        </dl>
        <label>Your notes<textarea name="notes" rows="4" placeholder="What you learned on the walkdown, answers to the questions">${esc(e.notes)}</textarea></label>
        <div class="row end">
          <span class="spacer"></span>
          <button type="button" class="btn" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn primary">Save</button>
        </div>
      </form>
    </div>
  </div>`;
}

function saveEqForm(form) {
  const fd = new FormData(form);
  const e = equipment().find((x) => x.id === form.dataset.id);
  if (!e) return;
  const learning = String(fd.get('learning') || 'Not started');
  let lastStudied = String(fd.get('lastStudied') || '');
  const notes = String(fd.get('notes') || '').trim();
  if (learning !== (e.learning || 'Not started') && lastStudied === (e.lastStudied || '')) lastStudied = todayStr();
  if (learning === (e.learning || 'Not started') && lastStudied === (e.lastStudied || '') && notes === (e.notes || '')) {
    S.viewingEq = null; render(); return;
  }
  Object.assign(e, { learning, lastStudied, notes });
  markChanged('equipment', e.id);
  S.viewingEq = null;
  render();
}


/* ---------------------------------------------------------------- library */
function safeUrl(u) {
  return /^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '';
}
const isRead = (d) => d.status === 'Read' || d.status === 'Studied';

function weekLabel(n) {
  const w = weeks().find((x) => Number(x.wk) === Number(n));
  return w ? `Week ${n} · ${fmtDate(w.weekOf)}` : `Week ${n}`;
}

function viewLibrary() {
  const L = lists();
  const ws = weeks();
  const statuses = L['Read status'] || [];
  const access = L.Access || [];
  const cw = currentWeek();
  const docs = libraryDocs();
  const read = docs.filter(isRead).length;
  return `<section class="toolbar">
      <input id="doc-search" class="search" type="search" placeholder="Search titles, issuers, topics, notes" value="${esc(S.libQuery)}">
      <button class="btn primary" data-action="new-doc">+ Add document</button>
    </section>
    <section class="toolbar secondary">
      <select id="doc-week">
        <option value="all" ${S.libWeek === 'all' ? 'selected' : ''}>All weeks</option>
        ${cw ? `<option value="current" ${S.libWeek === 'current' ? 'selected' : ''}>This week (${esc(cw.w.wk)})</option>` : ''}
        ${ws.map((w) => `<option value="${esc(w.wk)}" ${String(S.libWeek) === String(w.wk) ? 'selected' : ''}>Week ${esc(w.wk)}</option>`).join('')}
        <option value="none" ${S.libWeek === 'none' ? 'selected' : ''}>Unscheduled</option>
      </select>
      <select id="doc-status">
        <option value="all" ${S.libStatus === 'all' ? 'selected' : ''}>Any status</option>
        <option value="unread" ${S.libStatus === 'unread' ? 'selected' : ''}>Still to read</option>
        ${statuses.map((x) => `<option ${S.libStatus === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
      </select>
      <select id="doc-access">
        <option value="all" ${S.libAccess === 'all' ? 'selected' : ''}>Any access</option>
        ${access.map((x) => `<option ${S.libAccess === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}
      </select>
    </section>
    <p class="muted small">Read ${read} of ${docs.length}. The hub keeps your reading list, links and notes. The documents themselves stay at their source: public links open the original, paid standards come from the publisher or PSU Libraries, and GRAM documents stay in GRAM's QMS.</p>
    <p id="doc-count" class="muted small"></p>
    <div id="doc-list"></div>`;
}

function filteredDocs() {
  const q = S.libQuery.trim().toLowerCase();
  const cw = currentWeek();
  return libraryDocs().filter((d) => {
    const wk = d.planWeek == null || d.planWeek === '' ? null : Number(d.planWeek);
    if (S.libWeek === 'none' && wk !== null) return false;
    if (S.libWeek === 'current' && (!cw || wk !== Number(cw.w.wk))) return false;
    if (S.libWeek !== 'all' && S.libWeek !== 'none' && S.libWeek !== 'current' && wk !== Number(S.libWeek)) return false;
    const st = d.status || 'Not started';
    if (S.libStatus === 'unread' && isRead(d)) return false;
    if (S.libStatus !== 'all' && S.libStatus !== 'unread' && st !== S.libStatus) return false;
    if (S.libAccess !== 'all' && d.access !== S.libAccess) return false;
    if (!q) return true;
    return [d.id, d.title, d.issuer, d.type, d.topic, d.why, d.focus, d.takeaways, d.related].join(' ').toLowerCase().includes(q);
  });
}

function docChip(status) {
  const st = status || 'Not started';
  const cls = st === 'Read' || st === 'Studied' ? 'learn-can-explain' : st === 'Skimmed' ? 'learn-walked-down' : 'learn-not-started';
  return `<span class="chip learn ${cls}">${esc(st)}</span>`;
}

function docRow(d) {
  const sub = [d.id, d.issuer, d.type, d.access].filter(Boolean).join(' · ');
  return `<li class="eq" data-action="open-doc" data-id="${esc(d.id)}">
    <div class="eq-body"><div class="eq-title">${d.priority === 'High' && !isRead(d) ? '<span class="chip hi">High</span> ' : ''}${esc(d.title)}</div><div class="eq-sub">${esc(sub)}</div></div>
    ${docChip(d.status)}
  </li>`;
}

function renderDocList() {
  const box = $('#doc-list');
  if (!box) return;
  const items = filteredDocs();
  const pr = { High: 0, Medium: 1, Low: 2 };
  const groups = new Map();
  for (const d of items) {
    const k = d.planWeek == null || d.planWeek === '' ? 999 : Number(d.planWeek);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const keys = [...groups.keys()].sort((a, b) => a - b);
  box.innerHTML = items.length ? keys.map((k) => {
    const arr = groups.get(k).sort((a, b) => (pr[a.priority] ?? 3) - (pr[b.priority] ?? 3) || (a.id < b.id ? -1 : 1));
    const done = arr.filter(isRead).length;
    return `<section class="eq-group"><h2>${k === 999 ? 'Unscheduled' : esc(weekLabel(k))} <span class="muted small">${done}/${arr.length} read</span></h2>
      <ul class="eqlist">${arr.map(docRow).join('')}</ul></section>`;
  }).join('') : '<p class="empty muted">No documents match.</p>';
  const c = $('#doc-count');
  if (c) c.textContent = `${items.length} shown`;
}

function nextDocId() {
  let max = 0;
  for (const d of libraryDocs()) {
    const m = /^D-(\d+)$/.exec(d.id || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `D-${String(max + 1).padStart(3, '0')}`;
}

function docModalHtml() {
  const L = lists();
  const isNew = S.viewingDoc === 'new';
  const d = isNew
    ? { id: nextDocId(), title: '', status: 'Not started', planWeek: '', priority: 'Medium', access: 'Free', link: '', issuer: '', type: 'Other', edition: '', topic: '', why: '', focus: '', dateRead: '', takeaways: '', related: '' }
    : libraryDocs().find((x) => x.id === S.viewingDoc);
  if (!d) return '';
  const url = safeUrl(d.link);
  const sec = (label, val) => (val ? `<dt>${label}</dt><dd>${esc(val)}</dd>` : '');
  const weekOpts = `<option value="" ${d.planWeek == null || d.planWeek === '' ? 'selected' : ''}>Unscheduled</option>` +
    weeks().map((w) => `<option value="${esc(w.wk)}" ${String(d.planWeek) === String(w.wk) ? 'selected' : ''}>Week ${esc(w.wk)}</option>`).join('');
  const gram = d.access === 'GRAM QMS' || d.access === 'Ask GRAM';
  return `<div class="modal-bg" data-action="modal-bg">
    <div class="modal wide" role="dialog" aria-modal="true" aria-label="${esc(d.title || 'New document')}">
      <form id="doc-form" class="form" data-id="${esc(d.id)}" data-new="${isNew ? '1' : ''}">
        <div class="modal-head"><h2>${esc(d.id)} <span class="muted small">${esc(d.topic)}</span></h2><button type="button" class="link" data-action="close-modal">Close</button></div>
        ${isNew ? '' : `<h3 class="eq-h">${esc(d.title)}</h3>
        <p class="muted eq-mm">${esc([d.issuer, d.type, d.edition].filter(Boolean).join(' · '))}</p>
        <div class="row">${url ? `<a class="btn primary" href="${esc(url)}" target="_blank" rel="noopener">Open document</a>` : ''}
          <span class="chip">${esc(d.access)}</span></div>
        ${gram ? '<p class="muted small">This one lives in GRAM&#39;s document system. Read it there and keep only your own takeaways here, nothing copied from it.</p>' : ''}
        <dl class="eq-detail">
          ${sec('Why read it', d.why)}
          ${sec('Focus on', d.focus)}
          ${sec('Related', d.related)}
        </dl>`}
        <div class="grid2">
          <label>Status<select name="status">${opt(L['Read status'] || [], d.status || 'Not started')}</select></label>
          <label>Week<select name="planWeek">${weekOpts}</select></label>
          <label>Priority<select name="priority">${opt(L.Priority || [], d.priority)}</select></label>
          <label>Date read<input name="dateRead" type="date" value="${esc(d.dateRead)}"></label>
        </div>
        <label>Your takeaways<textarea name="takeaways" rows="4" placeholder="What mattered, what to apply at GRAM, questions it raised">${esc(d.takeaways)}</textarea></label>
        <details ${isNew ? 'open' : ''}><summary>${isNew ? 'Document details' : 'Edit details'}</summary>
          <label>Title<input name="title" value="${esc(d.title)}" ${isNew ? 'required' : ''}></label>
          <label>Link<input name="link" type="url" value="${esc(d.link)}" placeholder="https://..."></label>
          <div class="grid2">
            <label>Issuer<input name="issuer" value="${esc(d.issuer)}"></label>
            <label>Type<select name="type">${opt(L['Doc type'] || [], d.type)}</select></label>
            <label>Access<select name="access">${opt(L.Access || [], d.access)}</select></label>
            <label>Edition<input name="edition" value="${esc(d.edition)}"></label>
            <label>Topic<input name="topic" value="${esc(d.topic)}"></label>
            <label>Related<input name="related" value="${esc(d.related)}" placeholder="EQ-04, T-012"></label>
          </div>
          <label>Why read it<textarea name="why" rows="2">${esc(d.why)}</textarea></label>
          <label>Focus on<textarea name="focus" rows="2">${esc(d.focus)}</textarea></label>
        </details>
        <div class="row end">
          ${isNew ? '' : '<button type="button" class="btn danger" data-action="delete-doc">Delete</button>'}
          <span class="spacer"></span>
          <button type="button" class="btn" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn primary">Save</button>
        </div>
      </form>
    </div>
  </div>`;
}

function saveDocForm(form) {
  const fd = new FormData(form);
  const id = form.dataset.id;
  const isNew = form.dataset.new === '1';
  const get = (k) => String(fd.get(k) == null ? '' : fd.get(k)).trim();
  const rec = {};
  for (const k of ['title', 'status', 'priority', 'dateRead', 'takeaways', 'link', 'issuer', 'type', 'access', 'edition', 'topic', 'related', 'why', 'focus']) rec[k] = get(k);
  const pw = get('planWeek');
  rec.planWeek = pw === '' ? null : Number(pw);
  if (!rec.title) { alert('Give the document a title.'); return; }
  if ((rec.status === 'Read' || rec.status === 'Studied') && !rec.dateRead) rec.dateRead = todayStr();
  const docs = libraryDocs();
  if (isNew) {
    if (!S.files.library) return;
    const newId = docs.some((x) => x.id === id) ? nextDocId() : id;
    docs.push({ id: newId, ...rec });
    markChanged('library', newId);
  } else {
    const d = docs.find((x) => x.id === id);
    if (!d) return;
    Object.assign(d, rec);
    markChanged('library', id);
  }
  S.viewingDoc = null;
  render();
}

function deleteDoc(id) {
  if (!confirm('Delete this document from your library? You can recover it from the repo history.')) return;
  const docs = libraryDocs();
  const i = docs.findIndex((x) => x.id === id);
  if (i >= 0) docs.splice(i, 1);
  markChanged('library', id, true);
  S.viewingDoc = null;
  render();
}

function viewSettings() {
  const c = S.cfg || {};
  return `<section class="card"><h2>Connection</h2>
      <p>Data repo: <strong>${esc(c.owner)}/${esc(c.repo)}</strong> (branch ${esc(c.branch)})</p>
      <p class="muted">Last loaded: ${S.loadedAt ? esc(S.loadedAt.toLocaleString()) : 'not yet'}</p>
      <div class="row">
        <button class="btn" data-action="reload">Reload from GitHub</button>
        <button class="btn" data-action="export-csv">Export tasks (CSV)</button>
        <button class="btn" data-action="copy-token">Copy this device's token</button>
        <button class="btn danger" data-action="disconnect">Disconnect this device</button>
      </div>
      <p class="muted small">Copy the token to connect another device with the same key. A separate token per device is safer: you can revoke one without touching the others.</p>
      <p class="muted small">Disconnect removes the token and the saved copy from this browser only. Your data stays in GitHub.</p>
    </section>
    <section class="card"><h2>How saving works</h2>
      <p>Each change is saved to <code>${esc(c.repo)}</code> about a second after you make it, as a new version (commit). If you're offline, changes stay on this device and go up when you're back. If two devices edit at once, the app merges them task by task.</p>
      <p>To see the history or undo something, open the repo on github.com and look at the commits for <code>data/tasks.json</code>.</p>
    </section>
    <section class="card"><h2>Install it like an app</h2>
      <p><strong>iPhone/iPad:</strong> open this page in Safari, tap Share, then Add to Home Screen.<br>
      <strong>Mac:</strong> in Safari, File then Add to Dock.<br>
      <strong>Windows:</strong> in Edge, the ... menu, Apps, Install this site as an app.</p>
    </section>
    <p class="muted small">Study Hub ${APP_VERSION}</p>`;
}

function viewSetup() {
  const c = S.cfg || DEFAULTS;
  return `<main class="main setup">
    <div class="brand big"><span class="logo">SH</span><span>Study Hub</span></div>
    <section class="card">
      <h2>Connect this device to your data</h2>
      ${S.setupMsg ? `<div class="banner bad">${esc(S.setupMsg)}</div>` : ''}
      <p>Your data lives in a private GitHub repo. This device needs a key (a fine-grained token) that can open only that repo. You do this once per device.</p>
      <ol class="steps">
        <li>Open <a href="${TOKEN_URL}" target="_blank" rel="noopener">GitHub's new fine-grained token page</a>.</li>
        <li>Name it (for example "Study Hub, iPhone") and set Expiration to one year.</li>
        <li>Repository access: <strong>Only select repositories</strong>, then pick <strong>${esc(c.repo || DEFAULTS.repo)}</strong>.</li>
        <li>Permissions, Repository permissions: <strong>Contents: Read and write</strong>. Leave everything else as is.</li>
        <li>Click Generate token, copy it, and paste it below.</li>
      </ol>
      <form id="setup-form" class="form">
        <label>Token<input name="token" type="password" autocomplete="off" required placeholder="github_pat_..."></label>
        <details><summary>Repo settings</summary>
          <label>Owner<input name="owner" value="${esc(c.owner || DEFAULTS.owner)}" required></label>
          <label>Repo<input name="repo" value="${esc(c.repo || DEFAULTS.repo)}" required></label>
          <label>Branch<input name="branch" value="${esc(c.branch || DEFAULTS.branch)}" required></label>
        </details>
        <button class="btn primary" type="submit">Connect</button>
      </form>
      <p class="muted small">The token is stored only in this browser. You can revoke it anytime on GitHub, or use Disconnect in Settings.</p>
    </section>
  </main>`;
}

function opt(list, val) {
  const vals = list.includes(val) || !val ? list : [val, ...list];
  return vals.map((v) => `<option ${v === val ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

function modalHtml() {
  if (S.viewingEq) return eqModalHtml();
  if (S.viewingDoc) return docModalHtml();
  if (!S.editing) return '';
  const L = lists();
  const isNew = S.editing === 'new';
  const t = isNew
    ? { id: nextTaskId(), task: '', status: 'Not started', due: '', area: S.taskArea !== 'all' ? S.taskArea : 'GRAM Docs', topic: '', ref: '', priority: 'Medium', start: todayStr(), hrs: '', doneOn: '', notes: '' }
    : tasks().find((x) => x.id === S.editing);
  if (!t) return '';
  return `<div class="modal-bg" data-action="modal-bg">
    <div class="modal" role="dialog" aria-modal="true" aria-label="${isNew ? 'New task' : 'Edit task'}">
      <form id="task-form" class="form" data-id="${esc(t.id)}" data-new="${isNew ? '1' : ''}">
        <div class="modal-head"><h2>${isNew ? 'New task' : esc(t.id)}</h2><button type="button" class="link" data-action="close-modal">Close</button></div>
        <label>Task<textarea name="task" rows="3" required>${esc(t.task)}</textarea></label>
        <div class="grid2">
          <label>Status<select name="status">${opt(L['Task status'] || [], t.status)}</select></label>
          <label>Due<input name="due" type="date" value="${esc(t.due)}"></label>
          <label>Area<select name="area">${opt(L.Area || [], t.area)}</select></label>
          <label>Priority<select name="priority">${opt(L.Priority || [], t.priority)}</select></label>
          <label>Topic<input name="topic" value="${esc(t.topic)}"></label>
          <label>Ref<input name="ref" value="${esc(t.ref)}"></label>
          <label>Start<input name="start" type="date" value="${esc(t.start)}"></label>
          <label>Est hrs<input name="hrs" type="number" step="0.25" min="0" value="${esc(t.hrs)}"></label>
          <label>Done on<input name="doneOn" type="date" value="${esc(t.doneOn)}"></label>
        </div>
        <label>Notes<textarea name="notes" rows="3">${esc(t.notes)}</textarea></label>
        <div class="row end">
          ${isNew ? '' : '<button type="button" class="btn danger" data-action="delete-task">Delete</button>'}
          <span class="spacer"></span>
          <button type="button" class="btn" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn primary">Save</button>
        </div>
      </form>
    </div>
  </div>`;
}

/* ---------------------------------------------------------------- actions */
function setTaskDone(id, done) {
  const t = tasks().find((x) => x.id === id);
  if (!t) return;
  if (done) { t.status = 'Done'; if (!t.doneOn) t.doneOn = todayStr(); } else { t.status = 'Not started'; t.doneOn = ''; }
  markChanged('tasks', id);
  render();
}

function saveTaskForm(form) {
  const fd = new FormData(form);
  const id = form.dataset.id;
  const isNew = form.dataset.new === '1';
  const rec = {};
  for (const k of ['task', 'status', 'due', 'area', 'priority', 'topic', 'ref', 'start', 'hrs', 'doneOn', 'notes']) {
    rec[k] = String(fd.get(k) == null ? '' : fd.get(k)).trim();
  }
  rec.hrs = rec.hrs === '' ? '' : Number(rec.hrs);
  if (rec.status === 'Done' && !rec.doneOn) rec.doneOn = todayStr();
  if (rec.status !== 'Done') rec.doneOn = '';
  if (isNew) {
    const newId = tasks().some((x) => x.id === id) ? nextTaskId() : id;
    tasks().push({ id: newId, ...rec });
    markChanged('tasks', newId);
  } else {
    const t = tasks().find((x) => x.id === id);
    if (!t) return;
    Object.assign(t, rec);
    markChanged('tasks', id);
  }
  S.editing = null;
  render();
}

function deleteTask(id) {
  if (!confirm('Delete this task? You can still recover it from the repo history.')) return;
  const arr = tasks();
  const i = arr.findIndex((x) => x.id === id);
  if (i >= 0) arr.splice(i, 1);
  markChanged('tasks', id, true);
  S.editing = null;
  render();
}

function rollOverdue() {
  const today = todayStr();
  const fri = comingFriday();
  const late = liveTasks().filter((t) => isOpen(t) && t.due && t.due < today);
  if (!late.length) { alert('Nothing overdue.'); return; }
  if (!confirm(`Move ${late.length} overdue task(s) to ${fmtDate(fri)}?`)) return;
  for (const t of late) {
    const d = parseDate(t.due);
    const note = `Rolled from ${d.getMonth() + 1}/${d.getDate()}`;
    t.notes = t.notes ? `${t.notes} | ${note}` : note;
    t.due = fri;
    markChanged('tasks', t.id);
  }
  render();
}

function exportCsv() {
  const cols = ['id', 'task', 'status', 'due', 'area', 'topic', 'ref', 'priority', 'start', 'hrs', 'doneOn', 'notes'];
  const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const rows = [cols.join(',')].concat(tasks().map((t) => cols.map((c) => q(t[c])).join(',')));
  const blob = new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `study-hub-tasks-${todayStr()}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function connect(form) {
  const fd = new FormData(form);
  const cfg = {
    owner: String(fd.get('owner') || DEFAULTS.owner).trim(),
    repo: String(fd.get('repo') || DEFAULTS.repo).trim(),
    branch: String(fd.get('branch') || DEFAULTS.branch).trim(),
    token: String(fd.get('token') || '').trim(),
  };
  if (!cfg.token) return;
  const btn = form.querySelector('button[type=submit]');
  if (btn) { btn.disabled = true; btn.textContent = 'Connecting…'; }
  S.cfg = cfg;
  try {
    await loadFile('lists');
    lsSet(LS_CFG, cfg);
    S.setupMsg = '';
    S.view = 'dashboard';
    render();
    await refreshAll();
  } catch (e) {
    S.setupMsg = e instanceof ApiError
      ? (e.status === 401 ? 'GitHub rejected that token. Check you copied all of it.' : `Couldn't open ${cfg.owner}/${cfg.repo}: ${e.message}. Check the repo name and that the token has Contents: Read and write on it.`)
      : 'Could not reach GitHub. Check your internet connection.';
    S.view = 'setup';
    render();
  }
}

async function copyToken() {
  const t = S.cfg && S.cfg.token;
  if (!t) return;
  let ok = false;
  try { await navigator.clipboard.writeText(t); ok = true; } catch (e) { /* fall back below */ }
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
  }
  S.banner = ok ? 'Token copied. Paste it on the other device, then clear your clipboard by copying something else.' : 'Could not copy automatically. Your browser blocked clipboard access.';
  render();
}

function disconnect() {
  if (anyPending() && !confirm('Some changes are not saved to GitHub yet. Disconnect anyway and lose them?')) return;
  if (!anyPending() && !confirm('Remove the token and saved copy from this browser?')) return;
  for (const f of FILES) lsDel(LS_CACHE + f);
  lsDel(LS_PENDING);
  lsDel(LS_CFG);
  S.cfg = { ...DEFAULTS };
  S.files = {};
  S.pending = {};
  S.view = 'setup';
  S.setupMsg = '';
  render();
}

function closeModals() { S.editing = null; S.viewingEq = null; S.viewingDoc = null; }

/* ---------------------------------------------------------------- events */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const a = el.dataset.action;
  if (a === 'done') return;
  if (a === 'modal-bg') { if (e.target === el) { closeModals(); render(); } return; }
  switch (a) {
    case 'nav': S.view = el.dataset.view; closeModals(); render(); window.scrollTo(0, 0); break;
    case 'open-doc': S.viewingDoc = el.dataset.id; render(); break;
    case 'new-doc': S.viewingDoc = 'new'; render(); break;
    case 'delete-doc': { const f = $('#doc-form'); if (f) deleteDoc(f.dataset.id); break; }
    case 'open-eq': S.viewingEq = el.dataset.id; render(); break;
    case 'open-task': S.editing = el.dataset.id; render(); break;
    case 'new-task': S.editing = 'new'; render(); break;
    case 'close-modal': closeModals(); render(); break;
    case 'delete-task': { const f = $('#task-form'); if (f) deleteTask(f.dataset.id); break; }
    case 'roll-overdue': rollOverdue(); break;
    case 'export-csv': exportCsv(); break;
    case 'reload': refreshAll(); break;
    case 'disconnect': disconnect(); break;
    case 'copy-token': copyToken(); break;
    case 'dismiss-banner': S.banner = ''; render(); break;
    default: break;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.action === 'done') { setTaskDone(el.dataset.id, el.checked); return; }
  if (el.id === 'task-filter') { S.taskFilter = el.value; renderTaskList(); }
  if (el.id === 'task-area') { S.taskArea = el.value; renderTaskList(); }
  if (el.id === 'eq-system') { S.eqSystem = el.value; renderEqList(); }
  if (el.id === 'eq-learning') { S.eqLearning = el.value; renderEqList(); }
  if (el.id === 'doc-week') { S.libWeek = el.value; renderDocList(); }
  if (el.id === 'doc-status') { S.libStatus = el.value; renderDocList(); }
  if (el.id === 'doc-access') { S.libAccess = el.value; renderDocList(); }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'task-search') { S.taskQuery = e.target.value; renderTaskList(); }
  if (e.target.id === 'eq-search') { S.eqQuery = e.target.value; renderEqList(); }
  if (e.target.id === 'doc-search') { S.libQuery = e.target.value; renderDocList(); }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'task-form') saveTaskForm(e.target);
  if (e.target.id === 'setup-form') connect(e.target);
  if (e.target.id === 'eq-form') saveEqForm(e.target);
  if (e.target.id === 'doc-form') saveDocForm(e.target);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (S.editing || S.viewingEq || S.viewingDoc)) { closeModals(); render(); }
});

window.addEventListener('beforeunload', (e) => {
  if (anyPending()) { e.preventDefault(); e.returnValue = ''; }
});

window.addEventListener('online', () => {
  for (const name of Object.keys(S.pending)) if (hasPending(S.pending[name])) scheduleSave(name, 300);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.cfg && S.cfg.token && !anyPending() && S.loadedAt
      && Date.now() - S.loadedAt.getTime() > 5 * 60 * 1000) refreshAll();
});

/* ---------------------------------------------------------------- start */
function start() {
  S.cfg = lsGet(LS_CFG);
  if (!S.cfg || !S.cfg.token) { S.cfg = { ...DEFAULTS }; S.view = 'setup'; render(); return; }
  let cached = true;
  for (const f of REQUIRED) {
    const c = lsGet(LS_CACHE + f);
    if (!c) cached = false;
  }
  for (const f of FILES) { const c = lsGet(LS_CACHE + f); if (c) S.files[f] = c; }
  restorePending();
  if (cached) render();
  else $('#app').innerHTML = '<div class="boot">Loading your data from GitHub…</div>';
  refreshAll();
}

start();
