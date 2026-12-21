/* OpenDrip dashboard application (no build step, vanilla ES modules). */

import {
  api,
  esc,
  icon,
  toast,
  confirmDialog,
  countWords,
  countChars,
  takeGraphemes,
  truncate,
  fmtInt,
  plural,
  fmtDuration,
  fmtCountdown,
  fmtClock,
  fmtDateTime,
  fmtDateShort,
  fmtRelative,
  fmtPace,
  fmtStartAt,
  dripTiming,
  statusLabel,
  statusClass,
  statusPill,
  targetBadge,
  fmtWorkWindow,
  fmtOptionsSummary,
  timezoneList,
  browserTimezone,
  estimateEnd,
  applyOpToContent,
  applyReplay,
  buildTimeline,
} from './shared.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const TABS = ['composer', 'drips', 'documents', 'settings'];
const VIEW_IDS = {
  composer: 'view-composer',
  drips: 'view-drips',
  detail: 'view-detail',
  documents: 'view-documents',
  settings: 'view-settings',
  missing: 'view-missing',
};
const MIN_DURATION_MS = 60_000;
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const AUTOSAVE_KEY = 'opendrip.composer.v1';
const PREFS_KEY = 'opendrip.composer.prefs.v1';
const NOTIFY_KEY = 'opendrip.notify';
const ACTIVE_STATUSES = ['running', 'paused', 'scheduled'];

const state = {
  status: null,
  statusAt: 0,
  clockOffset: 0,
  route: { name: 'composer' },
  drips: [],
  dripMap: new Map(),
  dripsSignature: '',
  dripsLoadedAt: 0,
  dripsFetching: false,
  dripsFilter: 'all',
  dripsSearch: '',
  notified: new Set(),
  docs: [],
  docsSignature: null,
  docsLoadedAt: 0,
  docsSearch: '',
  detail: null,
  dialogDocId: null,
  dialogDoc: null,
  renameDocId: null,
  composer: {
    presetMs: 60 * 60_000,
    custom: false,
    customValue: 45,
    customUnit: 'minutes',
    target: 'local-new',
    localDocId: '',
    googleUrl: '',
    googleResolved: null,
    googleError: null,
    googleChecking: false,
    submitting: false,
  },
};

const storage = {
  get(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      /* storage unavailable (private mode, quota) — features degrade quietly */
      return false;
    }
  },
  remove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

/* --------------------------------- clock --------------------------------- */

function applyClock(serverNow) {
  if (Number.isFinite(serverNow)) state.clockOffset = serverNow - Date.now();
}

function serverNow() {
  return Date.now() + state.clockOffset;
}

function firstLineTitle(text) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

function fmtEndTime(ts) {
  const now = new Date(serverNow());
  const d = new Date(ts);
  const dayDiff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000,
  );
  if (dayDiff === 0) return `Today ${fmtClock(ts)}`;
  if (dayDiff === 1) return `Tomorrow ${fmtClock(ts)}`;
  return `${fmtDateShort(ts)} ${fmtClock(ts)}`;
}

function copyText(text) {
  return new Promise((resolve) => {
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
      resolve(ok);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => resolve(true), fallback);
    } else {
      fallback();
    }
  });
}

/* --------------------------------- status -------------------------------- */

async function loadStatus(force = false) {
  if (state.status && !force) return state.status;
  const data = await api('/api/status');
  applyClock(data.server?.now);
  state.status = data;
  state.statusAt = Date.now();
  renderTopStatus();
  if (state.route.name === 'composer') {
    renderComposerTargets();
    if (state.composer.target === 'google-existing') renderTargetExtra();
  }
  if (state.route.name === 'settings') renderSettings();
  return data;
}

function renderTopStatus() {
  const g = state.status?.google;
  const pill = $('#top-google');
  const text = $('#top-google-text');
  if (!pill || !text) return;
  if (g?.connected) {
    pill.classList.add('is-on');
    text.textContent = g.email ? `Google · ${g.email}` : 'Google Docs connected';
    pill.title = `Google Docs connected${g.email ? ` as ${g.email}` : ''}`;
  } else if (g?.configured) {
    pill.classList.remove('is-on');
    text.textContent = 'Google not connected';
    pill.title = 'Google OAuth is configured — connect your account in Settings.';
  } else {
    pill.classList.remove('is-on');
    text.textContent = 'Local only';
    pill.title = 'Google Docs is not configured — local documents work without setup.';
  }
}

/* ------------------------------- tab badge ------------------------------- */

function updateTabBadge() {
  const badge = $('#tab-badge');
  const n = state.drips.filter((d) => ACTIVE_STATUSES.includes(d.status)).length;
  if (badge) {
    badge.hidden = n === 0;
    badge.textContent = String(n);
  }
  document.title = n ? `(${n}) OpenDrip — Dashboard` : 'OpenDrip — Dashboard';
}

/* ---------------------------- browser notifications ---------------------- */

function notificationsEnabled() {
  return storage.get(NOTIFY_KEY) === '1';
}

function notifyTransition(prev, next) {
  if (!prev || !next || prev.status === next.status) return;
  if (!ACTIVE_STATUSES.includes(prev.status)) return;
  if (next.status !== 'completed' && next.status !== 'error') return;
  if (!notificationsEnabled()) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const key = `${next.id}:${next.status}:${next.completedAt || ''}`;
  if (state.notified.has(key)) return;
  state.notified.add(key);
  try {
    const title = next.status === 'completed' ? `Drip finished: ${next.title}` : `Drip stopped with an error: ${next.title}`;
    const body = next.status === 'completed'
      ? `“${next.docTitle}” now contains your full draft.`
      : next.error || 'Open the drip and press Resume to continue.';
    const n = new Notification(title, { body, tag: key, icon: '/favicon.svg' });
    n.onclick = () => {
      window.focus();
      navigate(`#drip/${encodeURIComponent(next.id)}`);
      n.close();
    };
  } catch {
    /* notifications are best-effort */
  }
}

function upsertDrip(drip) {
  if (!drip?.id) return;
  const prev = state.dripMap.get(drip.id);
  state.dripMap.set(drip.id, drip);
  const idx = state.drips.findIndex((d) => d.id === drip.id);
  if (idx >= 0) state.drips[idx] = drip;
  else state.drips.unshift(drip);
  updateTabBadge();
  notifyTransition(prev, drip);
}

function removeDrip(id) {
  state.dripMap.delete(id);
  state.drips = state.drips.filter((d) => d.id !== id);
  updateTabBadge();
}

async function refreshDrips() {
  if (state.dripsFetching) return;
  state.dripsFetching = true;
  try {
    const data = await api('/api/drips');
    applyClock(data.serverNow);
    const prevMap = state.dripMap;
    state.drips = data.drips || [];
    state.dripsLoadedAt = Date.now();
    state.dripMap = new Map(state.drips.map((d) => [d.id, d]));
    updateTabBadge();
    for (const d of state.drips) notifyTransition(prevMap.get(d.id), d);
    if (state.route.name === 'drips') renderDripsList();
  } catch {
    /* transient network errors are ignored; the next tick retries */
  } finally {
    state.dripsFetching = false;
  }
}

/* --------------------------------- docs ---------------------------------- */

async function loadDocs() {
  const data = await api('/api/docs');
  state.docs = data.docs || [];
  state.docsLoadedAt = Date.now();
  return state.docs;
}

/* ================================= ROUTER ================================ */

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  if (raw.startsWith('drip/')) {
    const m = /^([^/]+)(?:\/step\/(\d+))?$/.exec(raw.slice(5));
    if (m) {
      try {
        const id = decodeURIComponent(m[1]);
        if (id) return { name: 'detail', id, step: m[2] != null ? Number(m[2]) : null };
      } catch {
        /* malformed escape — fall through to the default route */
      }
    }
  }
  if (TABS.includes(raw)) return { name: raw };
  return { name: 'composer' };
}

function handleRoute() {
  const route = parseRoute();
  const prev = state.route;
  state.route = route;

  if (prev.name === 'detail' && (route.name !== 'detail' || route.id !== prev.id)) closeDetail();
  if (prev.name === 'drips' && route.name !== 'drips') state.dripsSignature = '';

  for (const [name, id] of Object.entries(VIEW_IDS)) {
    const el = document.getElementById(id);
    if (el) el.hidden = name !== route.name;
  }

  const activeTab = route.name === 'detail' ? 'drips' : route.name;
  for (const tab of $$('.tab')) tab.classList.toggle('is-active', tab.dataset.tab === activeTab);

  window.scrollTo(0, 0);

  switch (route.name) {
    case 'composer':
      enterComposer();
      break;
    case 'drips':
      enterDrips();
      break;
    case 'detail':
      enterDetail(route.id, route.step);
      break;
    case 'documents':
      enterDocuments();
      break;
    case 'settings':
      enterSettings();
      break;
    default:
      break;
  }
}

function navigate(hash) {
  if (location.hash === hash) handleRoute();
  else location.hash = hash;
}

/* ================================ COMPOSER ================================ */

function composerDurationMs() {
  const c = state.composer;
  if (!c.custom) return c.presetMs;
  const unit = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[c.customUnit] || 60_000;
  const val = Number(c.customValue);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val * unit);
}

function currentWorkWindow() {
  if (!$('#ww-enabled').checked) return null;
  const start = $('#ww-start').value || '09:00';
  const end = $('#ww-end').value || '23:00';
  const tz = $('#ww-tz').value || 'UTC';
  return { enabled: true, start, end, tz };
}

function toLocalInputValue(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultScheduleValue() {
  const d = new Date(serverNow() + 60 * 60_000);
  d.setSeconds(0, 0);
  const step = 5 * 60_000;
  d.setTime(Math.ceil(d.getTime() / step) * step);
  return toLocalInputValue(d.getTime());
}

function scheduledStartMs() {
  if (!$('#schedule-enabled').checked) return null;
  const raw = $('#schedule-at').value;
  if (!raw) return NaN;
  const ts = new Date(raw).getTime();
  return Number.isFinite(ts) ? ts : NaN;
}

let saveDraftTimer = null;

function saveDraftNow() {
  const text = $('#draft-input').value;
  const title = $('#title-input').value;
  const savedEl = $('#draft-saved');
  if (!text && !title) {
    storage.remove(AUTOSAVE_KEY);
    if (savedEl) savedEl.textContent = '';
    return;
  }
  const ok = storage.set(AUTOSAVE_KEY, JSON.stringify({ text, title, savedAt: Date.now() }));
  if (savedEl) {
    savedEl.textContent = ok ? 'Saved in this browser' : 'Too large to autosave in this browser';
  }
}

function saveDraftSoon() {
  clearTimeout(saveDraftTimer);
  saveDraftTimer = setTimeout(saveDraftNow, 300);
}

function loadSavedDraft() {
  const raw = storage.get(AUTOSAVE_KEY);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    return data && (data.text || data.title) ? data : null;
  } catch {
    return null;
  }
}

function clearSavedDraft() {
  clearTimeout(saveDraftTimer);
  storage.remove(AUTOSAVE_KEY);
  const savedEl = $('#draft-saved');
  if (savedEl) savedEl.textContent = '';
  const restore = $('#draft-restore');
  if (restore) restore.hidden = true;
}

/* ---- undo for destructive draft actions ---- */

function draftSnapshot() {
  return { text: $('#draft-input').value, title: $('#title-input').value };
}

function restoreDraftSnapshot(snap) {
  if (!snap) return;
  $('#draft-input').value = snap.text;
  $('#title-input').value = snap.title;
  const restore = $('#draft-restore');
  if (restore) restore.hidden = true;
  showComposerError('');
  updateComposerPreview();
  saveDraftNow();
  $('#draft-input').focus();
}

function undoToast(message, snap, timeout = 9000) {
  toast(message, 'info', timeout, { label: 'Undo', onClick: () => restoreDraftSnapshot(snap) });
}

/* ---- remembered composer preferences (pace, rhythm, work window) ---- */

function defaultComposerPrefs() {
  const defs = state.status?.defaults;
  return {
    duration: { custom: false, presetMs: 60 * 60_000, customValue: 45, customUnit: 'minutes' },
    options: {
      wordByWord: Boolean(defs?.wordByWord),
      typos: defs?.typos === undefined ? true : Boolean(defs.typos),
      revisionSweep: Boolean(defs?.revisionSweep),
    },
    workWindow: { enabled: false, start: '09:00', end: '23:00', tz: browserTimezone() },
  };
}

function readComposerPrefs() {
  const raw = storage.get(PREFS_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return null;
    const base = defaultComposerPrefs();
    const dur = p.duration && typeof p.duration === 'object' ? p.duration : {};
    const opt = p.options && typeof p.options === 'object' ? p.options : {};
    const ww = p.workWindow && typeof p.workWindow === 'object' ? p.workWindow : {};
    const time = (v, fallback) => (/^\d{2}:\d{2}$/.test(String(v || '')) ? String(v) : fallback);
    return {
      duration: {
        custom: Boolean(dur.custom),
        presetMs: Number.isFinite(dur.presetMs) && dur.presetMs > 0 ? dur.presetMs : base.duration.presetMs,
        customValue: Number.isFinite(Number(dur.customValue)) && Number(dur.customValue) > 0 ? Number(dur.customValue) : base.duration.customValue,
        customUnit: ['minutes', 'hours', 'days'].includes(dur.customUnit) ? dur.customUnit : base.duration.customUnit,
      },
      options: {
        wordByWord: Boolean(opt.wordByWord),
        typos: opt.typos === undefined ? base.options.typos : Boolean(opt.typos),
        revisionSweep: Boolean(opt.revisionSweep),
      },
      workWindow: {
        enabled: Boolean(ww.enabled),
        start: time(ww.start, base.workWindow.start),
        end: time(ww.end, base.workWindow.end),
        tz: typeof ww.tz === 'string' && ww.tz ? ww.tz : base.workWindow.tz,
      },
    };
  } catch {
    return null;
  }
}

