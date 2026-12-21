/* OpenDrip shared helpers: API client, escaping, toasts, dialogs, formatters,
 * document replay and version-history timeline grouping. */

/* ---------------------------------- API ---------------------------------- */

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
  } catch {
    const err = new Error('Cannot reach the OpenDrip server. Is it still running?');
    err.code = 'network';
    throw err;
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status}).`);
    err.status = res.status;
    err.code = data?.code;
    throw err;
  }
  return data;
}

/* -------------------------------- escaping -------------------------------- */

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ---------------------------- text measurement ---------------------------- */
/* Mirrors server/util.js so the composer's word and character counts match
   the planner exactly, for every script and emoji. */

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const SPLITTABLE_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;
const WORD_CONTENT_RE = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;

function segmentsOf(text) {
  if (graphemeSegmenter) return graphemeSegmenter.segment(text);
  return Array.from(text, (segment, index) => ({ segment, index }));
}

/** Number of user-perceived characters in `text` (emoji count as one). */
export function countChars(text) {
  let n = 0;
  for (const _ of segmentsOf(String(text ?? ''))) n++;
  return n;
}

/** The first `max` user-perceived characters of `text`. */
export function takeGraphemes(text, max) {
  const s = String(text ?? '');
  const limit = Math.max(0, Math.floor(Number(max) || 0));
  if (!limit || !s) return '';
  let out = '';
  let n = 0;
  for (const { segment } of segmentsOf(s)) {
    if (n >= limit) break;
    out += segment;
    n++;
  }
  return out;
}

function hasWordContent(text) {
  return WORD_CONTENT_RE.test(text);
}

function splitWordRun(run) {
  const s = String(run ?? '');
  if (!SPLITTABLE_RE.test(s)) return [s];
  const parts = [];
  let buf = '';
  let open = false;
  let bufHasWord = false;
  const flush = () => {
    if (buf) parts.push(buf);
    buf = '';
    open = false;
    bufHasWord = false;
  };
  for (const { segment: g } of segmentsOf(s)) {
    if (SPLITTABLE_RE.test(g)) {
      if (open || bufHasWord) flush();
      buf += g;
      open = true;
      bufHasWord = true;
    } else if (open) {
      if (hasWordContent(g)) {
        flush();
        buf = g;
        bufHasWord = hasWordContent(g);
      } else {
        buf += g;
      }
    } else {
      buf += g;
      if (hasWordContent(g)) bufHasWord = true;
    }
  }
  flush();
  return parts.length ? parts : [''];
}

/**
 * Count words as the planner does: whitespace-delimited words, plus one word
 * per Han/Kana character and per emoji.
 */
export function countWords(text) {
  const runs = String(text ?? '').match(/\S+/g) ?? [];
  let total = 0;
  for (const run of runs) {
    for (const piece of splitWordRun(run)) if (hasWordContent(piece)) total++;
  }
  return total;
}

export function truncate(text, max = 80) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (countChars(flat) <= max) return flat;
  return `${takeGraphemes(flat, Math.max(0, max - 1)).trimEnd()}…`;
}

/* --------------------------------- icons --------------------------------- */

const ICON_PATHS = {
  play: '<path d="M7 5l12 7-12 7V5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6" y="5" width="4.2" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5"/><path d="M10 11v5M14 11v5"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  alert: '<path d="M12 4l9 15.5H3z"/><path d="M12 10v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  google: '<path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z" fill="#1a73e8" stroke="none"/><path d="M14 2v5h5" fill="#a8c7fa" stroke="none"/><path d="M8 12h8M8 15.5h8M8 19h5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5"/><path d="M12 8v4l3 2"/>',
  droplet: '<path d="M12 3c3.2 4 6 7 6 10.5a6 6 0 0 1-12 0C6 10 8.8 7 12 3Z"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  inbox: '<path d="M4 13l2.5-8h11L20 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M4 13h4.5l1.5 3h4l1.5-3H20"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.2 9.2a2.9 2.9 0 0 1 5.6 1c0 2-2.8 2.2-2.8 4.1"/><path d="M12 17.6h.01"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="15" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  upload: '<path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19h14"/>',
};

export function icon(name, cls = '') {
  const paths = ICON_PATHS[name] || ICON_PATHS.info;
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

/* --------------------------------- toasts -------------------------------- */

export function toast(message, kind = 'info', timeout = 3600, action = null) {
  let wrap = document.getElementById('toasts');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = 'toasts';
    wrap.className = 'toasts';
    wrap.setAttribute('aria-live', 'polite');
    document.body.append(wrap);
  }
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : ''}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  const iconName = kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'info';
  el.innerHTML = `${icon(iconName)}<span class="toast-msg"></span>`;
  el.querySelector('.toast-msg').textContent = message;
  wrap.append(el);
  let timer = 0;
  const remove = () => {
    clearTimeout(timer);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 220);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(remove, timeout);
  };
  if (action && action.label && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      remove();
      action.onClick();
    });
    el.append(btn);
  }
  arm();
  // Give people time to reach an Undo button.
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', arm);
  el.addEventListener('focusin', () => clearTimeout(timer));
  el.addEventListener('focusout', arm);
  el.addEventListener('click', remove);
}

/* -------------------------------- dialogs -------------------------------- */

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
} = {}) {
  const dlg = document.getElementById('confirm-dialog');
  if (!dlg) return Promise.resolve(window.confirm(message || title));
  dlg.querySelector('#confirm-title').textContent = title;
  dlg.querySelector('#confirm-message').textContent = message;
  const ok = dlg.querySelector('#confirm-ok');
  const cancel = dlg.querySelector('#confirm-cancel');
  ok.textContent = confirmLabel;
  cancel.textContent = cancelLabel;
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      dlg.removeEventListener('close', onClose);
      resolve(value);
    };
    const onClose = () => finish(dlg.returnValue === 'confirm');
    dlg.addEventListener('close', onClose);
    dlg.returnValue = '';
    dlg.showModal();
    cancel.focus();
  });
}

/* ------------------------------- formatters ------------------------------ */

const pad2 = (n) => String(n).padStart(2, '0');

export function fmtInt(n) {
  return Number(n || 0).toLocaleString('en-US');
}

export function plural(n, one, many) {
  return `${fmtInt(n)} ${Number(n) === 1 ? one : many}`;
}

export function fmtDuration(ms) {
  const totalSec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (m < 60) return sec && m < 10 ? `${m}m ${sec}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 24) return mm ? `${h}h ${mm}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const hh = h % 24;
  return hh ? `${d}d ${hh}h` : `${d}d`;
}

export function fmtCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  if (totalSec <= 1) return 'any second';
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (m < 60) return `${m}m ${pad2(sec)}s`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 24) return `${h}h ${pad2(mm)}m`;
  const d = Math.floor(h / 24);
  const hh = h % 24;
  return `${d}d ${hh}h`;
}

export function fmtClock(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function fmtDateShort(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function fmtRelative(ts, now = Date.now()) {
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  const s = Math.floor(diff / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return fmtDateShort(ts);
}

export function fmtPace(words, durationMs) {
  if (!words || !durationMs) return '—';
  const wpm = words / (durationMs / 60_000);
  if (wpm >= 10) return `${Math.round(wpm)} wpm`;
  if (wpm >= 1) return `${wpm.toFixed(1)} wpm`;
  const secPerWord = 60 / wpm;
  if (secPerWord < 120) return `${Math.round(secPerWord)}s / word`;
  return `${fmtDuration(secPerWord * 1000)} / word`;
}

/** Human label for a drip's live timing, given the server's "now". */
export function dripTiming(drip, now = Date.now()) {
  if (!drip) return '';
  switch (drip.status) {
    case 'running':
      if (drip.waiting) {
        return drip.nextWindowAt ? `Waiting for ${fmtClock(drip.nextWindowAt)}` : 'Waiting for work window';
      }
      if (drip.endsAt) {
        const left = drip.endsAt - now;
        return left <= 1000 ? 'Finishing…' : `~${fmtCountdown(left)} left`;
      }
      return 'Writing…';
    case 'paused':
      return drip.pausedAt ? `Paused ${fmtRelative(drip.pausedAt, now)}` : 'Paused';
    case 'scheduled': {
      if (!drip.startAt) return 'Scheduled';
      const until = drip.startAt - now;
      if (until <= 1000) return 'Starting…';
      if (until <= 24 * 60 * 60_000) return `Starts in ${fmtCountdown(until)}`;
      return `Starts ${fmtDateTime(drip.startAt)}`;
    }
    case 'completed':
      return drip.completedAt ? `Finished ${fmtRelative(drip.completedAt, now)}` : 'Finished';
    case 'stopped':
      return drip.completedAt ? `Stopped ${fmtRelative(drip.completedAt, now)}` : 'Stopped';
    case 'error':
      return 'Stopped with an error';
    default:
      return drip.status;
  }
}

export function statusLabel(drip) {
  if (!drip) return '';
  if (drip.status === 'running') return drip.waiting ? 'Waiting' : 'Writing';
  if (drip.status === 'paused') return 'Paused';
  if (drip.status === 'scheduled') return 'Scheduled';
  if (drip.status === 'completed') return 'Completed';
  if (drip.status === 'stopped') return 'Stopped';
  if (drip.status === 'error') return 'Error';
  return drip.status;
}

export function statusClass(drip) {
  if (!drip) return '';
  if (drip.status === 'running') return drip.waiting ? 'is-waiting' : 'is-running';
  if (drip.status === 'scheduled') return 'is-scheduled';
  return `is-${drip.status}`;
}

export function statusPill(drip) {
  const dot = drip?.status === 'running' && !drip.waiting ? '<i class="live-dot"></i>' : '';
  return `<span class="status-pill ${statusClass(drip)}">${dot}${esc(statusLabel(drip))}</span>`;
}

export function fmtStartAt(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = new Date();
  const dayDiff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000,
  );
  if (dayDiff === 0) return `Today ${fmtClock(ts)}`;
  if (dayDiff === 1) return `Tomorrow ${fmtClock(ts)}`;
  return `${fmtDateShort(ts)} ${fmtClock(ts)}`;
}

export function targetBadge(drip) {
  if (!drip) return '';
  const isGoogle = drip.targetType === 'google';
  return `<span class="target-badge ${isGoogle ? 'is-google' : 'is-local'}">${isGoogle ? icon('google') : icon('file')}${isGoogle ? 'Google Docs' : 'Local doc'}</span>`;
}

export function fmtWorkWindow(ww) {
  if (!ww || !ww.enabled) return 'Any time';
  return `${ww.start}–${ww.end} (${ww.tz})`;
}

export function fmtOptionsSummary(options) {
  const parts = [];
  if (options?.wordByWord) parts.push('Word-by-word');
  if (options?.typos) parts.push('Typos & fixes');
  if (options?.revisionSweep) parts.push('Revision sweep');
  return parts.length ? parts.join(' · ') : 'Steady chunks';
}

/* ----------------------------- timezone helpers --------------------------- */

let tzListCache = null;

export function timezoneList() {
  if (tzListCache) return tzListCache;
  let list = [];
  try {
    if (typeof Intl.supportedValuesOf === 'function') list = Intl.supportedValuesOf('timeZone');
  } catch {
    list = [];
  }
  if (!list.length) {
    list = [
      'UTC', 'Africa/Cairo', 'Africa/Johannesburg', 'Africa/Lagos', 'America/Anchorage', 'America/Argentina/Buenos_Aires',
      'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Mexico_City', 'America/New_York', 'America/Phoenix',
      'America/Sao_Paulo', 'America/Toronto', 'America/Vancouver', 'Asia/Bangkok', 'Asia/Dhaka', 'Asia/Dubai', 'Asia/Hong_Kong',
      'Asia/Jakarta', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Kuala_Lumpur', 'Asia/Manila', 'Asia/Riyadh', 'Asia/Seoul',
      'Asia/Shanghai', 'Asia/Singapore', 'Asia/Taipei', 'Asia/Tehran', 'Asia/Tokyo', 'Australia/Adelaide', 'Australia/Brisbane',
      'Australia/Melbourne', 'Australia/Perth', 'Australia/Sydney', 'Europe/Amsterdam', 'Europe/Athens', 'Europe/Berlin',
      'Europe/Brussels', 'Europe/Dublin', 'Europe/Istanbul', 'Europe/Lisbon', 'Europe/London', 'Europe/Madrid', 'Europe/Moscow',
      'Europe/Paris', 'Europe/Prague', 'Europe/Rome', 'Europe/Stockholm', 'Europe/Vienna', 'Europe/Warsaw', 'Europe/Zurich',
      'Pacific/Auckland', 'Pacific/Honolulu', 'UTC',
    ];
  }
  tzListCache = Array.from(new Set(list)).sort();
  return tzListCache;
}

export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function tzParts(ts, tz) {
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const out = {};
    for (const p of fmt.formatToParts(new Date(ts))) out[p.type] = p.value;
    return {
      year: Number(out.year),
      month: Number(out.month),
      day: Number(out.day),
      hour: Number(out.hour) % 24,
      minute: Number(out.minute),
      second: Number(out.second),
    };
  } catch {
    const d = new Date(ts);
    return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() };
  }
}

/** Local preview estimate of when a drip will finish, honouring the work window (DST ignored). */
export function estimateEnd(nowTs, remainingMs, ww) {
  if (!ww || !ww.enabled) return nowTs + Math.max(0, remainingMs);
  const parse = (s) => {
    const [h, m] = String(s || '00:00').split(':').map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const startMin = parse(ww.start);
  const endMin = parse(ww.end);
  if (startMin === endMin) return nowTs + Math.max(0, remainingMs);
  const p = tzParts(nowTs, ww.tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const offset = asUtc - Math.floor(nowTs / 1000) * 1000;
  const dayMs = 86_400_000;
  const localMidnight = Math.floor((nowTs + offset) / dayMs) * dayMs - offset;
  const endAbs = endMin <= startMin ? endMin + 1440 : endMin;
  let rem = Math.max(0, remainingMs);
  let day = localMidnight - dayMs;
  for (let i = 0; i < 800 && rem > 0; i++, day += dayMs) {
    const s = day + startMin * 60_000;
    const e = day + endAbs * 60_000;
    if (e <= nowTs) continue;
    const from = Math.max(nowTs, s);
    const avail = e - from;
    if (avail <= 0) continue;
    if (rem <= avail) return from + rem;
    rem -= avail;
  }
  return nowTs + remainingMs;
}

/** True when the timestamp falls inside the enabled work window. */
export function inWorkWindow(ts, ww) {
  if (!ww || !ww.enabled) return true;
  const parse = (s) => {
    const [h, m] = String(s || '00:00').split(':').map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const startMin = parse(ww.start);
  const endMin = parse(ww.end);
  if (startMin === endMin) return true;
  const p = tzParts(ts, ww.tz);
  const m = p.hour * 60 + p.minute + p.second / 60;
  if (startMin < endMin) return m >= startMin && m < endMin;
  return m >= startMin || m < endMin;
}

/* ------------------------------ drip replay ------------------------------ */

export function applyOpToContent(content, baseLen, op) {
  const abs = Math.max(0, Math.min(content.length, baseLen + op.at));
  if (op.op === 'insert') return content.slice(0, abs) + op.text + content.slice(abs);
  return content.slice(0, abs) + content.slice(Math.min(content.length, abs + op.len));
}

/** Replay document ops up to (and including) the event with id `uptoEventId` (or all). */
export function applyReplay(baseContent, events, uptoEventId = null) {
  let content = baseContent || '';
  const baseLen = content.length;
  for (const ev of events) {
    if (uptoEventId != null && ev.id > uptoEventId) break;
    if (!ev.op) continue;
    content = applyOpToContent(content, baseLen, ev.op);
  }
  return content;
}

/* ---------------------------- timeline grouping -------------------------- */

const LIFECYCLE = {
  scheduled: { kind: 'scheduled', label: 'Scheduled' },
  started: { kind: 'started', label: 'Started writing' },
  paused: { kind: 'paused', label: 'Paused' },
  resumed: { kind: 'resumed', label: 'Resumed' },
  stopped: { kind: 'stopped', label: 'Stopped' },
  error: { kind: 'error', label: 'Error' },
  completed: { kind: 'completed', label: 'Finished writing' },
  warning: { kind: 'warning', label: 'Warning' },
};

const REVISION_KINDS = new Set(['revise-delete', 'revise-typo', 'revise-backspace', 'revise-insert']);
const WRITE_GAP_MS = 5 * 60_000;

function firstWord(text) {
  const m = /^[\p{L}\p{N}'’_-]+/u.exec(text);
  return m ? m[0] : text.trim();
}


/**
 * Turn raw events into a human version history.
 * Groups writing bursts, pairs typo→backspace→fix, and groups revision
 * delete→(typo)→insert into single entries.
 *
 * @param {Array} events
 * @param {string} baseContent  document text before the drip started
 * @returns {Array<{kind, ts, label, detail, words, lastEventId}>}
 */
export function buildTimeline(events, baseContent = '') {
  const out = [];
  let content = baseContent || '';
  const baseLen = content.length;
  let write = null;
  let typo = null;
  let rev = null;
  let typedWords = 0;

  const closeWrite = () => {
    write = null;
  };
  const closeTypo = () => {
    typo = null;
  };
  const closeRev = () => {
    rev = null;
  };
  const wordsDetail = (n) => `+${fmtInt(Math.max(0, n))} ${Math.abs(n) === 1 ? 'word' : 'words'}`;

  for (const ev of events) {
    const op = ev.op;
    let deleted = '';
    if (op) {
      const abs = Math.max(0, Math.min(content.length, baseLen + op.at));
      if (op.op === 'delete') {
        deleted = content.slice(abs, Math.min(content.length, abs + op.len));
        content = content.slice(0, abs) + content.slice(Math.min(content.length, abs + op.len));
      } else {
        content = content.slice(0, abs) + op.text + content.slice(abs);
      }
    }

    if (ev.type === 'text') {
      closeTypo();
      closeRev();
      const delta = Math.max(0, ev.words - typedWords);
      typedWords = Math.max(typedWords, ev.words);
      if (write && ev.ts - write.lastTs <= WRITE_GAP_MS) {
        write.words += delta;
        write.lastTs = ev.ts;
        write.lastEventId = ev.id;
        write.detail = wordsDetail(write.words);
      } else {
        write = {
          kind: 'write',
          ts: ev.ts,
          lastTs: ev.ts,
          words: delta,
          lastEventId: ev.id,
          label: out.some((e) => e.kind === 'write') ? 'Continued writing' : 'Started writing',
          detail: wordsDetail(delta),
        };
        out.push(write);
      }
      continue;
    }

    if (ev.type === 'typo') {
      closeWrite();
      closeRev();
      if (!typo) {
        typo = {
          kind: 'fix',
          ts: ev.ts,
          lastTs: ev.ts,
          label: 'Typo…',
          detail: '',
          lastEventId: ev.id,
          _typoText: op?.text ?? '',
          _wrong: '',
        };
        out.push(typo);
      } else {
        typo.lastEventId = ev.id;
      }
      continue;
    }

    if (ev.type === 'backspace' || ev.type === 'fix') {
      if (typo) {
        typo.lastTs = ev.ts;
        typo.lastEventId = ev.id;
        if (ev.type === 'backspace') {
          typo._wrong = deleted;
        } else if (ev.type === 'fix' && op) {
          // The fix insert is `<correct word><rest of the chunk>`; strip the
          // text that was already typed before the mistyped word.
          const typoText = typo._typoText || '';
          const wrong = typo._wrong || '';
          let right = '';
          if (wrong && typoText.endsWith(wrong)) {
            const beforeWrong = typoText.slice(0, typoText.length - wrong.length);
            if (op.text.startsWith(beforeWrong)) right = firstWord(op.text.slice(beforeWrong.length));
          }
          if (!right) {
            let common = 0;
            const limit = Math.min(typoText.length, op.text.length);
            while (common < limit && typoText[common] === op.text[common]) common++;
            right = firstWord(op.text.slice(common));
          }
          typo.kind = 'fix';
          typo.label = 'Fixed a typo';
          typo.detail = wrong && right ? `“${wrong}” → “${right}”` : wrong ? `Removed “${wrong}”` : 'Backspaced and retyped';
          typo.ts = ev.ts; // timestamp the entry when the fix lands
          closeTypo();
        }
      }
      typedWords = Math.max(typedWords, ev.words || 0);
      continue;
    }

    if (REVISION_KINDS.has(ev.type)) {
      closeWrite();
      closeTypo();
      typedWords = Math.max(typedWords, ev.words || 0);
      if (ev.type === 'revise-delete') {
        rev = {
          kind: 'revise',
          ts: ev.ts,
          lastTs: ev.ts,
          label: 'Re-reading…',
          detail: deleted ? `Removed “${deleted}”` : '',
          lastEventId: ev.id,
          _old: deleted,
        };
        out.push(rev);
      } else if (rev) {
        rev.lastTs = ev.ts;
        rev.lastEventId = ev.id;
        if (ev.type === 'revise-insert' && op) {
          rev.ts = ev.ts;
          rev.label = 'Re-read & revised';
          rev.detail =
            rev._old && op.text
              ? rev._old === op.text
                ? `Retyped “${op.text}”`
                : `“${rev._old}” → “${op.text}”`
              : op.text
                ? `Retyped “${op.text}”`
                : 'Retyped a word';
          closeRev();
        } else if (ev.type === 'revise-typo') {
          rev.label = 'Retyping with a slip';
        }
      }
      continue;
    }

    const life = LIFECYCLE[ev.type];
    if (life) {
      closeWrite();
      closeTypo();
      closeRev();
      if (ev.type === 'completed' || ev.type === 'stopped' || ev.type === 'paused' || ev.type === 'resumed') {
        typedWords = Math.max(typedWords, ev.words || 0);
      }
      const entry = {
        kind: life.kind,
        ts: ev.ts,
        lastTs: ev.ts,
        label: ev.type === 'completed' || ev.type === 'error' || ev.type === 'warning' ? ev.label || life.label : life.label,
        detail: '',
        lastEventId: ev.id,
      };
      if (ev.type === 'completed') {
        entry.detail = `${fmtInt(ev.words)} ${ev.words === 1 ? 'word' : 'words'}`;
        entry.words = ev.words;
      } else if (ev.type === 'paused' || ev.type === 'resumed' || ev.type === 'stopped') {
        entry.detail = `${fmtInt(ev.words)} ${ev.words === 1 ? 'word' : 'words'} in the doc`;
      }
      out.push(entry);
    }
  }

  for (const entry of out) {
    if (entry.kind === 'fix' && entry.label === 'Typo…') entry.label = 'Typo';
    if (entry.kind === 'revise' && entry.label === 'Re-reading…') entry.label = 'Re-reading & revising';
    delete entry._typoText;
    delete entry._wrong;
    delete entry._old;
    delete entry.lastTs;
  }
  return out;
}
