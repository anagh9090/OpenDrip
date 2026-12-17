/**
 * Work-window helpers.
 *
 * A work window restricts when a drip is allowed to make progress, e.g. only
 * between 09:00 and 23:00 in the user's timezone. Everything is computed from
 * epoch milliseconds plus an IANA timezone, so DST transitions are handled by
 * Intl rather than by hand-rolled offset math.
 */

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_MS = 24 * 60 * 60 * 1000;

const formatterCache = new Map();

function getFormatter(tz) {
  let fmt = formatterCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(tz, fmt);
  }
  return fmt;
}

export function serverTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** Local minutes-since-midnight for an epoch timestamp in a timezone. */
export function minuteOfDay(ms, tz) {
  const parts = getFormatter(tz).formatToParts(new Date(ms));
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
  }
  return hour * 60 + minute;
}

export function parseHHMM(str) {
  const m = HHMM_RE.exec(String(str ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Validate and normalize a work window description.
 * Returns null when disabled/absent. Throws Error with a friendly message on bad input.
 */
export function normalizeWorkWindow(input, fallbackTz = serverTimezone()) {
  if (!input || typeof input !== 'object') return null;
  if (!input.enabled) return null;
  const start = parseHHMM(input.start);
  const end = parseHHMM(input.end);
  if (start == null) throw new Error('Work window start must be a time like 09:00');
  if (end == null) throw new Error('Work window end must be a time like 23:00');
  if (start === end) throw new Error('Work window start and end must be different times');
  const tz = input.tz || fallbackTz;
  if (!isValidTimezone(tz)) throw new Error('Unknown timezone for work window');
  return { enabled: true, start: input.start.trim(), end: input.end.trim(), tz };
}

function windowMinutes(ww) {
  const start = parseHHMM(ww.start);
  const end = parseHHMM(ww.end);
  return { start, end };
}

/** True when `nowMs` falls inside the work window (or when no window is set). */
export function isInWorkWindow(nowMs, ww) {
  if (!ww || !ww.enabled) return true;
  const { start, end } = windowMinutes(ww);
  const m = minuteOfDay(nowMs, ww.tz || serverTimezone());
  if (start < end) return m >= start && m < end;
  // Overnight window, e.g. 22:00 → 06:00
  return m >= start || m < end;
}

const STEP_MS = 60 * 1000;

/**
 * First instant (minute boundary) at or after `fromMs` that is inside the window.
 * Returns `fromMs` unchanged if it is already inside. Searches up to 8 days ahead.
 */
export function nextWindowStart(fromMs, ww) {
  if (!ww || !ww.enabled) return fromMs;
  if (isInWorkWindow(fromMs, ww)) return fromMs;
  let t = Math.ceil((fromMs + 1) / STEP_MS) * STEP_MS;
  const limit = fromMs + 8 * DAY_MS;
  while (t <= limit) {
    if (isInWorkWindow(t, ww)) return t;
    t += STEP_MS;
  }
  return fromMs;
}

/**
 * First instant (minute boundary) strictly after `fromMs` that is outside the window.
 * Returns `fromMs` if it is already outside.
 */
export function nextWindowEnd(fromMs, ww) {
  if (!ww || !ww.enabled) return fromMs;
  if (!isInWorkWindow(fromMs, ww)) return fromMs;
  let t = Math.floor(fromMs / STEP_MS) * STEP_MS + STEP_MS;
  const limit = fromMs + 8 * DAY_MS;
  while (t <= limit) {
    if (!isInWorkWindow(t, ww)) return t;
    t += STEP_MS;
  }
  return limit;
}

/**
 * Estimate the wall-clock completion time for `remainingActiveMs` of active
 * writing time starting at `nowMs`, respecting the work window.
 */
export function estimateEnd(nowMs, remainingActiveMs, ww) {
  let remaining = Math.max(0, remainingActiveMs);
  if (remaining <= 0) return nowMs;
  if (!ww || !ww.enabled) return nowMs + remaining;
  let now = nowMs;
  for (let i = 0; i < 2000 && remaining > 0; i++) {
    if (isInWorkWindow(now, ww)) {
      const end = nextWindowEnd(now, ww);
      const available = end - now;
      if (remaining <= available) return now + remaining;
      remaining -= available;
      now = end;
    } else {
      const start = nextWindowStart(now, ww);
      if (start <= now) {
        // Should not happen, guard against pathological timezones.
        return now + remaining;
      }
      now = start;
    }
  }
  return now + remaining;
}