function currentComposerPrefs() {
  const c = state.composer;
  return {
    duration: { custom: c.custom, presetMs: c.presetMs, customValue: Number(c.customValue) || 45, customUnit: c.customUnit },
    options: {
      wordByWord: $('#opt-word').checked,
      typos: $('#opt-typos').checked,
      revisionSweep: $('#opt-revise').checked,
    },
    workWindow: {
      enabled: $('#ww-enabled').checked,
      start: $('#ww-start').value || '09:00',
      end: $('#ww-end').value || '23:00',
      tz: $('#ww-tz').value || browserTimezone(),
    },
  };
}

function saveComposerPrefs() {
  storage.set(PREFS_KEY, JSON.stringify(currentComposerPrefs()));
}

function setWorkWindowTimezone(tz) {
  const sel = $('#ww-tz');
  if (!sel || !tz) return;
  if (!Array.from(sel.options).some((o) => o.value === tz)) sel.add(new Option(tz, tz));
  sel.value = tz;
}

function applyComposerPrefs(prefs) {
  if (!prefs) return;
  const c = state.composer;
  const presets = state.status?.presets?.length ? state.status.presets : null;
  let presetMs = prefs.duration.presetMs;
  if (!prefs.duration.custom && presets && !presets.some((p) => p.ms === presetMs)) presetMs = presets[0].ms;
  c.custom = Boolean(prefs.duration.custom);
  c.presetMs = presetMs;
  c.customValue = prefs.duration.customValue;
  c.customUnit = prefs.duration.customUnit;
  $('#custom-value').value = String(c.customValue);
  $('#custom-unit').value = c.customUnit;
  $('#opt-word').checked = prefs.options.wordByWord;
  $('#opt-typos').checked = prefs.options.typos;
  $('#opt-revise').checked = prefs.options.revisionSweep;
  $('#ww-enabled').checked = prefs.workWindow.enabled;
  $('#ww-fields').hidden = !prefs.workWindow.enabled;
  $('#ww-start').value = prefs.workWindow.start;
  $('#ww-end').value = prefs.workWindow.end;
  setWorkWindowTimezone(prefs.workWindow.tz);
}

function resetComposerSetup() {
  storage.remove(PREFS_KEY);
  const base = defaultComposerPrefs();
  const presets = state.status?.presets?.length ? state.status.presets : null;
  if (presets && !presets.some((p) => p.ms === base.duration.presetMs)) base.duration.presetMs = presets[0].ms;
  applyComposerPrefs(base);
  renderDurationPresets();
  updateComposerPreview();
  toast('Setup reset to the defaults.', 'success');
}

/* ---- quick schedule picks ---- */

