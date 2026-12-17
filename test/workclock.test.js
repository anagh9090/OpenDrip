import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isInWorkWindow,
  nextWindowStart,
  nextWindowEnd,
  estimateEnd,
  normalizeWorkWindow,
  parseHHMM,
  minuteOfDay,
} from '../server/workclock.js';

const utc = (iso) => Date.parse(iso);

test('parseHHMM validates', () => {
  assert.equal(parseHHMM('09:30'), 570);
  assert.equal(parseHHMM('23:59'), 1439);
  assert.equal(parseHHMM('00:00'), 0);
  assert.equal(parseHHMM('24:00'), null);
  assert.equal(parseHHMM('9:30'), null);
  assert.equal(parseHHMM('noon'), null);
});

test('normalizeWorkWindow', () => {
  assert.equal(normalizeWorkWindow(null), null);
  assert.equal(normalizeWorkWindow({ enabled: false, start: '09:00', end: '17:00' }), null);
  const ww = normalizeWorkWindow({ enabled: true, start: '09:00', end: '17:00', tz: 'Asia/Kolkata' });
  assert.deepEqual(ww, { enabled: true, start: '09:00', end: '17:00', tz: 'Asia/Kolkata' });
  assert.throws(() => normalizeWorkWindow({ enabled: true, start: '9:00', end: '17:00' }), /start/i);
  assert.throws(() => normalizeWorkWindow({ enabled: true, start: '09:00', end: '09:00' }), /different/i);
  assert.throws(() => normalizeWorkWindow({ enabled: true, start: '09:00', end: '17:00', tz: 'Mars/Olympus' }), /timezone/i);
});

test('minuteOfDay respects timezone', () => {
  const t = utc('2026-01-15T03:30:00Z');
  assert.equal(minuteOfDay(t, 'UTC'), 3 * 60 + 30);
  assert.equal(minuteOfDay(t, 'Asia/Kolkata'), 9 * 60); // UTC+5:30
  assert.equal(minuteOfDay(t, 'America/New_York'), 22 * 60 + 30); // UTC-5 previous day
});

test('daytime work window membership', () => {
  const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'UTC' };
  assert.equal(isInWorkWindow(utc('2026-03-02T08:59:59Z'), ww), false);
  assert.equal(isInWorkWindow(utc('2026-03-02T09:00:00Z'), ww), true);
  assert.equal(isInWorkWindow(utc('2026-03-02T16:59:59Z'), ww), true);
  assert.equal(isInWorkWindow(utc('2026-03-02T17:00:00Z'), ww), false);
});

test('overnight work window membership', () => {
  const ww = { enabled: true, start: '22:00', end: '06:00', tz: 'UTC' };
  assert.equal(isInWorkWindow(utc('2026-03-02T21:59:00Z'), ww), false);
  assert.equal(isInWorkWindow(utc('2026-03-02T22:00:00Z'), ww), true);
  assert.equal(isInWorkWindow(utc('2026-03-03T05:59:00Z'), ww), true);
  assert.equal(isInWorkWindow(utc('2026-03-03T06:00:00Z'), ww), false);
  assert.equal(isInWorkWindow(utc('2026-03-03T12:00:00Z'), ww), false);
});

test('nextWindowStart / nextWindowEnd', () => {
  const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'UTC' };
  const t = utc('2026-03-02T12:00:00Z');
  assert.equal(nextWindowStart(t, ww), t);
  assert.equal(nextWindowEnd(t, ww), utc('2026-03-02T17:00:00Z'));
  assert.equal(nextWindowStart(utc('2026-03-02T18:15:00Z'), ww), utc('2026-03-03T09:00:00Z'));
  assert.equal(nextWindowEnd(utc('2026-03-02T18:15:00Z'), ww), utc('2026-03-02T18:15:00Z'));
});

test('estimateEnd without a window is trivial', () => {
  const t = utc('2026-03-02T12:00:00Z');
  assert.equal(estimateEnd(t, 30 * 60_000, null), t + 30 * 60_000);
});

test('estimateEnd fits remaining work into the current window', () => {
  const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'UTC' };
  const t = utc('2026-03-02T16:00:00Z');
  assert.equal(estimateEnd(t, 30 * 60_000, ww), utc('2026-03-02T16:30:00Z'));
});

test('estimateEnd spills over to the next day and skips the night', () => {
  const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'UTC' };
  const t = utc('2026-03-02T16:00:00Z'); // 1h left today, 1h more needed
  assert.equal(estimateEnd(t, 2 * 60 * 60_000, ww), utc('2026-03-03T10:00:00Z'));
  // Starting outside the window waits for the next opening.
  assert.equal(estimateEnd(utc('2026-03-02T20:00:00Z'), 60 * 60_000, ww), utc('2026-03-03T10:00:00Z'));
});

test('estimateEnd handles multi-day drips', () => {
  const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'UTC' };
  const t = utc('2026-03-02T09:00:00Z');
  // 8h per day; 20h of work = 2 full days + 4h on day three.
  assert.equal(estimateEnd(t, 20 * 60 * 60_000, ww), utc('2026-03-04T13:00:00Z'));
});

test('estimateEnd respects timezone offsets', () => {
  const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'Asia/Kolkata' };
  // 09:00 IST = 03:30 UTC
  assert.equal(estimateEnd(utc('2026-03-02T03:30:00Z'), 60 * 60_000, ww), utc('2026-03-02T04:30:00Z'));
  assert.equal(estimateEnd(utc('2026-03-02T02:00:00Z'), 60 * 60_000, ww), utc('2026-03-02T04:30:00Z'));
});
