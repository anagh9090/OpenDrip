import { randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export function nowMs() {
  return Date.now();
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

export function safeJsonParse(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/* ------------------------- Unicode text handling ------------------------- */
/*
 * OpenDrip treats a "character" the way a reader does: one user-perceived
 * glyph (grapheme cluster). Emoji with skin tones or ZWJ sequences, flags,
 * combining accents and Indic vowel signs each count as one character, and
 * never get split down the middle by limits, titles, typos or revisions.
 */

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Scripts and symbols that are typed and counted one grapheme at a time. */
const SPLITTABLE_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;
const WORD_CONTENT_RE = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;

function segmentsOf(text) {
  if (graphemeSegmenter) return graphemeSegmenter.segment(text);
  return Array.from(text, (segment, index) => ({ segment, index }));
}

/** Split text into user-perceived characters (grapheme clusters). */
export function splitGraphemes(text) {
  const s = String(text ?? '');
  const out = [];
  for (const { segment } of segmentsOf(s)) out.push(segment);
  return out;
}

/** Number of user-perceived characters in `text` (emoji count as one). */
export function countChars(text) {
  const s = String(text ?? '');
  let n = 0;
  for (const _ of segmentsOf(s)) n++;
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

/** Trim `text` to at most `max` graphemes, appending an ellipsis if cut. */
export function truncateGraphemes(text, max) {
  const s = String(text ?? '');
  const limit = Math.max(1, Math.floor(Number(max) || 0));
  if (countChars(s) <= limit) return s;
  return `${takeGraphemes(s, limit - 1).trimEnd()}…`;
}

/** True when a token contains something word-like (a letter, digit or emoji). */
export function hasWordContent(text) {
  return WORD_CONTENT_RE.test(text);
}

/**
 * Split one whitespace-free run into typing tokens: Han/Kana characters and
 * emoji become their own tokens (so unspaced scripts and emoji strings still
 * drip one character at a time), while adjacent punctuation hangs onto its
 * neighbour. Joining the result always reproduces `run` exactly.
 */
export function splitWordRun(run) {
  const s = String(run ?? '');
  if (!SPLITTABLE_RE.test(s)) return [s];
  const parts = [];
  let buf = '';
  let open = false; // buf starts with a split token and may absorb trailing punctuation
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
 * Count words the same way the planner tokenizes them: whitespace-delimited
 * words, plus one word per Han/Kana character and per emoji.
 */
export function countWords(text) {
  const runs = String(text ?? '').match(/\S+/g) ?? [];
  let total = 0;
  for (const run of runs) {
    for (const piece of splitWordRun(run)) if (hasWordContent(piece)) total++;
  }
  return total;
}

export function slugifyFilename(name) {
  const cleaned = String(name || 'document')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return takeGraphemes(cleaned || 'document', 80).trim() || 'document';
}

export function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

/** URL-safe random identifier (base64url, ~12 chars for 9 bytes). */
export function randomId(bytes = 9) {
  return randomBytes(bytes).toString('base64url');
}

/** Cryptographically strong 32-bit seed for the planner PRNG. */
export function randomSeed() {
  return randomBytes(4).readUInt32BE(0);
}