function quickScheduleTs(kind) {
  const nowMs = serverNow();
  if (kind === 'hour') {
    const d = new Date(nowMs + 60 * 60_000);
    d.setSeconds(0, 0);
    const step = 5 * 60_000;
    d.setTime(Math.ceil(d.getTime() / step) * step);
    return d.getTime();
  }
  const d = new Date(nowMs);
  d.setHours(9, 0, 0, 0);
  if (kind === 'tomorrow') {
    d.setDate(d.getDate() + 1);
  } else {
    let delta = (8 - d.getDay()) % 7;
    if (delta <= 0) delta += 7;
    d.setDate(d.getDate() + delta);
  }
  if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function clearQuickScheduleActive() {
  for (const b of $$('#schedule-quick .quick-chip')) {
    b.classList.remove('is-active');
    b.setAttribute('aria-pressed', 'false');
  }
}

function updateStartButtonLabel() {
  const busy = state.composer.submitting;
  const scheduled = $('#schedule-enabled').checked;
  const textEl = $('#start-btn-text');
  if (!textEl) return;
  if (busy) textEl.textContent = scheduled ? 'Scheduling drip…' : 'Starting drip…';
  else textEl.textContent = scheduled ? 'Schedule drip' : 'Start dripping';
}

function renderDurationPresets() {
  const c = state.composer;
  const presets = state.status?.presets?.length
    ? state.status.presets
    : [
        { label: '30m', ms: 30 * 60_000 },
        { label: '1h', ms: 60 * 60_000 },
        { label: '2h', ms: 2 * 60 * 60_000 },
        { label: '6h', ms: 6 * 60 * 60_000 },
        { label: '12h', ms: 12 * 60 * 60_000 },
        { label: '1d', ms: 24 * 60 * 60_000 },
        { label: '3d', ms: 3 * 24 * 60 * 60_000 },
        { label: '7d', ms: 7 * 24 * 60 * 60_000 },
      ];
  if (!presets.some((p) => p.ms === c.presetMs)) c.presetMs = presets[Math.min(1, presets.length - 1)]?.ms ?? 3_600_000;
  $('#duration-presets').innerHTML =
    presets
      .map(
        (p) =>
          `<button type="button" class="chip${!c.custom && c.presetMs === p.ms ? ' is-active' : ''}" data-ms="${p.ms}" aria-pressed="${!c.custom && c.presetMs === p.ms}">${esc(p.label)}</button>`,
      )
      .join('') + `<button type="button" class="chip${c.custom ? ' is-active' : ''}" data-custom="1" aria-pressed="${c.custom}">Custom…</button>`;
  $('#custom-duration').hidden = !c.custom;
}

function googleReady() {
  return Boolean(state.status?.google?.connected);
}

function renderComposerTargets() {
  const c = state.composer;
  if ((c.target === 'google-new' || c.target === 'google-existing') && !googleReady()) c.target = 'local-new';
  const ready = googleReady();
  for (const btn of $$('.target-option')) {
    const t = btn.dataset.target;
    const isGoogle = t.startsWith('google');
    const disabled = isGoogle && !ready;
    const active = t === c.target;
    btn.classList.toggle('is-active', active);
    btn.classList.toggle('is-disabled', disabled);
    btn.setAttribute('aria-checked', String(active));
    btn.disabled = disabled;
    btn.title = disabled ? 'Connect Google Docs in Settings to use this option' : '';
  }
  $('#google-note').hidden = ready;
}

function renderTargetExtra() {
  const c = state.composer;
  const extra = $('#target-extra');
  if (c.target === 'local-existing') {
    const docs = state.docs;
    if (!docs.length) {
      extra.innerHTML = `<div class="notice notice-info">${icon('info')}<div>No local documents yet. Create one from the <a class="link-btn" href="#documents">Documents</a> tab, or choose <strong>New local doc</strong>.</div></div>`;
      c.localDocId = '';
      return;
    }
    if (!docs.some((d) => d.id === c.localDocId)) c.localDocId = docs[0].id;
    extra.innerHTML = `<div class="input-row"><select id="local-doc-select" aria-label="Local document">
      ${docs
        .map(
          (d) =>
            `<option value="${esc(d.id)}"${d.id === c.localDocId ? ' selected' : ''}>${esc(d.title)} · ${plural(d.words, 'word', 'words')}</option>`,
        )
        .join('')}
    </select></div><p class="hint" style="margin-top:7px">The drip continues after the existing text with a paragraph break.</p>`;
  } else if (c.target === 'google-existing') {
    extra.innerHTML = `<div class="input-row">
      <input type="text" id="google-url" placeholder="https://docs.google.com/document/d/…" value="${esc(c.googleUrl)}" spellcheck="false" autocomplete="off" aria-label="Google Docs link">
      <button type="button" class="btn btn-ghost" id="google-check"${c.googleChecking ? ' disabled' : ''}>${c.googleChecking ? 'Checking…' : 'Check'}</button>
    </div>
    <div id="google-check-result">${googleCheckHtml()}</div>`;
  } else {
    extra.innerHTML = '';
  }
}

function googleCheckHtml() {
  const c = state.composer;
  if (c.googleResolved) {
    return `<div class="notice notice-ok">${icon('check')}<div>Found <strong>${esc(c.googleResolved.title)}</strong> — the drip will continue after the existing text.</div></div>`;
  }
  if (c.googleError) {
    return `<div class="notice notice-danger">${icon('alert')}<div>${esc(c.googleError)}</div></div>`;
  }
  return '';
}

function updateGoogleCheckResult() {
  const el = $('#google-check-result');
  if (el) el.innerHTML = googleCheckHtml();
}

async function checkGoogleLink() {
  const c = state.composer;
  const url = c.googleUrl.trim();
  if (!url) {
    c.googleError = 'Paste a Google Docs link or document ID first.';
    c.googleResolved = null;
    updateGoogleCheckResult();
    return;
  }
  c.googleChecking = true;
  c.googleError = null;
  renderTargetExtra();
  try {
    const data = await api('/api/google/resolve', { method: 'POST', body: { url } });
    c.googleResolved = data;
    c.googleError = null;
  } catch (err) {
    c.googleResolved = null;
    c.googleError = err.message;
    if (err.code === 'not_connected' || err.code === 'google_not_configured') loadStatus(true).catch(() => {});
  } finally {
    c.googleChecking = false;
    renderTargetExtra();
  }
}

function updateComposerPreview() {
  const c = state.composer;
  const text = $('#draft-input').value;
  const words = countWords(text);
  const dur = composerDurationMs();
  const ww = currentWorkWindow();
  const sched = scheduledStartMs();
  const schedValid = Number.isFinite(sched) && sched > 0;

  const chars = countChars(text);
  $('#draft-words').textContent = plural(words, 'word', 'words');
  $('#draft-chars').textContent = `${fmtInt(chars)} ${chars === 1 ? 'character' : 'characters'}`;
  $('#draft-read').textContent = `~${Math.max(1, Math.round(words / 220))} min read`;
  $('#draft-clear').hidden = !text;

  const title = $('#title-input').value.trim() || firstLineTitle(text) || 'Your title';
  $('#preview-title').textContent = title;

  const pv = $('#preview-text');
  if (text.trim()) {
    pv.textContent = chars > 2600 ? `${takeGraphemes(text, 2600)}…` : text;
  } else {
    pv.innerHTML = '<span class="preview-empty">Your draft will appear here as you paste it.</span>';
  }

  const durValid = dur >= MIN_DURATION_MS && dur <= MAX_DURATION_MS;
  $('#stat-words').textContent = fmtInt(words);
  $('#stat-duration').textContent = dur > 0 ? fmtDuration(dur) : '—';
  $('#stat-pace').textContent = fmtPace(words, dur);

  let endText = '—';
  let endTitle = '';
  if (durValid) {
    const startTs = schedValid ? sched : serverNow();
    const end = estimateEnd(startTs, dur, ww);
    endText = fmtEndTime(end);
    endTitle = ww
      ? `Work window: ${ww.start}–${ww.end} (${ww.tz}) — only those hours count.`
      : 'No work window — the drip runs around the clock.';
    if (schedValid) endTitle = `Scheduled start: ${fmtStartAt(sched)}. ${endTitle}`;
  }
  const endsEl = $('#stat-ends');
  endsEl.textContent = endText;
  endsEl.title = endTitle;

  $('#preview-badge').textContent = dur > 0 ? fmtDuration(dur) : '—';

  let note = '';
  if (words && durValid) note = `${plural(words, 'word', 'words')} · ${fmtPace(words, dur)}`;
  else if (words) note = 'Choose a duration';
  $('#duration-note').textContent = note;

  const hintEl = $('#schedule-hint');
  if (hintEl) {
    if ($('#schedule-enabled').checked && schedValid && durValid) {
      hintEl.textContent = `Starts ${fmtStartAt(sched)} · estimated finish ${fmtEndTime(estimateEnd(sched, dur, ww))} (local time).`;
    } else {
      hintEl.textContent = "Uses your computer's local time. You can start it early from the drip page.";
    }
  }
  updateStartButtonLabel();
}

function showComposerError(message) {
  const el = $('#composer-error');
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.innerHTML = `${icon('alert')}<div></div>`;
  el.querySelector('div').textContent = message;
  el.hidden = false;
}

function setStartBusy(busy) {
  const btn = $('#start-btn');
  btn.disabled = busy;
  btn.classList.toggle('is-disabled', busy);
  updateStartButtonLabel();
  const iconEl = btn.querySelector('svg');
  if (iconEl) iconEl.style.display = busy ? 'none' : '';
}

function collectComposerPayload() {
  const c = state.composer;
  const options = {
    wordByWord: $('#opt-word').checked,
    typos: $('#opt-typos').checked,
    revisionSweep: $('#opt-revise').checked,
  };
  let target;
  if (c.target === 'local-existing') target = { type: 'local', docId: c.localDocId };
  else if (c.target === 'google-new') target = { type: 'google', mode: 'new' };
  else if (c.target === 'google-existing') target = { type: 'google', mode: 'existing', docId: c.googleUrl.trim() };
  else target = { type: 'local' };
  const payload = {
    title: takeGraphemes($('#title-input').value.trim(), 120),
    text: $('#draft-input').value,
    durationMs: composerDurationMs(),
    options,
    workWindow: currentWorkWindow(),
    target,
  };
  const startAt = scheduledStartMs();
  if (startAt != null && Number.isFinite(startAt)) payload.startAt = startAt;
  return payload;
}

function validateComposer(payload) {
  const c = state.composer;
  if (!payload.text.trim()) return { message: 'Paste a draft first — the text is empty.', focus: '#draft-input' };
  if (payload.durationMs < MIN_DURATION_MS) {
    return { message: c.custom ? 'Duration must be at least 1 minute.' : 'Duration is too short.', focus: c.custom ? '#custom-value' : null };
  }
  if (payload.durationMs > MAX_DURATION_MS) return { message: 'Duration can be at most 30 days.', focus: c.custom ? '#custom-value' : null };
  if (c.target === 'local-existing' && !c.localDocId) return { message: 'Pick a local document, or choose “New local doc”.', focus: '#target-extra' };
  if (c.target === 'google-existing' && !c.googleUrl.trim()) return { message: 'Paste a Google Docs link or document ID.', focus: '#google-url' };
  if (payload.workWindow) {
    if (payload.workWindow.start === payload.workWindow.end) {
      return { message: 'Work window start and end must be different times.', focus: '#ww-start' };
    }
  }
  if ($('#schedule-enabled').checked) {
    const startAt = scheduledStartMs();
    if (!Number.isFinite(startAt)) return { message: 'Pick a date and time to start the drip.', focus: '#schedule-at' };
    if (startAt < serverNow() + 5000) return { message: 'Scheduled start time must be in the future.', focus: '#schedule-at' };
    if (startAt > serverNow() + 365 * 24 * 60 * 60_000) return { message: 'Scheduled start time can be at most a year ahead.', focus: '#schedule-at' };
  }
  return null;
}

async function onComposerSubmit(event) {
  event.preventDefault();
  const c = state.composer;
  if (c.submitting) return;
  showComposerError('');
  const payload = collectComposerPayload();
  const problem = validateComposer(payload);
  if (problem) {
    showComposerError(problem.message);
    if (problem.focus) $(problem.focus)?.focus();
    return;
  }
  c.submitting = true;
  setStartBusy(true);
  try {
    const data = await api('/api/drips', { method: 'POST', body: payload });
    const drip = data.drip;
    upsertDrip(drip);
    $('#draft-input').value = '';
    $('#title-input').value = '';
    c.googleUrl = '';
    c.googleResolved = null;
    c.googleError = null;
    $('#schedule-enabled').checked = false;
    $('#schedule-fields').hidden = true;
    clearQuickScheduleActive();
    clearSavedDraft();
    saveComposerPrefs();
    updateComposerPreview();
    if (c.target === 'google-existing') renderTargetExtra();
    toast(drip.status === 'scheduled' ? 'Drip scheduled — it will start automatically.' : 'Drip started — it’s writing now.', 'success');
    navigate(`#drip/${encodeURIComponent(drip.id)}`);
  } catch (err) {
    showComposerError(err.message);
    if (err.code === 'google_not_configured' || err.code === 'not_connected') loadStatus(true).catch(() => {});
  } finally {
    c.submitting = false;
    setStartBusy(false);
  }
}

function prefillComposer({ title, text, durationMs, options, workWindow, target }) {
  const c = state.composer;
  $('#draft-input').value = text || '';
  $('#title-input').value = title || '';
  $('#opt-word').checked = Boolean(options?.wordByWord);
  $('#opt-typos').checked = Boolean(options?.typos);
  $('#opt-revise').checked = Boolean(options?.revisionSweep);
  const wwOn = Boolean(workWindow?.enabled);
  $('#ww-enabled').checked = wwOn;
  $('#ww-fields').hidden = !wwOn;
  if (wwOn) {
    if (workWindow.start) $('#ww-start').value = workWindow.start;
    if (workWindow.end) $('#ww-end').value = workWindow.end;
    if (workWindow.tz) setWorkWindowTimezone(workWindow.tz);
  }
  const presets = state.status?.presets || [];
  const dur = Number(durationMs) || 60 * 60_000;
  const match = presets.find((p) => p.ms === dur);
  if (match) {
    c.custom = false;
    c.presetMs = match.ms;
  } else {
    c.custom = true;
    const unit = dur % 86_400_000 === 0 ? 'days' : dur % 3_600_000 === 0 ? 'hours' : 'minutes';
    const div = unit === 'days' ? 86_400_000 : unit === 'hours' ? 3_600_000 : 60_000;
    c.customUnit = unit;
    c.customValue = Math.max(1, Math.round(dur / div));
    $('#custom-unit').value = unit;
    $('#custom-value').value = String(c.customValue);
  }
  c.target = target || 'local-new';
  if (c.target.startsWith('google') && !googleReady()) c.target = 'local-new';
  c.localDocId = '';
  c.googleUrl = '';
  c.googleResolved = null;
  c.googleError = null;
  $('#schedule-enabled').checked = false;
  $('#schedule-fields').hidden = true;
  showComposerError('');
  renderDurationPresets();
  renderComposerTargets();
  renderTargetExtra();
  updateComposerPreview();
  saveDraftNow();
  saveComposerPrefs();
  const restore = $('#draft-restore');
  if (restore) restore.hidden = true;
}

function loadSampleDraft() {
  const prev = draftSnapshot();
  const sample = state.status?.sample;
  if (!sample?.text) {
    toast('Sample draft is not available yet — try again in a moment.', 'error');
    return;
  }
  const c = state.composer;
  $('#draft-input').value = sample.text;
  if (!$('#title-input').value.trim()) $('#title-input').value = sample.title || '';
  c.target = 'local-new';
  renderComposerTargets();
  renderTargetExtra();
  showComposerError('');
  updateComposerPreview();
  saveDraftNow();
  const restore = $('#draft-restore');
  if (restore) restore.hidden = true;
  const changed = prev.text !== $('#draft-input').value || prev.title !== $('#title-input').value;
  if (changed) undoToast('Sample draft loaded — pick a duration and press Start dripping.', prev);
  else toast('Sample draft loaded — pick a duration and press Start dripping.', 'success');
  $('#draft-input').focus();
}

async function importDraftFile(file) {
  if (!file) return;
  const okExt = /\.(txt|md|markdown)$/i.test(file.name) || /^text\/(plain|markdown)$/.test(file.type);
  if (!okExt) {
    toast('Please choose a .txt or .md file.', 'error');
    return;
  }
  if (file.size > 12 * 1024 * 1024) {
    toast('That file is larger than 12 MB — split it into smaller files.', 'error');
    return;
  }
  const prev = draftSnapshot();
  try {
    const raw = await file.text();
    const text = raw.replace(/\r\n?/g, '\n').trim();
    if (!text) {
      toast('That file is empty.', 'error');
      return;
    }
    $('#draft-input').value = text;
    const titleInput = $('#title-input');
    if (!titleInput.value.trim()) titleInput.value = takeGraphemes(file.name.replace(/\.[^.]+$/, ''), 120);
    showComposerError('');
    updateComposerPreview();
    saveDraftNow();
    const restore = $('#draft-restore');
    if (restore) restore.hidden = true;
    if (prev.text !== $('#draft-input').value || prev.title !== $('#title-input').value) undoToast(`Imported ${file.name}.`, prev);
    else toast(`Imported ${file.name}.`, 'success');
  } catch {
    toast('Could not read that file.', 'error');
  }
}

function populateTimezoneSelect() {
  const sel = $('#ww-tz');
  if (!sel) return;
  const list = timezoneList();
  const wanted = new Set([browserTimezone(), state.status?.server?.timezone || 'UTC']);
  for (const tz of wanted) if (tz && !list.includes(tz)) list.push(tz);
  list.sort();
  sel.innerHTML = list.map((tz) => `<option value="${esc(tz)}">${esc(tz)}</option>`).join('');
  const preferred = browserTimezone();
  sel.value = list.includes(preferred) ? preferred : state.status?.server?.timezone || 'UTC';
}

function enterComposer() {
  if (!$('#schedule-at').value) $('#schedule-at').value = defaultScheduleValue();
  loadDocs()
    .then(() => {
      if (state.route.name === 'composer' && state.composer.target === 'local-existing') renderTargetExtra();
    })
    .catch(() => {});
  renderDurationPresets();
  renderComposerTargets();
  renderTargetExtra();
  updateComposerPreview();
}

function bindComposer() {
  const form = $('#composer-form');
  form.addEventListener('submit', onComposerSubmit);

  const draft = $('#draft-input');
  draft.addEventListener('input', () => {
    showComposerError('');
    updateComposerPreview();
    saveDraftSoon();
  });
  $('#draft-clear').addEventListener('click', () => {
    const prev = draftSnapshot();
    if (!prev.text) return;
    draft.value = '';
    draft.focus();
    clearSavedDraft();
    saveDraftNow();
    updateComposerPreview();
    undoToast('Draft cleared.', prev);
  });
  $('#title-input').addEventListener('input', () => {
    const titleInput = $('#title-input');
    if (countChars(titleInput.value) > 120) titleInput.value = takeGraphemes(titleInput.value, 120);
    updateComposerPreview();
    saveDraftSoon();
  });
  $('#draft-sample').addEventListener('click', loadSampleDraft);
  $('#draft-import').addEventListener('click', () => $('#draft-file').click());
  $('#draft-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    importDraftFile(file);
  });
  $('#draft-discard').addEventListener('click', () => {
    const prev = draftSnapshot();
    if (!prev.text && !prev.title) return;
    draft.value = '';
    $('#title-input').value = '';
    clearSavedDraft();
    updateComposerPreview();
    draft.focus();
    undoToast('Draft discarded.', prev);
  });
  const dropZone = $('.composer-card');
  for (const evName of ['dragenter', 'dragover']) {
    dropZone.addEventListener(evName, (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      draft.classList.add('is-dragover');
    });
  }
  dropZone.addEventListener('dragleave', (e) => {
    if (!dropZone.contains(e.relatedTarget)) draft.classList.remove('is-dragover');
  });
  dropZone.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    draft.classList.remove('is-dragover');
    importDraftFile(e.dataTransfer.files[0]);
  });

  $('#schedule-enabled').addEventListener('change', (e) => {
    $('#schedule-fields').hidden = !e.target.checked;
    if (e.target.checked && !$('#schedule-at').value) $('#schedule-at').value = defaultScheduleValue();
    if (!e.target.checked) clearQuickScheduleActive();
    showComposerError('');
    updateComposerPreview();
  });
  $('#schedule-at').addEventListener('input', () => {
    clearQuickScheduleActive();
    showComposerError('');
    updateComposerPreview();
  });
  $('#schedule-at').addEventListener('change', () => {
    clearQuickScheduleActive();
    updateComposerPreview();
  });
  $('#schedule-quick').addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-chip');
    if (!btn) return;
    const ts = quickScheduleTs(btn.dataset.quick);
    $('#schedule-at').value = toLocalInputValue(ts);
    for (const b of $$('#schedule-quick .quick-chip')) {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    }
    showComposerError('');
    updateComposerPreview();
  });

  $('#duration-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const c = state.composer;
    if (btn.dataset.custom) {
      c.custom = true;
    } else {
      c.custom = false;
      c.presetMs = Number(btn.dataset.ms);
    }
    renderDurationPresets();
    updateComposerPreview();
    saveComposerPrefs();
  });
  $('#custom-value').addEventListener('input', (e) => {
    state.composer.customValue = e.target.value;
    updateComposerPreview();
    saveComposerPrefs();
  });
  $('#custom-unit').addEventListener('change', (e) => {
    state.composer.customUnit = e.target.value;
    updateComposerPreview();
    saveComposerPrefs();
  });

  $('#target-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('.target-option');
    if (!btn || btn.disabled) return;
    const c = state.composer;
    c.target = btn.dataset.target;
    c.googleError = null;
    renderComposerTargets();
    renderTargetExtra();
    showComposerError('');
  });

  const extra = $('#target-extra');
  extra.addEventListener('input', (e) => {
    if (e.target.id === 'google-url') {
      const c = state.composer;
      c.googleUrl = e.target.value;
      if (c.googleResolved || c.googleError) {
        c.googleResolved = null;
        c.googleError = null;
        updateGoogleCheckResult();
      }
    }
  });
  extra.addEventListener('change', (e) => {
    if (e.target.id === 'local-doc-select') state.composer.localDocId = e.target.value;
  });
  extra.addEventListener('click', (e) => {
    if (e.target.closest('#google-check')) checkGoogleLink();
  });
  extra.addEventListener('keydown', (e) => {
    if (e.target.id === 'google-url' && e.key === 'Enter') {
      e.preventDefault();
      checkGoogleLink();
    }
  });

  for (const id of ['#opt-word', '#opt-typos', '#opt-revise']) {
    $(id).addEventListener('change', () => {
      updateComposerPreview();
      saveComposerPrefs();
    });
  }

  $('#ww-enabled').addEventListener('change', (e) => {
    $('#ww-fields').hidden = !e.target.checked;
    updateComposerPreview();
    saveComposerPrefs();
  });
  for (const id of ['#ww-start', '#ww-end', '#ww-tz']) {
    const onWwChange = () => {
      updateComposerPreview();
      saveComposerPrefs();
    };
    $(id).addEventListener('change', onWwChange);
    $(id).addEventListener('input', onWwChange);
  }
  $('#reset-setup').addEventListener('click', resetComposerSetup);
}

