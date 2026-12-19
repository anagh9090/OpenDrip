/**
 * OpenDrip planner — pure, deterministic scheduling.
 *
 * Turns a draft into an ordered list of steps:
 *   { a, op: 'insert' | 'delete', at, text | len, lenBefore, kind, wordsAfter }
 *
 * `a` is the active writing time (ms since the drip started, excluding pauses
 * and time outside the work window) at which the step should run.
 * `at` is an index relative to the start of the region OpenDrip owns in the
 * target document (the prefix + the draft). `lenBefore` is the region length
 * before the step, which lets the engine resolve absolute document indexes.
 *
 * The planner never changes the author's words: after replaying every step the
 * region is exactly `prefix + text`.
 */

import {
  countChars,
  countWords,
  hasWordContent,
  splitGraphemes,
  splitWordRun,
} from './util.js';

export const MIN_DURATION_MS = 60_000;
export const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_GAP_MS = 180;
/** Upper bound on steps in one plan so even book-length drafts stay quick. */
const MAX_PLAN_STEPS = 20_000;

export const DEFAULT_OPTIONS = Object.freeze({
  wordByWord: false,
  typos: true,
  revisionSweep: false,
});

export const DURATION_PRESETS = Object.freeze([
  { label: '30m', ms: 30 * 60_000 },
  { label: '1h', ms: 60 * 60_000 },
  { label: '2h', ms: 2 * 60 * 60_000 },
  { label: '6h', ms: 6 * 60 * 60_000 },
  { label: '12h', ms: 12 * 60 * 60_000 },
  { label: '1d', ms: 24 * 60 * 60_000 },
  { label: '3d', ms: 3 * 24 * 60 * 60_000 },
  { label: '7d', ms: 7 * 24 * 60 * 60_000 },
]);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Tokenizing                                                          */
/* ------------------------------------------------------------------ */

