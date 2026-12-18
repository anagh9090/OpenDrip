import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planDrip,
  replaySteps,
  applyOpToString,
  makeTypo,
  mulberry32,
  tokenize,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
  MIN_GAP_MS,
} from '../server/planner.js';

const ESSAY = `The development of the internet began in the late 1960s as a U.S. Department of Defense project called ARPANET. Initially designed to connect a handful of research universities, the network relied on packet-switching technology.

By the 1980s, the introduction of TCP/IP protocols standardized communication between diverse networks. Tim Berners-Lee's invention of the World Wide Web in 1989 transformed the internet from an academic tool into a public platform.

The rapid adoption of web browsers in the mid-1990s fueled an explosion of commercial and social activity, fundamentally reshaping how people communicate, learn, and conduct business around the world.`;

function assertValidSteps(steps, durationMs) {
  let prev = 0;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    assert.ok(Number.isInteger(s.a), 'a must be integer');
    assert.ok(s.a >= prev, 'steps must be ordered by active time');
    assert.ok(s.a <= durationMs, 'step beyond duration');
    assert.ok(s.lenBefore >= 0);
    if (i === 0) assert.equal(s.a, 0, 'first step runs immediately');
    if (i > 0) assert.ok(s.a - prev >= 0);
    prev = s.a;
  }
  if (steps.length > 1) assert.equal(steps[steps.length - 1].a, durationMs, 'last step lands at the end');
}

test('tokenize preserves text exactly', () => {
  const samples = ['Hello world.', '  leading and trailing  \n\n', 'One\nTwo\n\nThree', 'a', '   ', 'emoji 🚀 test… "quoted."'];
  for (const s of samples) {
    assert.equal(tokenize(s).map((t) => t.text).join(''), s);
  }
});

test('plan replays to the exact original text (chunk mode)', () => {
  let totalTypos = 0;
  for (const seed of [1, 2, 42, 1337, 987654]) {
    const dur = 60 * 60_000;
    const plan = planDrip({ text: ESSAY, durationMs: dur, seed, options: { wordByWord: false, typos: true, revisionSweep: true } });
    assert.equal(replaySteps(plan.steps), ESSAY);
    assertValidSteps(plan.steps, dur);
    assert.ok(plan.steps.length > 20);
    assert.equal(plan.meta.wordCount, ESSAY.trim().split(/\s+/).length);
    totalTypos += plan.meta.typoCount;
    assert.ok(plan.meta.revisionCount >= 1);
  }
  assert.ok(totalTypos >= 2, 'expected typos across seeds');
});

test('word-by-word mode yields one step per word (plus typos)', () => {
  const dur = 2 * 60 * 60_000;
  const plan = planDrip({ text: ESSAY, durationMs: dur, seed: 7, options: { wordByWord: true, typos: false, revisionSweep: false } });
  assert.equal(replaySteps(plan.steps), ESSAY);
  assert.equal(plan.steps.length, plan.meta.wordCount);
  assert.ok(plan.steps.every((s) => s.op === 'insert'));
  assertValidSteps(plan.steps, dur);
  // average gap ~ duration / words
  assert.ok(plan.steps[1].a > 1000);
});

test('typos insert wrong text, backspace it, then type the correct word', () => {
  const plan = planDrip({ text: ESSAY, durationMs: 30 * 60_000, seed: 3, options: { typos: true, revisionSweep: false } });
  const i = plan.steps.findIndex((s) => s.kind === 'typo');
  assert.ok(i >= 0, 'should contain a typo');
  const typo = plan.steps[i];
  const bs = plan.steps[i + 1];
  const fix = plan.steps[i + 2];
  assert.equal(bs.op, 'delete');
  assert.equal(bs.at, typo.at + typo.text.length - bs.len);
  assert.equal(fix.op, 'insert');
  assert.equal(fix.at, bs.at);
  assert.equal(replaySteps(plan.steps), ESSAY);
});

test('revision sweep removes and retypes words in the final phase', () => {
  const dur = 60 * 60_000;
  const plan = planDrip({ text: ESSAY, durationMs: dur, seed: 11, options: { typos: true, revisionSweep: true } });
  const revs = plan.steps.filter((s) => s.kind.startsWith('revise-'));
  assert.ok(revs.length >= 2);
  const firstRev = plan.steps.findIndex((s) => s.kind.startsWith('revise-'));
  assert.ok(plan.steps[firstRev].a >= dur * 0.9, 'revision sweep lives in the last part of the session');
  assert.equal(replaySteps(plan.steps), ESSAY);
  assertValidSteps(plan.steps, dur);
});

test('prefix is inserted before the draft and never counted as words', () => {
  const plan = planDrip({ text: 'Hello world.', durationMs: 5 * 60_000, seed: 5, prefix: '\n\n', options: { typos: false } });
  assert.equal(replaySteps(plan.steps), '\n\nHello world.');
  assert.equal(plan.meta.wordCount, 2);
  assert.equal(plan.steps[0].text.startsWith('\n\n'), true);
});