/* ================================== DRIPS ================================= */

function filterDrips(drips, filter) {
  if (filter === 'active') return drips.filter((d) => ACTIVE_STATUSES.includes(d.status));
  if (filter === 'completed') return drips.filter((d) => d.status === 'completed');
  if (filter === 'stopped') return drips.filter((d) => d.status === 'stopped' || d.status === 'error');
  return drips;
}

function visibleDrips() {
  const query = state.dripsSearch.trim().toLowerCase();
  const byStatus = filterDrips(state.drips, state.dripsFilter);
  if (!query) return byStatus;
  const terms = query.split(/\s+/).filter(Boolean);
  return byStatus.filter((d) => {
    const hay = `${d.title || ''} ${d.docTitle || ''} ${d.id || ''}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

function dripActionsHtml(d) {
  const id = esc(d.id);
  const parts = [`<a class="btn btn-soft btn-sm" href="#drip/${encodeURIComponent(d.id)}">View</a>`];
  if (d.status === 'running') {
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="pause" data-id="${id}">${icon('pause')} Pause</button>`);
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="stop" data-id="${id}">${icon('stop')} Stop</button>`);
  } else if (d.status === 'paused' || d.status === 'error') {
    parts.push(`<button class="btn btn-primary btn-sm" type="button" data-action="resume" data-id="${id}">${icon('play')} Resume</button>`);
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="stop" data-id="${id}">${icon('stop')} Stop</button>`);
  } else if (d.status === 'scheduled') {
    parts.push(`<button class="btn btn-primary btn-sm" type="button" data-action="start-now" data-id="${id}">${icon('play')} Start now</button>`);
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-action="stop" data-id="${id}">${icon('x')} Cancel</button>`);
  } else {
    parts.push(`<button class="btn btn-danger-ghost btn-sm" type="button" data-action="delete" data-id="${id}">${icon('trash')} Delete</button>`);
  }
  return parts.join('');
}

function dripCardHtml(d) {
  return `<article class="drip-card card ${statusClass(d)}" data-id="${esc(d.id)}">
    <div class="drip-main">
      <div class="drip-top">
        ${statusPill(d)}
        ${targetBadge(d)}
        <span class="drip-when">${d.status === 'scheduled' && d.startAt ? `starts ${esc(fmtStartAt(d.startAt))}` : `started ${esc(fmtRelative(d.createdAt, serverNow()))}`}</span>
      </div>
      <h3 class="drip-title"><a href="#drip/${encodeURIComponent(d.id)}">${esc(d.title)}</a></h3>
      <p class="drip-sub">
        <span>→ ${esc(d.docTitle)}</span><span class="sep">·</span>
        <span>${esc(fmtDuration(d.durationMs))} drip</span><span class="sep">·</span>
        <span>${esc(fmtOptionsSummary(d.options))}</span>
      </p>
      <div class="progress"><span data-field="progress"></span></div>
      <div class="drip-stats">
        <span><strong data-field="words">0</strong> / ${fmtInt(d.wordsTotal)} words</span>
        <span data-field="percent">0%</span>
        <span class="drip-timing" data-field="timing"></span>
      </div>
    </div>
    <div class="drip-actions">${dripActionsHtml(d)}</div>
  </article>`;
}

function updateDripCard(d) {
  const card = $(`#drips-list .drip-card[data-id="${CSS.escape(d.id)}"]`);
  if (!card) return;
  const pct = Math.round(Math.max(0, Math.min(1, d.progress || 0)) * 100);
  const bar = $('[data-field="progress"]', card);
  if (bar) bar.style.width = `${pct}%`;
  const words = $('[data-field="words"]', card);
  if (words) words.textContent = fmtInt(d.wordsDone);
  const percent = $('[data-field="percent"]', card);
  if (percent) percent.textContent = `${pct}%`;
  const timing = $('[data-field="timing"]', card);
  if (timing) timing.textContent = dripTiming(d, serverNow());
}

function renderDripFilters() {
  const el = $('#drip-filters');
  const defs = [
    { key: 'all', label: 'All', count: state.drips.length },
    { key: 'active', label: 'Active', count: filterDrips(state.drips, 'active').length },
    { key: 'completed', label: 'Completed', count: filterDrips(state.drips, 'completed').length },
    { key: 'stopped', label: 'Stopped', count: filterDrips(state.drips, 'stopped').length },
  ];
  el.innerHTML = defs
    .map(
      (f) =>
        `<button type="button" class="chip${state.dripsFilter === f.key ? ' is-active' : ''}" data-filter="${f.key}" aria-pressed="${state.dripsFilter === f.key}">${f.label} <span class="chip-count">${f.count}</span></button>`,
    )
    .join('');
}

function renderDripsList() {
  renderDripFilters();
  const list = $('#drips-list');
  const filtered = visibleDrips();
  const query = state.dripsSearch.trim();
  const sig =
    filtered.map((d) => `${d.id}:${d.status}:${d.waiting ? 1 : 0}:${d.title}:${d.docTitle}:${d.targetType}:${d.targetUrl || ''}:${d.wordsTotal}:${d.durationMs}:${d.startAt || ''}`).join('|') +
    `#${state.dripsFilter}#${query}#${state.drips.length}`;
  if (sig !== state.dripsSignature) {
    state.dripsSignature = sig;
    if (!filtered.length) {
      if (!state.drips.length) {
        list.innerHTML = `<div class="card empty-state">
          ${icon('droplet')}
          <strong>No drips yet</strong>
          <p>Paste a draft in the composer and OpenDrip will type it in — a word at a time or in natural bursts.</p>
          <a class="btn btn-primary" href="#composer" style="margin-top:8px">${icon('plus')} Start your first drip</a>
        </div>`;
      } else if (query) {
        list.innerHTML = `<div class="card empty-state">
          ${icon('search')}
          <strong>No drips match “${esc(query)}”</strong>
          <p>Try a different word, or clear the search to see all drips again.</p>
          <button class="btn btn-ghost btn-sm" type="button" data-clear-search style="margin-top:6px">Clear search</button>
        </div>`;
      } else {
        list.innerHTML = `<div class="card empty-state">
          ${icon('inbox')}
          <strong>Nothing here</strong>
          <p>No drips match this filter right now.</p>
        </div>`;
      }
      return;
    }
    list.innerHTML = filtered.map(dripCardHtml).join('');
  }
  for (const d of filtered) updateDripCard(d);
}

async function enterDrips() {
  state.dripsSignature = '';
  const searchEl = $('#drip-search');
  if (searchEl && searchEl.value !== state.dripsSearch) searchEl.value = state.dripsSearch;
  if (!state.drips.length && state.dripsLoadedAt === 0) {
    $('#drips-list').innerHTML = `<div class="detail-loading"><span class="spinner"></span>Loading drips…</div>`;
  } else {
    renderDripsList();
  }
  await refreshDrips();
}

async function dripAction(action, id, btn) {
  const d = state.dripMap.get(id) || state.drips.find((x) => x.id === id);
  if (!d) return null;
  if (btn) btn.disabled = true;
  try {
    if (action === 'stop') {
      const scheduled = d.status === 'scheduled';
      const ok = await confirmDialog({
        title: scheduled ? 'Cancel this scheduled drip?' : 'Stop this drip?',
        message: scheduled
          ? 'It will not start automatically. Nothing has been written to the document yet.'
          : 'Whatever text has landed so far stays in the document. A stopped drip cannot be resumed.',
        confirmLabel: scheduled ? 'Cancel drip' : 'Stop drip',
        danger: true,
      });
      if (!ok) return null;
    }
    if (action === 'finish') {
      const ok = await confirmDialog({
        title: 'Finish this drip now?',
        message: 'All remaining text will be written immediately. The final document is exactly your draft.',
        confirmLabel: 'Finish now',
      });
      if (!ok) return null;
    }
    if (action === 'delete') {
      const ok = await confirmDialog({
        title: 'Delete this drip?',
        message: 'This removes the drip and its version history. The document it wrote to is not deleted.',
        confirmLabel: 'Delete drip',
        danger: true,
      });
      if (!ok) return null;
    }
    if (action === 'delete') {
      await api(`/api/drips/${encodeURIComponent(id)}`, { method: 'DELETE' });
      removeDrip(id);
      state.dripsSignature = '';
      toast('Drip deleted.');
      if (state.route.name === 'detail' && state.route.id === id) navigate('#drips');
      else if (state.route.name === 'drips') renderDripsList();
      return null;
    }
    const data = await api(`/api/drips/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    upsertDrip(data.drip);
    state.dripsSignature = '';
    let msg = 'Drip stopped.';
    if (action === 'pause') msg = 'Drip paused.';
    else if (action === 'resume') msg = 'Drip resumed.';
    else if (action === 'start-now') msg = 'Drip started.';
    else if (action === 'finish') msg = 'Drip finished — the document now holds your full draft.';
    else if (action === 'stop' && d.status === 'scheduled') msg = 'Scheduled drip cancelled.';
    toast(msg);
    if (state.route.name === 'drips') renderDripsList();
    return data.drip;
  } catch (err) {
    toast(err.message, 'error');
    return null;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindDrips() {
  $('#drip-filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.dripsFilter = btn.dataset.filter;
    renderDripsList();
  });
  $('#drip-search').addEventListener('input', (e) => {
    state.dripsSearch = e.target.value;
    renderDripsList();
  });
  $('#drips-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-search]')) {
      state.dripsSearch = '';
      const searchEl = $('#drip-search');
      if (searchEl) {
        searchEl.value = '';
        searchEl.focus();
      }
      renderDripsList();
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    dripAction(btn.dataset.action, btn.dataset.id, btn);
  });
}

/* ============================== DRIP DETAIL =============================== */

function stopDetailPlayback(d) {
  const det = d || state.detail;
  if (!det) return;
  if (det.playTimer) clearTimeout(det.playTimer);
  det.playTimer = null;
  det.playing = false;
}

function closeDetail() {
  const d = state.detail;
  if (d) {
    stopDetailPlayback(d);
    if (d.pollTimer) clearTimeout(d.pollTimer);
  }
  state.detail = null;
}

function scheduleDetailPoll(delayMs) {
  const d = state.detail;
  if (!d) return;
  if (d.pollTimer) clearTimeout(d.pollTimer);
  const status = d.drip?.status;
  let delay = status === 'running' ? 850 : status === 'paused' || status === 'error' || status === 'scheduled' ? 2500 : null;
  if (delay == null) return;
  if (document.hidden) delay = 5000;
  if (delayMs != null) delay = delayMs;
  d.pollTimer = setTimeout(async () => {
    if (state.detail !== d) return;
    try {
      await fetchDetail(false);
    } catch (err) {
      if (err.status === 404) {
        showMissing();
        return;
      }
    }
    if (state.detail === d) scheduleDetailPoll();
  }, delay);
}

async function pollDetailNow() {
  const d = state.detail;
  if (!d || !d.loaded) return;
  try {
    await fetchDetail(false);
  } catch (err) {
    if (err.status === 404) {
      showMissing();
      return;
    }
    toast(err.message, 'error');
  }
  if (state.detail === d) scheduleDetailPoll();
}

function showMissing() {
  closeDetail();
  for (const [name, id] of Object.entries(VIEW_IDS)) {
    const el = document.getElementById(id);
    if (el) el.hidden = name !== 'missing';
  }
}

async function enterDetail(id, initialStep = null) {
  closeDetail();
  const d = {
    id,
    drip: null,
    baseContent: '',
    text: '',
    events: [],
    timeline: [],
    liveContent: '',
    cursor: 0,
    loaded: false,
    scrubIndex: null,
    playing: false,
    playTimer: null,
    autoScroll: true,
    pollTimer: null,
    polling: false,
    flashKey: null,
    flashRange: null,
    actionsSig: '',
    lastTimelineSig: '',
  };
  state.detail = d;

  $('#detail-grid').hidden = true;
  $('#detail-head').innerHTML = '';
  $('#detail-actions').innerHTML = '';
  $('#detail-banners').innerHTML = `<div class="detail-loading"><span class="spinner"></span>Loading drip…</div>`;

  try {
    await fetchDetail(true);
  } catch (err) {
    if (state.detail !== d) return;
    if (err.status === 404) {
      showMissing();
      return;
    }
    $('#detail-banners').innerHTML = `<div class="notice notice-danger">${icon('alert')}<div>Could not load this drip: ${esc(err.message)}</div></div>`;
    return;
  }
  if (state.detail !== d) return;

  renderDetailAll(d);
  if (initialStep != null && Number.isFinite(initialStep) && initialStep >= 0) {
    setScrub(Math.min(Math.round(initialStep), d.timeline.length));
  }
  scheduleDetailPoll();
}

function applyDetailEvents(d, newEvents) {
  const baseLen = d.baseContent.length;
  for (const ev of newEvents) {
    if (ev.op) {
      d.liveContent = applyOpToContent(d.liveContent, baseLen, ev.op);
      if (ev.op.op === 'insert') {
        const start = Math.max(0, Math.min(d.liveContent.length, baseLen + ev.op.at));
        d.flashRange = { start, end: start + ev.op.text.length };
      } else {
        d.flashRange = null;
      }
      d.flashKey = ev.id;
    }
    d.events.push(ev);
    d.cursor = Math.max(d.cursor, ev.id);
  }
  d.timeline = buildTimeline(d.events, d.baseContent);
  if (d.scrubIndex != null) d.scrubIndex = Math.min(d.scrubIndex, d.timeline.length);
}

async function fetchDetail(initial) {
  const d = state.detail;
  if (!d) return;
  if (initial) {
    const data = await api(`/api/drips/${encodeURIComponent(d.id)}`);
    if (state.detail !== d) return;
    applyClock(data.serverNow);
    d.drip = data.drip;
    d.baseContent = data.baseContent || '';
    d.text = data.text || '';
    d.events = [];
    d.cursor = 0;
    d.liveContent = d.baseContent;
    d.timeline = [];
    applyDetailEvents(d, data.events || []);
    d.loaded = true;
    upsertDrip(data.drip);
    return;
  }
  if (!d.loaded || d.polling) return;
  d.polling = true;
  try {
    const data = await api(`/api/drips/${encodeURIComponent(d.id)}?after=${d.cursor}`);
    if (state.detail !== d) return;
    applyClock(data.serverNow);
    d.drip = data.drip;
    upsertDrip(data.drip);
    if (data.events?.length) {
      applyDetailEvents(d, data.events);
      renderTimeline(d);
      if (d.scrubIndex == null) renderPaper(d);
      renderDetailMeta(d);
    }
    renderDetailDynamic(d);
  } finally {
    d.polling = false;
  }
}

/* ---- detail rendering ---- */

function detailHeaderHtml(drip) {
  const isGoogle = drip.targetType === 'google';
  const docLink = isGoogle && drip.targetUrl
    ? `<a href="${esc(drip.targetUrl)}" target="_blank" rel="noopener">${esc(drip.docTitle)}</a>`
    : `<button type="button" class="link-btn" data-daction="open-doc">${esc(drip.docTitle)}</button>`;
  return `<div class="detail-head-top">${statusPill(drip)}${targetBadge(drip)}</div>
    <h1 class="detail-title">${esc(drip.title)}</h1>
    <p class="detail-sub">
      <span>→ ${docLink}</span><span class="sep">·</span>
      <span>${esc(fmtDuration(drip.durationMs))} drip</span><span class="sep">·</span>
      <span>${esc(fmtOptionsSummary(drip.options))}</span><span class="sep">·</span>
      <span>${drip.status === 'scheduled' ? `starts ${esc(fmtDateTime(drip.startAt || drip.startedAt))}` : `started ${esc(fmtDateTime(drip.startedAt || drip.createdAt))}`}</span>
    </p>`;
}

function detailActionsSig(drip) {
  return `${drip.status}|${drip.targetType}|${drip.targetUrl || ''}|${drip.targetDocId}`;
}

function detailActionsHtml(drip) {
  const parts = [];
  if (drip.status === 'running') {
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="pause">${icon('pause')} Pause</button>`);
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="finish">${icon('check')} Finish now</button>`);
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="stop">${icon('stop')} Stop</button>`);
  } else if (drip.status === 'paused' || drip.status === 'error') {
    parts.push(`<button class="btn btn-primary btn-sm" type="button" data-daction="resume">${icon('play')} Resume</button>`);
    if (drip.status === 'paused') {
      parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="finish">${icon('check')} Finish now</button>`);
    }
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="stop">${icon('stop')} Stop</button>`);
  } else if (drip.status === 'scheduled') {
    parts.push(`<button class="btn btn-primary btn-sm" type="button" data-daction="start-now">${icon('play')} Start now</button>`);
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="stop">${icon('x')} Cancel</button>`);
  } else {
    parts.push(`<button class="btn btn-danger-ghost btn-sm" type="button" data-daction="delete">${icon('trash')} Delete</button>`);
  }
  if (drip.targetType === 'local' && drip.targetDocId) {
    parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="open-doc">${icon('file')} View document</button>`);
  }
  if (drip.targetType === 'google' && drip.targetUrl) {
    parts.push(`<a class="btn btn-ghost btn-sm" href="${esc(drip.targetUrl)}" target="_blank" rel="noopener">${icon('external')} Open in Google Docs</a>`);
  }
  parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="redrip" title="Load this draft and its settings into the composer">${icon('refresh')} Re-drip</button>`);
  parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="copy-draft" title="Copy the original draft to your clipboard">${icon('copy')} Copy draft</button>`);
  parts.push(`<button class="btn btn-ghost btn-sm" type="button" data-daction="export-draft" title="Download the original draft as a .txt file">${icon('download')} Export .txt</button>`);
  return parts.join('');
}