/** Closing punctuation allowed after a sentence-ending mark. */
const SENTENCE_END_RE = /[.!?…。！？｡।॥؟۔።፧]["'”’»)\]）】」』]*$/u;

function refreshToken(tok) {
  const lineBreaks = (tok.ws.match(/\n/g) || []).length;
  tok.endsLine = lineBreaks > 0;
  tok.endsParagraph = lineBreaks >= 2;
  tok.endsSentence = tok.endsParagraph || tok.endsLine || SENTENCE_END_RE.test(tok.word);
}

function makeToken(word, ws, lead = '') {
  const tok = {
    word,
    ws,
    lead,
    text: lead + word + ws,
    words: hasWordContent(word) ? 1 : 0,
    endsSentence: false,
    endsParagraph: false,
    endsLine: false,
  };
  refreshToken(tok);
  return tok;
}

/**
 * Split text into tokens that each hold one word plus its trailing whitespace.
 * Leading whitespace is attached to the first token; whitespace-only text
 * yields a single whitespace token. Space-separated scripts stay whole;
 * Han/Kana characters and emoji are split into one token per grapheme, with
 * punctuation kept beside its neighbour. Joining token.text always reproduces
 * text exactly.
 */
export function tokenize(text) {
  const raw = String(text).match(/\s+|\S+/g) ?? [];
  const tokens = [];
  let pending = '';
  for (const part of raw) {
    if (/^\s+$/.test(part)) {
      pending += part;
      continue;
    }
    const pieces = splitWordRun(part);
    for (let i = 0; i < pieces.length; i++) {
      if (!tokens.length) {
        tokens.push(makeToken(pieces[i], '', pending));
        pending = '';
        continue;
      }
      if (i === 0 && pending) {
        const prev = tokens[tokens.length - 1];
        prev.ws += pending;
        prev.text = prev.lead + prev.word + prev.ws;
        refreshToken(prev);
        pending = '';
      }
      tokens.push(makeToken(pieces[i], '', ''));
    }
  }
  if (pending) {
    if (tokens.length) {
      const last = tokens[tokens.length - 1];
      last.ws += pending;
      last.text = last.lead + last.word + last.ws;
      refreshToken(last);
    } else {
      tokens.push({ word: '', ws: pending, lead: '', text: pending, words: 0, endsSentence: false, endsParagraph: false, endsLine: false });
    }
  }
  return tokens;
}

/**
 * Group tokens into typing units.
 *  - chunkMode=false: one unit per token (word-by-word playback).
 *  - chunkMode=true: short natural bursts of up to `maxWords` words, always
 *    breaking at sentence/paragraph boundaries and sometimes earlier.
 */
export function buildUnits(tokens, { chunkMode, maxWords, rng }) {
  const units = [];
  if (!chunkMode) {
    for (const tok of tokens) {
      units.push({
        text: tok.text,
        words: tok.words,
        endsSentence: tok.endsSentence,
        endsParagraph: tok.endsParagraph,
        endsLine: tok.endsLine,
        wordSpans: tok.words ? [{ offset: tok.lead.length, word: tok.word }] : [],
      });
    }
    return units;
  }
  let cur = null;
  const flush = () => {
    if (cur) {
      units.push(cur);
      cur = null;
    }
  };
  for (const tok of tokens) {
    if (!cur) {
      cur = { text: '', words: 0, endsSentence: false, endsParagraph: false, endsLine: false, wordSpans: [] };
    }
    if (tok.words) {
      cur.wordSpans.push({ offset: cur.text.length + tok.lead.length, word: tok.word });
      cur.words += tok.words;
    }
    cur.text += tok.text;
    cur.endsSentence = tok.endsSentence;
    cur.endsParagraph = tok.endsParagraph;
    cur.endsLine = tok.endsLine;
    let close = false;
    if (tok.endsSentence || tok.endsParagraph || tok.endsLine) close = true;
    else if (cur.words >= maxWords) close = true;
    else if (maxWords <= 5 && cur.words >= 3 && rng() < 0.26) close = true;
    if (close) flush();
  }
  flush();
  return units;
}

/* ------------------------------------------------------------------ */
/* Typos                                                               */
/* ------------------------------------------------------------------ */

const NEIGHBORS = {
  a: 's', b: 'v', c: 'x', d: 'f', e: 'r', f: 'd', g: 'h', h: 'g', i: 'o', j: 'k',
  k: 'j', l: 'k', m: 'n', n: 'm', o: 'p', p: 'o', q: 'w', r: 'e', s: 'a', t: 'y',
  u: 'i', v: 'c', w: 'q', x: 'z', y: 't', z: 'x',
};

/** Number of Unicode letters in a word (a conjunct cluster can hold several). */
function letterCount(word) {
  return (String(word).match(/\p{L}/gu) || []).length;
}

/**
 * Produce a plausible misspelling of `word` (never equal to the original).
 * Works on grapheme clusters so accents, Indic vowel signs and other
 * combining marks are never torn off or corrupted. Keyboard-neighbour
 * substitutions apply to Latin letters; every script can swap, double or
 * drop a letter cluster.
 */
export function makeTypo(word, rng) {
  const clusters = splitGraphemes(word);
  const letterIdx = [];
  for (let i = 0; i < clusters.length; i++) if (/\p{L}/u.test(clusters[i])) letterIdx.push(i);
  if (letterCount(word) < 4 || letterIdx.length < 2) return null;
  const modes = ['swap', 'double', 'drop', 'key'];
  for (let attempt = 0; attempt < 12; attempt++) {
    const mode = modes[Math.floor(rng() * modes.length)];
    const copy = clusters.slice();
    if (mode === 'swap') {
      const candidates = [];
      for (let i = 0; i < copy.length - 1; i++) {
        if (
          /\p{L}/u.test(copy[i]) &&
          /\p{L}/u.test(copy[i + 1]) &&
          copy[i].toLowerCase() !== copy[i + 1].toLowerCase()
        ) {
          candidates.push(i);
        }
      }
      if (!candidates.length) continue;
      const i = candidates[Math.floor(rng() * candidates.length)];
      [copy[i], copy[i + 1]] = [copy[i + 1], copy[i]];
    } else if (mode === 'double') {
      const i = letterIdx[Math.floor(rng() * letterIdx.length)];
      copy.splice(i, 0, copy[i]);
    } else if (mode === 'drop') {
      if (letterIdx.length <= 2) continue;
      const i = letterIdx[Math.floor(rng() * letterIdx.length)];
      copy.splice(i, 1);
    } else {
      const i = letterIdx[Math.floor(rng() * letterIdx.length)];
      const lower = copy[i].toLowerCase();
      const nb = NEIGHBORS[lower];
      if (!nb) continue;
      copy[i] = copy[i] === lower ? nb : nb.toUpperCase();
    }
    const out = copy.join('');
    if (out !== word) return out;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Timing helpers                                                      */
/* ------------------------------------------------------------------ */

function pauseExtra(unit, rng) {
  // Extra pause after a unit, as a multiple of the unit's typing weight.
  let f;
  if (unit.endsParagraph) f = 1.6 + rng() * 2.8;
  else if (unit.endsLine) f = 1.2 + rng() * 1.6;
  else if (unit.endsSentence) f = 0.9 + rng() * 1.6;
  else f = 0.05 + rng() * 0.3;
  const thinkChance = unit.endsSentence || unit.endsParagraph ? 0.13 : 0.045;
  if (rng() < thinkChance) f += 3 + rng() * 8; // a longer "thinking" pause
  return f;
}

/**
 * Spread `totalMs` across `weights` with every gap at least `minGap` when the
 * budget allows it. Rhythm (relative weights) is preserved.
 */
export function distribute(weights, totalMs, minGap) {
  const n = weights.length;
  if (n === 0) return [];
  const total = Math.max(0, totalMs);
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  const minTotal = n * minGap;
  if (total <= minTotal || sum <= 0) return weights.map(() => total / n);
  const flex = total - minTotal;
  return weights.map((w) => minGap + (flex * Math.max(0, w)) / sum);
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

function buildActions(units, { rng, typos, revisionSweep, prefix, normalized, wordCount, chunkMode }) {
  const actions = [];
  let modelLen = 0; // length of the region inserted so far
  let wordsTyped = 0;
  let pendingPause = 0;
  let first = true;
  let typoCount = 0;

  // Longer drafts always get at least one typo when typos are enabled, so the
  // feature is reliably present rather than left to chance.
  let forcedTypoIndex = -1;
  if (typos && wordCount >= 40) {
    const eligible = [];
    for (let i = 1; i < units.length; i++) {
      const u = units[i];
      if (u.words > 0 && u.wordSpans.some((w) => letterCount(w.word) >= 4)) eligible.push(i);
    }
    if (eligible.length) forcedTypoIndex = eligible[Math.floor(rng() * eligible.length)];
  }

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const typeW = Math.max(1.0, unit.words * 1.0 + unit.text.length * 0.035) * (0.85 + rng() * 0.3);
    const gapBefore = first ? 0 : typeW + pendingPause;
    // The separator prefix rides along with the very first insert.
    const unitText = first ? prefix + unit.text : unit.text;

    let typoPlan = null;
    if (typos && !first && unit.words > 0) {
      const prob = chunkMode ? 0.075 : 0.02;
      if (i === forcedTypoIndex || rng() < prob) {
        const candidates = unit.wordSpans.filter((w) => letterCount(w.word) >= 4);
        if (candidates.length) {
          const pick = candidates[Math.floor(rng() * candidates.length)];
          const typoWord = makeTypo(pick.word, rng);
          if (typoWord) typoPlan = { pick, typoWord };
        }
      }
    }

    if (typoPlan) {
      const { pick, typoWord } = typoPlan;
      const before = unit.text.slice(0, pick.offset);
      const after = unit.text.slice(pick.offset + pick.word.length);
      const beforeWords = countWords(before);
      const w1 = Math.max(0.4, gapBefore * 0.55);
      const w2 = Math.max(0.25, typeW * (0.35 + rng() * 0.45));
      const w3 = Math.max(0.4, gapBefore * 0.45);
      const t1 = before + typoWord;
      actions.push({ op: 'insert', at: modelLen, text: t1, lenBefore: modelLen, kind: 'typo', wordsAfter: wordsTyped + beforeWords, weight: w1, phase: 'main' });
      modelLen += t1.length;
      actions.push({ op: 'delete', at: modelLen - typoWord.length, len: typoWord.length, lenBefore: modelLen, kind: 'backspace', wordsAfter: wordsTyped + beforeWords, weight: w2, phase: 'main' });
      modelLen -= typoWord.length;
      const t3 = pick.word + after;
      actions.push({ op: 'insert', at: modelLen, text: t3, lenBefore: modelLen, kind: 'fix', wordsAfter: wordsTyped + unit.words, weight: w3, phase: 'main' });
      modelLen += t3.length;
      typoCount++;
    } else {
      actions.push({ op: 'insert', at: modelLen, text: unitText, lenBefore: modelLen, kind: 'text', wordsAfter: wordsTyped + unit.words, weight: gapBefore, phase: 'main' });
      modelLen += unitText.length;
    }

    pendingPause = typeW * pauseExtra(unit, rng);
    wordsTyped += unit.words;
    first = false;
  }

  /* ---------------- End-of-session revision sweep ---------------- */
  let revisionCount = 0;
  if (revisionSweep && wordCount >= 30) {
    const candidates = [];
    let idx = 0;
    for (const m of normalized.matchAll(/(?<![\p{L}\p{M}\p{N}])[\p{L}\p{M}]+(?:['’\-][\p{L}\p{M}]+)*/gu)) {
      idx++;
      const word = m[0];
      if (idx <= 2 || letterCount(word) < 4) continue;
      candidates.push({ at: prefix.length + m.index, word });
    }
    if (candidates.length) {
      const nRev = Math.min(4, Math.max(1, Math.ceil(wordCount / 180)), candidates.length);
      const shuffled = candidates.slice();
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const minDist = Math.max(30, Math.floor((prefix.length + normalized.length) / 14));
      const chosen = [];
      for (const c of shuffled) {
        if (chosen.length >= nRev) break;
        if (chosen.every((o) => Math.abs(o.at - c.at) >= minDist)) chosen.push(c);
      }
      if (chosen.length < nRev) {
        for (const c of shuffled) {
          if (chosen.length >= nRev) break;
          if (!chosen.includes(c)) chosen.push(c);
        }
      }
      chosen.sort((a, b) => a.at - b.at);
      for (const c of chosen) {
        const L = c.word.length;
        actions.push({ op: 'delete', at: c.at, len: L, lenBefore: modelLen, kind: 'revise-delete', wordsAfter: wordCount, weight: 0.9 + rng() * 0.9, phase: 'tail' });
        modelLen -= L;
        const typo = typos && rng() < 0.35 ? makeTypo(c.word, rng) : null;
        if (typo) {
          actions.push({ op: 'insert', at: c.at, text: typo, lenBefore: modelLen, kind: 'revise-typo', wordsAfter: wordCount, weight: 0.35 + rng() * 0.35, phase: 'tail' });
          modelLen += typo.length;
          actions.push({ op: 'delete', at: c.at, len: typo.length, lenBefore: modelLen, kind: 'revise-backspace', wordsAfter: wordCount, weight: 0.3 + rng() * 0.3, phase: 'tail' });
          modelLen -= typo.length;
        }
        actions.push({ op: 'insert', at: c.at, text: c.word, lenBefore: modelLen, kind: 'revise-insert', wordsAfter: wordCount, weight: 0.35 + rng() * 0.4, phase: 'tail' });
        modelLen += L;
        revisionCount++;
      }
    }
  }

  return { actions, typoCount, revisionCount };
}

function finalizePlan(actions, durationMs, meta) {
  const n = actions.length;
  const mainCount = actions.filter((a) => a.phase === 'main').length;
  const tailCount = n - mainCount;
  const hasTail = tailCount > 0;
  const mainShare = hasTail ? 0.93 : 1;
  const times = new Array(n).fill(0);

  if (n > 1) {
    const mainGaps = [];
    for (let i = 1; i < mainCount; i++) mainGaps.push(Math.max(0.001, actions[i].weight));
    const tailGaps = [];
    for (let i = mainCount; i < n; i++) tailGaps.push(Math.max(0.001, actions[i].weight));
    const mainBudget = durationMs * mainShare;
    const tailBudget = durationMs * (1 - mainShare);
    const mainMin = mainGaps.length ? Math.min(MIN_GAP_MS, (mainBudget / mainGaps.length) * 0.85) : 0;
    const tailMin = tailGaps.length ? Math.min(120, (tailBudget / tailGaps.length) * 0.85) : 0;
    const mainMs = distribute(mainGaps, mainBudget, mainMin);
    const tailMs = distribute(tailGaps, tailBudget, tailMin);
    let t = 0;
    for (let i = 0; i < mainMs.length; i++) {
      t += mainMs[i];
      times[i + 1] = t;
    }
    for (let i = 0; i < tailMs.length; i++) {
      t += tailMs[i];
      times[mainCount + i] = t;
    }
  }

  let prev = 0;
  for (let i = 0; i < n; i++) {
    let v = Math.round(times[i]);
    if (v < prev) v = prev;
    if (v > durationMs) v = durationMs;
    times[i] = v;
    prev = v;
  }
  if (n > 1) times[n - 1] = durationMs;

  const steps = actions.map((act, i) => {
    const step = {
      a: times[i],
      op: act.op,
      at: act.at,
      lenBefore: act.lenBefore,
      kind: act.kind,
      wordsAfter: act.wordsAfter,
    };
    if (act.op === 'insert') step.text = act.text;
    else step.len = act.len;
    return step;
  });
  return { steps, meta };
}

/**
 * Build a full drip plan.
 *
 * @param {object} input
 * @param {string} input.text       The author's draft (required, non-empty).
 * @param {number} input.durationMs Active writing duration (1 minute – 30 days).
 * @param {number} [input.seed]     PRNG seed; same seed + input = same plan.
 * @param {object} [input.options]  { wordByWord, typos, revisionSweep }
 * @param {string} [input.prefix]   Separator inserted before the draft (e.g. "\n\n").
 */
export function planDrip({ text, durationMs, seed = 1, options = {}, prefix = '' }) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const dur = Math.round(Number(durationMs));
  if (!Number.isFinite(dur) || dur < MIN_DURATION_MS) {
    throw new Error(`durationMs must be at least ${MIN_DURATION_MS}`);
  }
  if (dur > MAX_DURATION_MS) throw new Error('durationMs is too large');
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) throw new Error('Draft is empty');
  const tokens = tokenize(normalized);
  const wordCount = tokens.reduce((n, t) => n + t.words, 0);
  const maxActions = Math.max(2, Math.min(Math.floor(dur / MIN_GAP_MS), MAX_PLAN_STEPS));

  let actions = null;
  let built = null;
  let maxWords = opts.wordByWord ? 1 : 5;
  let attempt = 0;
  for (; attempt < 16; attempt++) {
    const uRng = mulberry32((seed ^ Math.imul(attempt + 1, 0x85ebca6b)) >>> 0);
    const aRng = mulberry32((seed ^ Math.imul(attempt + 1, 0x9e3779b1)) >>> 0);
    const chunkMode = !opts.wordByWord || maxWords > 1;
    const units = buildUnits(tokens, { chunkMode, maxWords, rng: uRng });
    built = buildActions(units, {
      rng: aRng,
      typos: opts.typos && attempt < 8,
      revisionSweep: opts.revisionSweep,
      prefix,
      normalized,
      wordCount,
      chunkMode,
    });
    actions = built.actions;
    if (actions.length <= maxActions) break;
    const target = Math.max(1, maxActions - Math.max(4, Math.floor(maxActions * 0.08)));
    maxWords = Math.max(maxWords + 1, Math.ceil(wordCount / target));
  }

  return finalizePlan(actions, dur, {
    wordCount,
    charCount: countChars(normalized),
    durationMs: dur,
    prefix,
    options: opts,
    seed,
    actionCount: actions.length,
    typoCount: built.typoCount,
    revisionCount: built.revisionCount,
    chunkWords: maxWords,
    attempts: attempt + 1,
  });
}

/**
 * Apply a step/op to a plain string. `regionStart` is the absolute offset in
 * the string where OpenDrip's region begins (i.e. base content length).
 */
export function applyOpToString(content, regionStart, op) {
  const abs = regionStart + op.at;
  if (op.op === 'insert') {
    return content.slice(0, abs) + op.text + content.slice(abs);
  }
  return content.slice(0, abs) + content.slice(abs + op.len);
}

/**
 * Replay a list of steps on an empty region; used by tests.
 * (`prefix`, if any, is already part of the first insert step.)
 */
export function replaySteps(steps) {
  let region = '';
  for (const step of steps) {
    const abs = step.at;
    if (step.op === 'insert') region = region.slice(0, abs) + step.text + region.slice(abs);
    else region = region.slice(0, abs) + region.slice(abs + step.len);
  }
  return region;
}