test('deterministic for a given seed and different across seeds', () => {
  const a = planDrip({ text: ESSAY, durationMs: 600_000, seed: 42 });
  const b = planDrip({ text: ESSAY, durationMs: 600_000, seed: 42 });
  const c = planDrip({ text: ESSAY, durationMs: 600_000, seed: 43 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.steps, c.steps);
});

test('short durations batch work so steps stay above the minimum gap', () => {
  const long = Array.from({ length: 1500 }, (_, i) => `word${i % 97}`).join(' ') + '.';
  for (const wordByWord of [false, true]) {
    const dur = MIN_DURATION_MS; // 1 minute
    const plan = planDrip({ text: long, durationMs: dur, seed: 9, options: { wordByWord, typos: true, revisionSweep: true } });
    assert.equal(replaySteps(plan.steps), long);
    assertValidSteps(plan.steps, dur);
    assert.ok(plan.steps.length <= Math.floor(dur / MIN_GAP_MS) + 2, `too many steps: ${plan.steps.length}`);
    assert.ok(plan.steps.length >= 10);
  }
});

test('gaps respect MIN_GAP_MS when there is room', () => {
  const dur = 30 * 60_000;
  const plan = planDrip({ text: ESSAY, durationMs: dur, seed: 21, options: { wordByWord: true, typos: true, revisionSweep: false } });
  for (let i = 1; i < plan.steps.length; i++) {
    assert.ok(plan.steps[i].a - plan.steps[i - 1].a >= MIN_GAP_MS - 1, `gap ${i} too small`);
  }
});

test('handles tiny drafts, unicode, and newlines', () => {
  const cases = ['Hi.', 'Hello', 'Line one\nLine two\n\nLine three.', 'Café ☕ déjà vu — “smart quotes” and an em-dash.', 'supercalifragilisticexpialidocious'];
  for (const text of cases) {
    const plan = planDrip({ text, durationMs: 5 * 60_000, seed: 4, options: { typos: true, revisionSweep: true } });
    assert.equal(replaySteps(plan.steps), text, `mismatch for ${JSON.stringify(text)}`);
    assertValidSteps(plan.steps, 5 * 60_000);
  }
});

test('rejects bad input', () => {
  assert.throws(() => planDrip({ text: '', durationMs: 600_000 }), /empty/i);
  assert.throws(() => planDrip({ text: '   \n ', durationMs: 600_000 }), /empty/i);
  assert.throws(() => planDrip({ text: 'Hello', durationMs: 1000 }), /at least/i);
  assert.throws(() => planDrip({ text: 'Hello', durationMs: MAX_DURATION_MS + 1 }), /large/i);
});

test('applyOpToString matches replay for arbitrary base content', () => {
  const base = 'Existing notes.\n';
  const plan = planDrip({ text: ESSAY, durationMs: 600_000, seed: 8, options: { typos: true, revisionSweep: true }, prefix: '\n\n' });
  let content = base;
  for (const step of plan.steps) content = applyOpToString(content, base.length, step);
  assert.equal(content, base + '\n\n' + ESSAY);
});

test('makeTypo always changes the word and keeps it similar', () => {
  const rng = mulberry32(99);
  for (const word of ['development', 'network', 'protocols', 'communication', 'Internet']) {
    for (let i = 0; i < 20; i++) {
      const typo = makeTypo(word, rng);
      assert.ok(typo && typo !== word);
      assert.ok(Math.abs(typo.length - word.length) <= 1);
    }
  }
  assert.equal(makeTypo('cat', rng), null);
});

test('typos are guaranteed for long drafts even with numbers and short words', () => {
  const text = `The development of the internet began in the late 1960s as a U.S. Department of Defense project called ARPANET. Initially designed to connect a handful of research universities, the network relied on packet-switching technology.

By the 1980s, the introduction of TCP/IP protocols standardized communication between diverse networks. Tim Berners-Lee's invention of the World Wide Web in 1989 transformed the internet from an academic tool into a public platform.

The rapid adoption of web browsers in the mid-1990s fueled an explosion of commercial and social activity, fundamentally reshaping how people communicate, learn, and conduct business around the world.`;
  for (let seed = 1; seed <= 80; seed++) {
    const plan = planDrip({ text, durationMs: 60_000, seed, options: { typos: true, revisionSweep: true } });
    assert.ok(plan.meta.typoCount >= 1, `seed ${seed} had no typos`);
    const kinds = new Set(plan.steps.map((s) => s.kind));
    assert.ok(kinds.has('typo') && kinds.has('backspace') && kinds.has('fix'), `seed ${seed} missing typo cycle`);
    assert.equal(replaySteps(plan.steps), text);
  }
});