function detailBannersHtml(d) {
  const drip = d.drip;
  const out = [];
  if (drip.status === 'scheduled') {
    out.push(`<div class="notice notice-info">${icon('clock')}<div><strong>Scheduled for ${esc(fmtDateTime(drip.startAt || drip.startedAt))}.</strong> Writing will begin automatically — or press <strong>Start now</strong> to begin immediately, or <strong>Cancel</strong> to stop it.</div></div>`);
  }
  if (drip.status === 'error') {
    out.push(`<div class="notice notice-danger">${icon('alert')}<div><strong>Stopped with an error.</strong> ${esc(drip.error || 'Unknown error')} — press <strong>Resume</strong> to pick up right where it left off.</div></div>`);
  }
  if (drip.status === 'running' && drip.waiting && drip.workWindow) {
    const ww = drip.workWindow;
    out.push(`<div class="notice notice-warn">${icon('moon')}<div><strong>Outside your work window.</strong> Writing is on hold until ${esc(fmtDateTime(drip.nextWindowAt))} — the window is ${esc(ww.start)}–${esc(ww.end)} (${esc(ww.tz)}), and only those hours count toward the drip.</div></div>`);
  }
  if (drip.status === 'paused') {
    out.push(`<div class="notice notice-info">${icon('pause')}<div><strong>Paused.</strong> The drip picks up exactly where it left off when you resume.</div></div>`);
  }
  const warnings = d.events.filter((e) => e.type === 'warning');
  if (warnings.length) {
    out.push(`<div class="notice notice-warn">${icon('alert')}<div>${esc(warnings[warnings.length - 1].label)}</div></div>`);
  }
  if (drip.status === 'completed' && !warnings.length) {
    out.push(`<div class="notice notice-ok">${icon('check')}<div><strong>Completed.</strong> ${esc(drip.docTitle)} now contains your full draft — ${plural(drip.wordsTotal, 'word', 'words')}, exactly as you pasted it.</div></div>`);
  }
  return out.join('');
}

function detailStatsHtml(drip) {
  const pct = Math.round(Math.max(0, Math.min(1, drip.progress || 0)) * 100);
  let t4Label = 'Finishes';
  let t4Main = '—';
  let t4Sub = '';
  if (drip.status === 'completed') {
    t4Label = 'Finished';
    t4Main = fmtClock(drip.completedAt);
    t4Sub = fmtDateShort(drip.completedAt);
  } else if (drip.status === 'stopped') {
    t4Label = 'Stopped';
    t4Main = fmtClock(drip.completedAt);
    t4Sub = fmtDateShort(drip.completedAt);
  } else if (drip.status === 'error') {
    t4Label = 'Stopped';
    t4Main = 'Error';
    t4Sub = 'Resume to continue';
  } else if (drip.status === 'paused') {
    t4Label = 'On hold';
    t4Main = fmtDuration(Math.max(0, drip.durationMs - drip.activeMs));
    t4Sub = 'remaining when resumed';
  } else if (drip.status === 'scheduled') {
    t4Label = 'Starts';
    t4Main = drip.startAt ? fmtClock(drip.startAt) : '—';
    t4Sub = drip.startAt ? fmtDateShort(drip.startAt) : 'scheduled';
  } else if (drip.waiting) {
    t4Label = 'Resumes';
    t4Main = fmtClock(drip.nextWindowAt);
    t4Sub = fmtDateShort(drip.nextWindowAt);
  } else if (drip.endsAt) {
    t4Label = 'Finishes';
    t4Main = fmtClock(drip.endsAt);
    const left = drip.endsAt - serverNow();
    t4Sub = left <= 1000 ? 'any second now' : `~${fmtCountdown(left)} left`;
  }
  return `<div class="stat-tile"><span class="label">Words</span><strong>${fmtInt(drip.wordsDone)}</strong><small>of ${fmtInt(drip.wordsTotal)} words</small></div>
    <div class="stat-tile"><span class="label">Progress</span><strong>${pct}%</strong><small>${esc(fmtDuration(drip.activeMs))} of ${esc(fmtDuration(drip.durationMs))} active</small></div>
    <div class="stat-tile"><span class="label">Pace</span><strong>${esc(fmtPace(drip.wordsTotal, drip.durationMs))}</strong><small>${drip.options?.wordByWord ? 'word by word' : 'natural chunks'}</small></div>
    <div class="stat-tile"><span class="label">${t4Label}</span><strong>${esc(t4Main)}</strong><small>${esc(t4Sub)}</small></div>`;
}

function detailMetaHtml(drip) {
  const isGoogle = drip.targetType === 'google';
  const target = isGoogle
    ? drip.targetUrl
      ? `<a href="${esc(drip.targetUrl)}" target="_blank" rel="noopener">Google Docs ↗</a>`
      : 'Google Docs'
    : 'Local document';
  let endLabel = 'Est. finish';
  let endValue = drip.endsAt ? fmtDateTime(drip.endsAt) : '—';
  if (drip.status === 'completed') {
    endLabel = 'Completed';
    endValue = fmtDateTime(drip.completedAt);
  } else if (drip.status === 'stopped') {
    endLabel = 'Stopped';
    endValue = fmtDateTime(drip.completedAt);
  } else if (drip.status === 'paused') {
    endLabel = 'Est. finish';
    endValue = 'On hold';
  } else if (drip.status === 'scheduled') {
    endLabel = 'Est. finish';
    endValue = drip.endsAt ? fmtDateTime(drip.endsAt) : '—';
  } else if (drip.waiting && drip.nextWindowAt) {
    endLabel = 'Resumes';
    endValue = fmtDateTime(drip.nextWindowAt);
  }
  const startRow = drip.status === 'scheduled'
    ? ['Starts', esc(fmtDateTime(drip.startAt || drip.startedAt))]
    : ['Started', esc(fmtDateTime(drip.startedAt))];
  const rows = [
    ['Document', esc(drip.docTitle)],
    ['Target', target],
    ['Duration', `${esc(fmtDuration(drip.durationMs))} active`],
    ['Rhythm', esc(fmtOptionsSummary(drip.options))],
    ['Work window', esc(fmtWorkWindow(drip.workWindow))],
    startRow,
    [endLabel, esc(endValue)],
  ];
  return `<span class="label">Details</span>
    <dl class="detail-list">${rows.map(([k, v]) => `<div class="detail-row"><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <div class="detail-id">Drip ID · ${esc(drip.id)}</div>`;
}

function renderDetailHeader(d) {
  const drip = d.drip;
  $('#detail-head').innerHTML = detailHeaderHtml(drip);
  const sig = detailActionsSig(drip);
  if (sig !== d.actionsSig) {
    d.actionsSig = sig;
    $('#detail-actions').innerHTML = detailActionsHtml(drip);
  }
  const isGoogle = drip.targetType === 'google';
  $('#paper-doc-icon').className = `paper-doc-icon${isGoogle ? ' is-google' : ' is-local'}`;
  $('#paper-doc-icon').innerHTML = isGoogle
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" fill="#1a73e8"/><path d="M14 2v5h5" fill="#a8c7fa"/><path d="M8 12h8M8 15.5h8M8 19h5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>`
    : icon('file');
  $('#paper-title').textContent = drip.docTitle || drip.title;
}

function renderDetailDynamic(d) {
  const drip = d.drip;
  if (!drip) return;
  renderDetailHeader(d);
  $('#detail-banners').innerHTML = detailBannersHtml(d);
  $('#detail-stats').innerHTML = detailStatsHtml(drip);
  renderDetailMeta(d);
  updateTimelapseUi(d);
  const card = $('.paper-card');
  if (card) card.dataset.status = drip.status;
}

function renderDetailMeta(d) {
  $('#detail-meta').innerHTML = detailMetaHtml(d.drip);
}

function paintPaper(el, text, { caret = false, flash = null } = {}) {
  el.textContent = '';
  const frag = document.createDocumentFragment();
  let marked = false;
  if (flash && flash.end > flash.start) {
    const s = Math.max(0, Math.min(text.length, flash.start));
    const e = Math.max(s, Math.min(text.length, flash.end));
    if (e > s) {
      frag.append(document.createTextNode(text.slice(0, s)));
      const mark = document.createElement('mark');
      mark.className = 'op-mark';
      mark.textContent = text.slice(s, e);
      frag.append(mark);
      frag.append(document.createTextNode(text.slice(e)));
      marked = true;
    }
  }
  if (!marked) frag.append(document.createTextNode(text));
  if (caret) {
    const c = document.createElement('span');
    c.className = `caret${caret === 'paused' ? ' is-paused' : ''}`;
    c.setAttribute('aria-hidden', 'true');
    frag.append(c);
  }
  el.append(frag);
}

function renderPaper(d) {
  const drip = d.drip;
  if (!drip) return;
  const scrollEl = $('#paper-scroll');
  const el = $('#paper-content');
  const live = d.scrubIndex == null;
  const wasNearBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 90;

  let content;
  let caret = false;
  let flash = null;

  if (live) {
    content = d.liveContent;
    if (drip.status === 'running') caret = drip.waiting ? 'paused' : 'live';
    else if (drip.status === 'paused' || drip.status === 'error') caret = 'paused';
    if (d.flashKey != null && d.flashRange) {
      let lastOp = null;
      for (let i = d.events.length - 1; i >= 0; i--) {
        if (d.events[i].op) {
          lastOp = d.events[i];
          break;
        }
      }
      if (lastOp && lastOp.id === d.flashKey && serverNow() - lastOp.ts < 3500) flash = d.flashRange;
    }
  } else if (d.scrubIndex === 0) {
    content = d.baseContent;
  } else {
    const entry = d.timeline[d.scrubIndex - 1];
    content = entry ? applyReplay(d.baseContent, d.events, entry.lastEventId) : d.liveContent;
  }

  paintPaper(el, content, { caret, flash });

  if (live) {
    if (d.autoScroll && wasNearBottom) scrollEl.scrollTop = scrollEl.scrollHeight;
  } else {
    scrollEl.scrollTop = 0;
  }
}

function timelineItemHtml(entry, index, activeIndex) {
  const detail = entry.detail ? `<div class="tl-detail">${esc(entry.detail)}</div>` : '';
  return `<li class="tl-item k-${entry.kind}${index === activeIndex ? ' is-active' : ''}" data-index="${index}" role="button" tabindex="0" aria-label="${esc(`${fmtClock(entry.ts)} — ${entry.label}${entry.detail ? `, ${entry.detail}` : ''}`)}">
    <span class="tl-time">${esc(fmtClock(entry.ts))}</span>
    <span class="tl-dot k-${entry.kind}"></span>
    <div class="tl-body"><div class="tl-label">${esc(entry.label)}</div>${detail}</div>
  </li>`;
}

function renderTimeline(d) {
  const drip = d.drip;
  const tl = $('#timeline');
  const countEl = $('#timeline-count');
  const entries = d.timeline;
  const activeIndex = d.scrubIndex == null ? -1 : d.scrubIndex - 1;
  const sig = `${entries.map((e) => `${e.lastEventId}:${e.kind}:${e.ts}:${e.label}:${e.detail || ''}`).join('|')}#${activeIndex}#${drip.status}`;
  if (sig === d.lastTimelineSig) return;

  const wasNearBottom = tl.scrollHeight - tl.scrollTop - tl.clientHeight < 48;
  d.lastTimelineSig = sig;

  countEl.textContent = entries.length ? plural(entries.length, 'entry', 'entries') : 'No activity yet';

  if (!entries.length) {
    const waiting = drip.status === 'running';
    let empty = '<span>Nothing has landed yet.</span>';
    if (waiting) empty = '<span class="spinner"></span><span>Waiting for the first words to land…</span>';
    else if (drip.status === 'scheduled') empty = `<span>Scheduled for ${esc(fmtDateTime(drip.startAt || drip.startedAt))} — nothing has landed yet.</span>`;
    tl.innerHTML = `<li class="timeline-empty">${empty}</li>`;
    return;
  }

  tl.innerHTML = entries.map((e, i) => timelineItemHtml(e, i, activeIndex)).join('');

  if (d.scrubIndex == null) {
    if (wasNearBottom) tl.scrollTop = tl.scrollHeight;
  } else {
    const active = tl.querySelector('.tl-item.is-active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }
}

function updateTimelapseUi(d) {
  const drip = d.drip;
  if (!drip) return;
  const max = d.timeline.length;
  const slider = $('#tl-slider');
  slider.max = String(max);
  slider.value = String(d.scrubIndex == null ? max : Math.min(d.scrubIndex, max));
  slider.disabled = max === 0;

  const live = d.scrubIndex == null;
  const pos = $('#tl-pos');
  if (live) {
    pos.textContent = 'Live';
  } else if (d.scrubIndex === 0) {
    pos.textContent = 'Before start';
  } else {
    const entry = d.timeline[d.scrubIndex - 1];
    pos.textContent = entry ? `${d.scrubIndex} / ${max} · ${fmtClock(entry.ts)}` : `${d.scrubIndex} / ${max}`;
  }
  $('#viewing-badge').hidden = live;
  $('#tl-live').disabled = live;
  $('#timeline-live').disabled = live;
  $('#tl-play').classList.toggle('is-playing', d.playing);
  $('#tl-play').setAttribute('aria-label', d.playing ? 'Pause timelapse' : 'Play timelapse');
  $('#tl-play').title = d.playing ? 'Pause timelapse' : 'Play timelapse';

  let sub;
  if (!live) {
    const entry = d.scrubIndex === 0 ? null : d.timeline[d.scrubIndex - 1];
    sub = entry ? `History · ${fmtDateTime(entry.ts)}` : 'History · before the drip started';
  } else if (drip.status === 'completed') {
    sub = `${drip.targetType === 'google' ? 'Google Docs' : 'Local document'} · Final document`;
  } else if (drip.status === 'stopped') {
    sub = `${drip.targetType === 'google' ? 'Google Docs' : 'Local document'} · Stopped`;
  } else if (drip.status === 'error') {
    sub = `${drip.targetType === 'google' ? 'Google Docs' : 'Local document'} · Stopped with an error`;
  } else if (drip.status === 'paused') {
    sub = `${drip.targetType === 'google' ? 'Google Docs' : 'Local document'} · Paused`;
  } else if (drip.status === 'scheduled') {
    sub = `${drip.targetType === 'google' ? 'Google Docs' : 'Local document'} · Scheduled`;
  } else {
    sub = `${drip.targetType === 'google' ? 'Google Docs' : 'Local document'} · Live preview`;
  }
  $('#paper-sub').textContent = sub;
}

function renderDetailAll(d) {
  d.actionsSig = '';
  d.lastTimelineSig = '';
  renderDetailHeader(d);
  $('#detail-banners').innerHTML = detailBannersHtml(d);
  $('#detail-stats').innerHTML = detailStatsHtml(d.drip);
  renderDetailMeta(d);
  renderTimeline(d);
  renderPaper(d);
  updateTimelapseUi(d);
  $('#detail-grid').hidden = false;
}

/* ---- timelapse & scrubbing ---- */

function renderScrubState(d) {
  if (state.route.name === 'detail' && state.route.id === d.id) {
    const want = scrubHashFor(d);
    if (location.hash !== want) history.replaceState(null, '', want);
  }
  renderPaper(d);
  updateTimelapseUi(d);
  renderTimeline(d);
}

function scrubHashFor(d) {
  const base = `#drip/${encodeURIComponent(d.id)}`;
  return d.scrubIndex == null ? base : `${base}/step/${d.scrubIndex}`;
}

function setScrub(index, { fromPlayback = false } = {}) {
  const d = state.detail;
  if (!d || !d.loaded) return;
  if (!fromPlayback) stopDetailPlayback(d);
  const max = d.timeline.length;
  const clamped = Math.max(0, Math.min(max, Math.round(index)));
  d.scrubIndex = clamped >= max ? null : clamped;
  renderScrubState(d);
}

function playStep() {
  const d = state.detail;
  if (!d || !d.playing) return;
  const max = d.timeline.length;
  const current = d.scrubIndex == null ? max : d.scrubIndex;
  if (current >= max) {
    stopDetailPlayback(d);
    d.scrubIndex = null;
    renderScrubState(d);
    return;
  }
  const next = current + 1;
  d.scrubIndex = next >= max ? null : next;
  renderScrubState(d);
  if (next >= max) {
    stopDetailPlayback(d);
    renderScrubState(d);
    return;
  }
  d.playTimer = setTimeout(playStep, 620);
}

function togglePlayback() {
  const d = state.detail;
  if (!d || !d.loaded) return;
  if (d.playing) {
    stopDetailPlayback(d);
    updateTimelapseUi(d);
    return;
  }
  if (!d.timeline.length) return;
  const max = d.timeline.length;
  if (d.scrubIndex == null || d.scrubIndex >= max) d.scrubIndex = 0;
  d.playing = true;
  renderScrubState(d);
  d.playTimer = setTimeout(playStep, 380);
}

function bindDetail() {
  $('#detail-actions').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-daction]');
    if (!btn || !state.detail) return;
    await onDetailAction(btn.dataset.daction, btn);
  });
  $('#detail-head').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-daction="open-doc"]');
    if (btn && state.detail?.drip) openDocPreview(state.detail.drip.targetDocId);
  });
  $('#detail-meta').addEventListener('click', (e) => {
    if (e.target.closest('[data-daction="open-doc"]') && state.detail?.drip) openDocPreview(state.detail.drip.targetDocId);
  });

  const slider = $('#tl-slider');
  slider.addEventListener('input', () => {
    setScrub(Number(slider.value));
  });
  $('#tl-live').addEventListener('click', () => {
    const d = state.detail;
    if (!d) return;
    setScrub(d.timeline.length);
  });
  $('#timeline-live').addEventListener('click', () => {
    const d = state.detail;
    if (!d) return;
    setScrub(d.timeline.length);
  });
  $('#tl-play').addEventListener('click', togglePlayback);

  const tl = $('#timeline');
  const activate = (target) => {
    const item = target.closest('.tl-item');
    if (!item) return;
    setScrub(Number(item.dataset.index) + 1);
  };
  tl.addEventListener('click', (e) => activate(e.target));
  tl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate(e.target);
    }
  });

  const scrollEl = $('#paper-scroll');
  scrollEl.addEventListener('scroll', () => {
    const d = state.detail;
    if (!d) return;
    d.autoScroll = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 90;
  });
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function redripFromDetail(d) {
  const drip = d.drip;
  const target = drip.targetType === 'google' && googleReady() ? 'google-new' : 'local-new';
  const prev = draftSnapshot();
  prefillComposer({
    title: drip.title,
    text: d.text || '',
    durationMs: drip.durationMs,
    options: drip.options,
    workWindow: drip.workWindow,
    target,
  });
  navigate('#composer');
  const changed = prev.text !== $('#draft-input').value || prev.title !== $('#title-input').value;
  if (changed) undoToast('Draft loaded into the composer — adjust anything and start again.', prev);
  else toast('Draft loaded into the composer — adjust anything and start again.', 'success');
}

async function onDetailAction(action, btn) {
  const d = state.detail;
  if (!d) return;
  if (action === 'open-doc') {
    openDocPreview(d.drip.targetDocId);
    return;
  }
  if (action === 'redrip') {
    redripFromDetail(d);
    return;
  }
  if (action === 'copy-draft') {
    const ok = await copyText(d.text || '');
    toast(ok ? 'Draft copied to your clipboard.' : 'Could not copy the draft — select and copy it from the document instead.', ok ? 'success' : 'error');
    return;
  }
  if (action === 'export-draft') {
    const base = String(d.drip.title || 'draft')
      .trim()
      .replace(/[^\w\- ]+/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'draft';
    downloadTextFile(`${base}.txt`, d.text || '');
    toast('Draft exported as a .txt file.', 'success');
    return;
  }
  if (['pause', 'resume', 'stop', 'delete', 'start-now', 'finish'].includes(action)) {
    const updated = await dripAction(action, d.id, btn);
    if (updated && state.detail === d) {
      d.drip = updated;
      renderDetailDynamic(d);
      renderTimeline(d);
      renderPaper(d);
      await pollDetailNow();
    }
  }
}

/* ================================ DOCUMENTS =============================== */

function docsSignatureOf(docs) {
  return docs.map((d) => `${d.id}:${d.title}`).join('|');
}

function foldSearch(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

function visibleDocs() {
  const q = foldSearch(state.docsSearch.trim());
  if (!q) return state.docs;
  return state.docs.filter((d) => foldSearch(`${d.title}\n${d.content || ''}`).includes(q));
}

function renderDocsList() {
  const list = $('#docs-list');
  const all = state.docs;
  const docs = visibleDocs();
  const q = state.docsSearch.trim();
  const sig = `${docsSignatureOf(docs)}#${q}#${all.length}`;
  if (sig !== state.docsSignature) {
    state.docsSignature = sig;
    if (!all.length) {
      list.innerHTML = `<div class="card empty-state docs-empty">
        ${icon('inbox')}
        <strong>No documents yet</strong>
        <p>Local documents are created automatically when a drip targets a new local doc. You can also make a blank one.</p>
        <a class="btn btn-primary" href="#composer" style="margin-top:8px">${icon('plus')} Compose a drip</a>
      </div>`;
      return;
    }
    if (!docs.length) {
      list.innerHTML = `<div class="card empty-state docs-empty">
        ${icon('search')}
        <strong>No documents match “${esc(q)}”</strong>
        <p>Try a different title or phrase, or clear the search to see every document.</p>
        <button type="button" class="btn btn-ghost" data-clear-doc-search style="margin-top:8px">Clear search</button>
      </div>`;
      return;
    }
    list.innerHTML = docs
      .map(
        (d) => `<article class="doc-card card" data-id="${esc(d.id)}">
          <div class="doc-card-head">
            <span class="doc-icon">${icon('file')}</span>
            <div style="min-width:0">
              <h3 class="doc-title" title="${esc(d.title)}">${esc(d.title)}</h3>
              <p class="doc-meta" data-doc-meta></p>
            </div>
          </div>
          <p class="doc-snippet" data-doc-snippet></p>
          <div class="doc-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-doc-action="open" data-id="${esc(d.id)}">${icon('file')} Open</button>
            <a class="btn btn-ghost btn-sm" href="/api/docs/${encodeURIComponent(d.id)}/export" download>${icon('download')} Export</a>
            <span class="spacer"></span>
            <button class="btn btn-danger-ghost btn-sm" type="button" data-doc-action="delete" data-id="${esc(d.id)}">${icon('trash')} Delete</button>
          </div>
        </article>`,
      )
      .join('');
  }
  for (const d of docs) {
    const card = $(`#docs-list .doc-card[data-id="${CSS.escape(d.id)}"]`);
    if (!card) continue;
    const meta = $('[data-doc-meta]', card);
    if (meta) meta.textContent = `${plural(d.words, 'word', 'words')} · updated ${fmtRelative(d.updatedAt, serverNow())}`;
    const snippet = $('[data-doc-snippet]', card);
    if (snippet) {
      const empty = !d.content.trim();
      snippet.classList.toggle('is-empty', empty);
      snippet.textContent = empty ? 'Empty document — waiting for a drip.' : truncate(d.content, 240);
    }
  }
}

async function enterDocuments() {
  const searchEl = $('#doc-search');
  if (searchEl && searchEl.value) searchEl.value = '';
  state.docsSearch = '';
  state.docsSignature = null;
  renderDocsList();
  try {
    await loadDocs();
    renderDocsList();
  } catch (err) {
    $('#docs-list').innerHTML = `<div class="notice notice-danger" style="grid-column:1/-1">${icon('alert')}<div>${esc(err.message)}</div></div>`;
  }
}

async function refreshDocsLive() {
  try {
    const before = docsSignatureOf(state.docs);
    const beforeSig = state.docs.map((d) => `${d.id}:${d.words}:${d.updatedAt}:${d.content.length}`).join('|');
    await loadDocs();
    const afterSig = state.docs.map((d) => `${d.id}:${d.words}:${d.updatedAt}:${d.content.length}`).join('|');
    if (before !== docsSignatureOf(state.docs) || beforeSig !== afterSig) renderDocsList();
  } catch {
    /* ignore transient errors */
  }
}

function openDocPreview(id) {
  if (!id) return;
  const dlg = $('#doc-dialog');
  const titleEl = $('#doc-dialog-title');
  const subEl = $('#doc-dialog-sub');
  const contentEl = $('#doc-dialog-content');
  const exportEl = $('#doc-dialog-export');
  state.dialogDocId = id;
  titleEl.textContent = 'Loading…';
  subEl.textContent = '';
  contentEl.innerHTML = '<span class="paper-empty">Loading document…</span>';
  exportEl.href = `/api/docs/${encodeURIComponent(id)}/export`;
  state.dialogDoc = null;
  if (!dlg.open) dlg.showModal();
  api(`/api/docs/${encodeURIComponent(id)}`)
    .then(({ doc }) => {
      if (state.dialogDocId !== id) return;
      state.dialogDoc = doc;
      titleEl.textContent = doc.title;
      subEl.textContent = `${plural(doc.words, 'word', 'words')} · updated ${fmtDateTime(doc.updatedAt)}`;
      exportEl.href = `/api/docs/${encodeURIComponent(doc.id)}/export`;
      if (doc.content) {
        contentEl.textContent = doc.content;
      } else {
        contentEl.innerHTML = '<span class="paper-empty">This document is empty. Start a drip into it and the words will appear here.</span>';
      }
    })
    .catch((err) => {
      if (state.dialogDocId !== id) return;
      titleEl.textContent = 'Document';
      contentEl.innerHTML = '';
      const notice = document.createElement('div');
      notice.className = 'notice notice-danger';
      notice.textContent = err.message;
      contentEl.append(notice);
    });
}

function openRenameDialog(id) {
  const doc = state.docs.find((d) => d.id === id) || (state.dialogDoc?.id === id ? state.dialogDoc : null);
  if (!doc) {
    toast('This document is no longer available.', 'error');
    return;
  }
  const dlg = $('#rename-dialog');
  state.renameDocId = id;
  $('#rename-input').value = doc.title;
  $('#rename-error').hidden = true;
  $('#rename-error').textContent = '';
  const saveBtn = $('#rename-save');
  saveBtn.disabled = false;
  if (!dlg.open) dlg.showModal();
  const input = $('#rename-input');
  input.focus();
  input.select();
}

async function submitRename(event) {
  event?.preventDefault();
  const id = state.renameDocId;
  if (!id) return;
  const input = $('#rename-input');
  const errEl = $('#rename-error');
  const title = takeGraphemes(input.value.trim(), 120);
  if (!title) {
    errEl.textContent = 'Give the document a name first.';
    errEl.hidden = false;
    input.focus();
    return;
  }
  const saveBtn = $('#rename-save');
  if (saveBtn.disabled) return;
  saveBtn.disabled = true;
  errEl.hidden = true;
  try {
    const { doc } = await api(`/api/docs/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } });
    const cached = state.docs.find((d) => d.id === id);
    if (cached) {
      cached.title = doc.title;
      cached.updatedAt = doc.updatedAt;
    }
    for (const d of state.drips) {
      if (d.targetType === 'local' && d.targetDocId === id) d.docTitle = doc.title;
    }
    for (const d of state.dripMap.values()) {
      if (d.targetType === 'local' && d.targetDocId === id) d.docTitle = doc.title;
    }
    if (state.detail?.drip && state.detail.drip.targetType === 'local' && state.detail.drip.targetDocId === id) {
      state.detail.drip.docTitle = doc.title;
      renderDetailHeader(state.detail);
      renderDetailMeta(state.detail);
    }
    if (state.dialogDoc?.id === id) {
      state.dialogDoc = { ...state.dialogDoc, ...doc };
      if ($('#doc-dialog').open) {
        $('#doc-dialog-title').textContent = doc.title;
        $('#doc-dialog-sub').textContent = `${plural(doc.words, 'word', 'words')} · updated ${fmtDateTime(doc.updatedAt)}`;
      }
    }
    state.docsSignature = null;
    if (state.route.name === 'documents') renderDocsList();
    $('#rename-dialog').close();
    toast('Document renamed.', 'success');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
}

async function deleteDoc(id) {
  const doc = state.docs.find((d) => d.id === id);
  const ok = await confirmDialog({
    title: 'Delete this document?',
    message: `“${doc?.title || 'This document'}” and its text will be permanently removed from OpenDrip.`,
    confirmLabel: 'Delete document',
    danger: true,
  });
  if (!ok) return false;
  try {
    await api(`/api/docs/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.docs = state.docs.filter((d) => d.id !== id);
    state.docsSignature = null;
    if (state.route.name === 'documents') renderDocsList();
    toast('Document deleted.');
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

function bindDocuments() {
  const searchEl = $('#doc-search');
  searchEl.addEventListener('input', () => {
    state.docsSearch = searchEl.value;
    renderDocsList();
  });

  $('#docs-list').addEventListener('click', async (e) => {
    if (e.target.closest('[data-clear-doc-search]')) {
      state.docsSearch = '';
      searchEl.value = '';
      searchEl.focus();
      renderDocsList();
      return;
    }
    const btn = e.target.closest('[data-doc-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.docAction === 'open') openDocPreview(id);
    else if (btn.dataset.docAction === 'rename') openRenameDialog(id);
    else if (btn.dataset.docAction === 'delete') deleteDoc(id);
  });

  $('#new-doc-btn').addEventListener('click', async () => {
    const btn = $('#new-doc-btn');
    btn.disabled = true;
    try {
      const data = await api('/api/docs', { method: 'POST', body: { title: 'Untitled document' } });
      await loadDocs();
      state.docsSignature = null;
      renderDocsList();
      toast('Blank document created.', 'success');
      openDocPreview(data.doc.id);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  const dlg = $('#doc-dialog');
  $('#doc-dialog-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg.addEventListener('close', () => {
    state.dialogDocId = null;
    state.dialogDoc = null;
  });
  $('#doc-dialog-copy').addEventListener('click', async () => {
    const doc = state.dialogDoc;
    if (!doc) return;
    if (!doc.content) {
      toast('This document is empty — nothing to copy yet.');
      return;
    }
    const ok = await copyText(doc.content);
    toast(ok ? 'Document text copied to your clipboard.' : 'Could not copy the text — select and copy it from the document instead.', ok ? 'success' : 'error');
  });
  $('#doc-dialog-rename').addEventListener('click', () => {
    if (state.dialogDocId) openRenameDialog(state.dialogDocId);
  });
  $('#doc-dialog-delete').addEventListener('click', async () => {
    const id = state.dialogDocId;
    if (!id) return;
    const deleted = await deleteDoc(id);
    if (deleted) dlg.close();
  });

  const renameDlg = $('#rename-dialog');
  $('#rename-form').addEventListener('submit', submitRename);
  $('#rename-cancel').addEventListener('click', () => renameDlg.close());
  renameDlg.addEventListener('click', (e) => {
    if (e.target === renameDlg) renameDlg.close();
  });
  renameDlg.addEventListener('close', () => {
    state.renameDocId = null;
    $('#rename-error').hidden = true;
    $('#rename-save').disabled = false;
  });
}

/* ================================ SETTINGS ================================ */

function codeLine(text) {
  const multi = text.includes('\n') ? ' is-multiline' : '';
  return `<div class="code-line${multi}"><code>${esc(text)}</code><button type="button" class="code-copy-btn" data-copy="${esc(text)}">${icon('copy')} Copy</button></div>`;
}

function settingsGoogleHtml() {
  const g = state.status?.google;
  const redirectUri = g?.redirectUri || `${location.origin}/api/auth/google/callback`;
  if (!g?.configured) {
    let baseOrigin = location.origin;
    try {
      baseOrigin = new URL(redirectUri).origin;
    } catch {
      /* keep page origin */
    }
    const envBlock = `GOOGLE_CLIENT_ID=your-client-id\nGOOGLE_CLIENT_SECRET=your-client-secret\nBASE_URL=${baseOrigin}`;
    return `<div class="settings-head">
        <div><h2>Google Docs</h2><p class="hint">Let drips write into Google Docs. Optional — local documents work without any setup.</p></div>
        <span class="status-pill is-stopped">Not configured</span>
      </div>
      <div class="settings-body">
        <ol class="steps-list">
          <li>Open <strong>console.cloud.google.com</strong> and create (or pick) a project.</li>
          <li>Under <strong>APIs &amp; Services → Library</strong>, enable the <strong>Google Docs API</strong>.</li>
          <li>Configure the <strong>OAuth consent screen</strong> (External is fine — add your own Google account as a test user).</li>
          <li>Create an <strong>OAuth client ID</strong> of type <strong>Web application</strong> and add this authorized redirect URI:
            ${codeLine(redirectUri)}
          </li>
          <li>Put the client ID and secret in <code>.env</code> in the OpenDrip folder, then restart the server:
            ${codeLine(envBlock)}
          </li>
        </ol>
        <p class="hint">OpenDrip asks for the <code>documents</code> and <code>userinfo.email</code> scopes and keeps tokens in its local SQLite database. Nothing else leaves your machine.</p>
      </div>`;
  }
  if (!g.connected) {
    const reconnect = g.needsReconnect
      ? `<div class="notice notice-warn">${icon('alert')}<div>Your Google connection expired or was revoked. Reconnect to keep writing to Google Docs.</div></div>`
      : '';
    return `<div class="settings-head">
        <div><h2>Google Docs</h2><p class="hint">Google OAuth is configured. Connect your account to create and continue Google Docs.</p></div>
        <span class="status-pill is-waiting">Not connected</span>
      </div>
      <div class="settings-body">
        ${reconnect}
        <div class="settings-actions">
          <a class="btn btn-primary" href="/api/auth/google">${icon('google')} Connect Google account</a>
        </div>
        <p class="hint">If Google shows a redirect-uri error, make sure this exact URI is listed on your OAuth client:</p>
        ${codeLine(redirectUri)}
      </div>`;
  }
  const email = g.email || 'Google account';
  const initial = (g.email || 'G').trim().charAt(0).toUpperCase();
  return `<div class="settings-head">
      <div><h2>Google Docs</h2><p class="hint">Drips can create new Google Docs and append to existing ones.</p></div>
      <span class="status-pill is-completed"><i class="live-dot"></i>Connected</span>
    </div>
    <div class="settings-body">
      <div class="google-connected">
        <span class="google-avatar" aria-hidden="true">${esc(initial)}</span>
        <div class="google-connected-copy">
          <strong>${esc(email)}</strong>
          <span>Connected ${esc(fmtDateTime(g.connectedAt))} · Docs API access active</span>
        </div>
        <button class="btn btn-ghost btn-sm" type="button" data-settings-action="google-disconnect">Disconnect</button>
      </div>
      <p class="hint">Tokens live only in your local OpenDrip database. Disconnecting removes them immediately.</p>
    </div>`;
}

function settingsServerHtml() {
  const s = state.status;
  const stats = s?.stats || {};
  const runtime = s?.runtime || {};
  const isBinary = runtime.mode === 'binary';
  const runtimeLabel = isBinary
    ? `Single executable · ${runtime.platform || ''}-${runtime.arch || ''}`
    : `Node.js ${runtime.node || '—'} · ${runtime.platform || ''}-${runtime.arch || ''}`;
  const dataDir = String(s?.dataDir || 'data').replace(/[\\/]+$/, '');
  const sep = dataDir.includes('\\') ? '\\' : '/';
  const dbPath = `${dataDir}${sep}opendrip.db`;
  return `<div class="settings-head">
      <div><h2>Server</h2><p class="hint">OpenDrip runs on this machine as ${isBinary ? 'a single executable' : 'a single Node.js process'}.</p></div>
      <span class="pill pill-soft">v${esc(s?.version || '0.0.0')}</span>
    </div>
    <div class="stat-grid">
      <div class="stat-mini"><strong>${fmtInt(stats.dripsTotal)}</strong><span>drips started</span></div>
      <div class="stat-mini"><strong>${fmtInt(stats.dripsActive)}</strong><span>active now</span></div>
      <div class="stat-mini"><strong>${fmtInt(stats.dripsCompleted)}</strong><span>completed</span></div>
      <div class="stat-mini"><strong>${fmtInt(stats.wordsDripped)}</strong><span>words dripped</span></div>
    </div>
    <dl class="detail-list" style="margin-top:15px">
      <div class="detail-row"><dt>Runtime</dt><dd>${esc(runtimeLabel)}</dd></div>
      <div class="detail-row"><dt>Timezone</dt><dd>${esc(s?.server?.timezone || 'UTC')}</dd></div>
      <div class="detail-row"><dt>Durations</dt><dd>1 minute – 30 days</dd></div>
      <div class="detail-row"><dt>Engine tick</dt><dd>every 250 ms, server-side</dd></div>
      <div class="detail-row"><dt>Storage</dt><dd>SQLite · <code class="db-path">${esc(dbPath)}</code></dd></div>
    </dl>`;
}

function notifyCardHtml() {
  const supported = typeof Notification !== 'undefined';
  const enabled = notificationsEnabled();
  const perm = supported ? Notification.permission : 'unsupported';
  let hint = 'Get a browser notification when a drip finishes or stops with an error.';
  if (!supported) hint = 'This browser does not support notifications.';
  else if (perm === 'denied') hint = 'Notifications are blocked for this site. Allow them in your browser settings, then reload.';
  else if (perm === 'default' && !enabled) hint = 'Turning this on will ask your browser for permission.';
  const on = enabled && perm === 'granted';
  return `<div class="settings-head">
      <div><h2>Notifications</h2><p class="hint">${esc(hint)}</p></div>
      <span class="status-pill ${on ? 'is-completed' : 'is-stopped'}">${on ? 'On' : 'Off'}</span>
    </div>
    <div class="settings-body">
      <label class="notify-row">
        <span class="switch-copy"><strong>Browser notifications</strong><span class="hint">Notify me when a drip finishes or stops with an error.</span></span>
        <input type="checkbox" id="notify-toggle" class="sr-only"${on ? ' checked' : ''}${!supported || perm === 'denied' ? ' disabled' : ''}>
        <span class="switch" aria-hidden="true"></span>
      </label>
    </div>`;
}

function settingsAboutHtml() {
  return `<div class="settings-head">
      <div><h2>Use it honestly</h2><p class="hint">OpenDrip is a pacing tool, not a ghostwriter.</p></div>
    </div>
    <ul class="about-list">
      <li>${icon('shield')}<span><strong>It only paces your own words.</strong> OpenDrip never generates, rewrites or “humanizes” text — the final document is exactly the draft you pasted.</span></li>
      <li>${icon('check')}<span><strong>Follow the rules that apply to you.</strong> Schools and employers may have policies about how work is produced. Use OpenDrip for your own writing, and don’t misrepresent someone else’s work as yours.</span></li>
      <li>${icon('file')}<span><strong>Free &amp; open source.</strong> MIT licensed, zero npm dependencies, no accounts and no telemetry. Not affiliated with Google or Dripwriter.</span></li>
    </ul>`;
}

function renderSettings() {
  $('#google-card').innerHTML = settingsGoogleHtml();
  $('#server-card').innerHTML = settingsServerHtml();
  $('#notify-card').innerHTML = notifyCardHtml();
  $('#about-card').innerHTML = settingsAboutHtml();
}

async function enterSettings() {
  renderSettings();
  try {
    await loadStatus(true);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function bindSettings() {
  const view = $('#view-settings');
  view.addEventListener('change', async (e) => {
    if (e.target.id !== 'notify-toggle') return;
    if (e.target.checked) {
      if (typeof Notification === 'undefined') {
        toast('This browser does not support notifications.', 'error');
        renderSettings();
        return;
      }
      let perm = Notification.permission;
      if (perm === 'default') {
        try {
          perm = await Notification.requestPermission();
        } catch {
          perm = 'denied';
        }
      }
      if (perm === 'granted') {
        storage.set(NOTIFY_KEY, '1');
        toast('Browser notifications enabled.', 'success');
      } else {
        storage.remove(NOTIFY_KEY);
        toast('Notification permission was not granted.', 'error');
      }
    } else {
      storage.remove(NOTIFY_KEY);
      toast('Browser notifications turned off.');
    }
    renderSettings();
  });
  view.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      const ok = await copyText(copyBtn.dataset.copy || '');
      if (ok) {
        const original = copyBtn.innerHTML;
        copyBtn.innerHTML = `${icon('check')} Copied`;
        setTimeout(() => {
          copyBtn.innerHTML = original;
        }, 1500);
      } else {
        toast('Could not copy — select the text and copy it manually.', 'error');
      }
      return;
    }
    const actionBtn = e.target.closest('[data-settings-action="google-disconnect"]');
    if (actionBtn) {
      const ok = await confirmDialog({
        title: 'Disconnect Google?',
        message: 'OpenDrip will forget your Google tokens. Running Google drips will pause with an error until you reconnect.',
        confirmLabel: 'Disconnect',
        danger: true,
      });
      if (!ok) return;
      actionBtn.disabled = true;
      try {
        await api('/api/auth/google/disconnect', { method: 'POST' });
        await loadStatus(true);
        toast('Google account disconnected.');
      } catch (err) {
        toast(err.message, 'error');
        actionBtn.disabled = false;
      }
    }
  });
}

/* ============================== GLOBAL TIMER ============================== */

let lastGlobalDripsFetch = 0;

function onSecond() {
  // Live countdowns on the drips list.
  if (state.route.name === 'drips') {
    for (const d of visibleDrips()) updateDripCard(d);
    if (Date.now() - state.dripsLoadedAt >= 1200) refreshDrips();
  } else if (state.route.name !== 'detail') {
    if (Date.now() - lastGlobalDripsFetch >= 4000) {
      lastGlobalDripsFetch = Date.now();
      refreshDrips();
    }
  }
  if (state.route.name === 'documents' && Date.now() - state.docsLoadedAt >= 3500) {
    refreshDocsLive();
  }
  // Keep the "last updated" labels fresh on the docs view.
  if (state.route.name === 'documents') {
    for (const d of state.docs) {
      const card = $(`#docs-list .doc-card[data-id="${CSS.escape(d.id)}"]`);
      const meta = card && $('[data-doc-meta]', card);
      if (meta) meta.textContent = `${plural(d.words, 'word', 'words')} · updated ${fmtRelative(d.updatedAt, serverNow())}`;
    }
  }
}

/* ============================ HELP & SHORTCUTS ============================ */

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function openHelp() {
  const dlg = $('#help-dialog');
  if (dlg && !dlg.open) dlg.showModal();
}

function closeHelp() {
  const dlg = $('#help-dialog');
  if (dlg?.open) dlg.close();
}

function bindHelpAndKeys() {
  const help = $('#help-dialog');
  if (help) {
    $('#help-btn')?.addEventListener('click', openHelp);
    $('#help-close')?.addEventListener('click', closeHelp);
    $('#help-done')?.addEventListener('click', closeHelp);
    help.addEventListener('click', (e) => {
      if (e.target === help) closeHelp();
    });
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-open-help]');
    if (btn) {
      e.preventDefault();
      openHelp();
    }
  });

  let gAt = 0;
  document.addEventListener('keydown', (e) => {
    const dlg = document.querySelector('dialog[open]');
    if (e.key === 'Escape') {
      if (dlg && dlg.id === 'help-dialog') closeHelp();
      return;
    }
    if (e.repeat) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') {
      if (dlg) return;
      if (state.route.name === 'composer') {
        e.preventDefault();
        $('#composer-form').requestSubmit();
      }
      return;
    }
    if (mod || e.altKey) return;
    if (isTypingTarget(e.target) || dlg) return;
    const key = e.key.toLowerCase();
    if (gAt && Date.now() - gAt < 1500) {
      gAt = 0;
      const routes = { c: '#composer', d: '#drips', o: '#documents', s: '#settings' };
      if (routes[key]) {
        e.preventDefault();
        navigate(routes[key]);
      }
      return;
    }
    const detail = state.route.name === 'detail' ? state.detail : null;
    if (detail?.loaded && detail.timeline.length) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const cur = detail.scrubIndex == null ? detail.timeline.length : detail.scrubIndex;
        setScrub(Math.max(0, cur - 1));
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (detail.scrubIndex != null) setScrub(detail.scrubIndex + 1);
        return;
      }
      if (key === 'l') {
        e.preventDefault();
        setScrub(detail.timeline.length);
        return;
      }
      const tag = e.target?.tagName;
      const interactive = tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY';
      if (e.key === ' ' && !interactive && !e.shiftKey) {
        e.preventDefault();
        togglePlayback();
        return;
      }
    }
    if (key === 'g') {
      gAt = Date.now();
      return;
    }
    if (e.key === '?') {
      e.preventDefault();
      openHelp();
      return;
    }
    if (key === 'n') {
      e.preventDefault();
      navigate('#composer');
      setTimeout(() => $('#draft-input')?.focus(), 60);
      return;
    }
    if (key === '/') {
      e.preventDefault();
      if (state.route.name === 'documents') {
        const el = $('#doc-search');
        if (el) {
          el.focus();
          el.select();
        }
        return;
      }
      if (state.route.name !== 'drips') navigate('#drips');
      setTimeout(() => {
        const el = $('#drip-search');
        if (el) {
          el.focus();
          el.select();
        }
      }, 90);
    }
  });
}

/* ================================== INIT ================================== */

function handleAuthRedirect() {
  const params = new URLSearchParams(location.search);
  const g = params.get('google');
  if (!g) return;
  const message = params.get('message') || '';
  if (g === 'connected') toast('Google account connected.', 'success');
  else if (g === 'error') toast(message || 'Google sign-in failed.', 'error', 5200);
  history.replaceState(null, '', `/app${location.hash || '#settings'}`);
}

async function init() {
  // Defaults that don't depend on the server.
  const defaultOpts = { wordByWord: false, typos: true, revisionSweep: false };
  $('#opt-word').checked = defaultOpts.wordByWord;
  $('#opt-typos').checked = defaultOpts.typos;
  $('#opt-revise').checked = defaultOpts.revisionSweep;

  bindComposer();
  bindDrips();
  bindDetail();
  bindDocuments();
  bindSettings();
  bindHelpAndKeys();

  window.addEventListener('hashchange', handleRoute);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.route.name === 'detail' && state.detail?.loaded) pollDetailNow();
  });

  renderDurationPresets();
  populateTimezoneSelect();
  $('#schedule-at').value = defaultScheduleValue();

  handleAuthRedirect();

  try {
    await loadStatus(true);
  } catch (err) {
    toast(err.message, 'error', 6000);
  }
  // Apply server defaults if present.
  const defs = state.status?.defaults;
  if (defs) {
    $('#opt-word').checked = Boolean(defs.wordByWord);
    $('#opt-typos').checked = Boolean(defs.typos);
    $('#opt-revise').checked = Boolean(defs.revisionSweep);
  }
  if (state.status?.presets?.length) {
    const has = state.status.presets.some((p) => p.ms === state.composer.presetMs);
    if (!has) state.composer.presetMs = state.status.presets[0].ms;
  }
  populateTimezoneSelect();
  const savedPrefs = readComposerPrefs();
  if (savedPrefs) {
    applyComposerPrefs(savedPrefs);
    populateTimezoneSelect();
    setWorkWindowTimezone(savedPrefs.workWindow.tz);
  }
  renderDurationPresets();
  renderComposerTargets();

  // Restore an autosaved draft from this browser, if any.
  const saved = loadSavedDraft();
  if (saved && !$('#draft-input').value) {
    $('#draft-input').value = saved.text || '';
    $('#title-input').value = saved.title || '';
    const savedEl = $('#draft-saved');
    if (savedEl) savedEl.textContent = 'Saved in this browser';
    const restore = $('#draft-restore');
    if (restore) {
      const textEl = $('#draft-restore-text');
      if (textEl) textEl.textContent = `Restored your unsaved draft from ${fmtRelative(saved.savedAt || Date.now())}.`;
      restore.hidden = false;
    }
  }

  handleRoute();
  setInterval(onSecond, 1000);
  refreshDrips();
}

init().catch((err) => {
  console.error('[opendrip] init failed:', err);
  toast(err?.message || 'Something went wrong while starting the dashboard.', 'error', 6000);
});
