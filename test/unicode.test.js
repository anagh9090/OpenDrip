import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planDrip,
  replaySteps,
  makeTypo,
  mulberry32,
  tokenize,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
} from '../server/planner.js';
import {
  countChars,
  countWords,
  splitGraphemes,
  splitWordRun,
  takeGraphemes,
  truncateGraphemes,
} from '../server/util.js';
import { deriveTitle } from '../server/engine.js';

/* ----------------------------- grapheme helpers ---------------------------- */

test('characters are user-perceived graphemes, not UTF-16 code units', () => {
  const cases = [
    ['👨‍👩‍👧‍👦', 1],
    ['👍🏽', 1],
    ['🇮🇳', 1],
    ['1️⃣', 1],
    ['e\u0301', 1],
    ['नमस्ते', 3],
    ['你好', 2],
    ['Hello', 5],
    ['', 0],
  ];
  for (const [text, n] of cases) assert.equal(countChars(text), n, JSON.stringify(text));

  const mixed = 'a👨‍👩‍👧‍👦b🇮🇳c';
  assert.equal(takeGraphemes(mixed, 3), 'a👨‍👩‍👧‍👦b');
  assert.equal(takeGraphemes(mixed, 99), mixed);
  assert.equal(takeGraphemes('नमस्ते', 2), 'नम');
  assert.equal(truncateGraphemes('👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦', 2), '👨‍👩‍👧‍👦…');
  assert.equal(truncateGraphemes('short', 10), 'short');
  for (const text of [mixed, 'नमस्ते', '🇮🇳🇮🇳', '1️⃣2️⃣']) {
    for (const g of splitGraphemes(text)) assert.equal(g.isWellFormed(), true);
  }
});

test('word counting and token splitting cover unspaced scripts and emoji', () => {
  assert.equal(countWords('Hello world.'), 2);
  assert.equal(countWords('你好世界'), 4);
  assert.equal(countWords('Hello 👋🏽 world'), 3);
  assert.equal(countWords('🎉🎉🚀'), 3);
  assert.equal(countWords('नमस्ते दुनिया।'), 2);
  assert.equal(countWords('   \n '), 0);

  const runs = ['你好，世界。', '“你好”世界', 'Hello👋world', '👋🏽!', '🎉🎉', 'abc你好def', 'l’été—café', '1️⃣2️⃣'];
  for (const run of runs) assert.equal(splitWordRun(run).join(''), run, run);
  assert.deepEqual(splitWordRun('你好，世界。'), ['你', '好，', '世', '界。']);
  assert.deepEqual(splitWordRun('“你好”世界'), ['“你', '好”', '世', '界']);
  assert.deepEqual(splitWordRun('abc你好def'), ['abc', '你', '好', 'def']);
});

test('tokenize keeps every string intact and marks Unicode sentence ends', () => {
  const samples = [
    '',
    '   ',
    'Hello world.',
    '👨‍👩‍👧‍👦 🇮🇳 👍🏽',
    '你好，世界。今天',
    'नमस्ते दुनिया। अगला वाक्य।',
    'مرحبا بالعالم؟',
    'e\u0301le\u0300ve',
    'line one\r\n\r\nline two',
    '  leading and trailing  ',
  ];
  for (const s of samples) assert.equal(tokenize(s).map((t) => t.text).join(''), s, JSON.stringify(s));

  const hindi = tokenize('नमस्ते दुनिया। अगला');
  assert.equal(hindi[1].endsSentence, true);
  const zh = tokenize('你好。世界');
  assert.equal(zh[1].endsSentence, true);
  const arabic = tokenize('مرحبا بالعالم؟ كيف');
  assert.equal(arabic[1].endsSentence, true);
});

/* --------------------------------- planner --------------------------------- */

test('plans replay exactly for emoji, CJK, Indic, Arabic and combining-mark drafts', () => {
  const samples = [
    'Hello 👋🏽 world! 👨‍👩‍👧‍👦 🇮🇳 🎉',
    '你好，世界。今天天气很好，我们慢慢写字。',
    'नमस्ते दुनिया। यह एक परीक्षण है जो धीरे धीरे आता है।',
    'مرحبا بالعالم؟ كيف حالك اليوم۔',
    'e\u0301le\u0300ve cafe\u0301 nai\u0308ve — zoe\u0308’s re\u0301sume\u0301',
    '🎉🎉🚀',
  ];
  for (const text of samples) {
    for (const wordByWord of [false, true]) {
      const plan = planDrip({
        text,
        durationMs: 10 * 60_000,
        seed: 13,
        options: { wordByWord, typos: true, revisionSweep: true },
      });
      assert.equal(replaySteps(plan.steps), text);
      assert.equal(plan.meta.charCount, countChars(text));
      assert.equal(plan.meta.wordCount, countWords(text));

      // Every intermediate document state is well-formed text: no step ever
      // leaves half a surrogate pair behind.
      let state = '';
      for (const step of plan.steps) {
        state =
          step.op === 'insert'
            ? state.slice(0, step.at) + step.text + state.slice(step.at)
            : state.slice(0, step.at) + state.slice(step.at + step.len);
        assert.equal(state.isWellFormed(), true, `broken text at step ${JSON.stringify(step)}`);
      }
      assert.equal(state, text);
    }
  }
});

test('emoji and CJK drip one grapheme at a time', () => {
  const emoji = planDrip({
    text: '🎉🎉🚀',
    durationMs: 60_000,
    seed: 2,
    options: { wordByWord: true, typos: false, revisionSweep: false },
  });
  assert.deepEqual(emoji.steps.map((s) => s.text), ['🎉', '🎉', '🚀']);
  assert.equal(emoji.meta.wordCount, 3);
  assert.equal(emoji.meta.charCount, 3);

  const zh = planDrip({
    text: '你好，世界。',
    durationMs: 60_000,
    seed: 2,
    options: { wordByWord: true, typos: false, revisionSweep: false },
  });
  assert.deepEqual(zh.steps.map((s) => s.text), ['你', '好，', '世', '界。']);
  assert.equal(zh.meta.wordCount, 4);
  assert.equal(zh.meta.charCount, 6);
});

test('typos work across scripts without breaking graphemes', () => {
  const words = ['development', 'café', 'नमस्ते', 'अनुच्छेद', '你好世界', 'Привет', 'مرحبا', '日本語です', 'ελληνικά'];
  for (const word of words) {
    let found = null;
    for (let seed = 1; seed <= 60 && !found; seed++) {
      const typo = makeTypo(word, mulberry32(seed));
      if (typo) found = typo;
    }
    assert.ok(found, `no typo for ${word}`);
    assert.notEqual(found, word);
    assert.equal(found.isWellFormed(), true);
    assert.ok(!found.includes('\uFFFD'));
  }
  const rng = mulberry32(1);
  assert.equal(makeTypo('cat', rng), null);
  assert.equal(makeTypo('🎉🎉🎉', rng), null);
});

test('forced typos and revision sweeps work in non-Latin scripts', () => {
  const HINDI = 'यह एक छोटा सा अनुच्छेद है जो धीरे धीरे लिखा जा रहा है और हर शब्द अपनी जगह पर आता है। '.repeat(6);
  const RUSSIAN = 'Развитие интернета началось в конце шестидесятых годов как проект министерства обороны Соединённых Штатов. '.repeat(5);
  for (const text of [HINDI, RUSSIAN]) {
    for (let seed = 1; seed <= 4; seed++) {
      const plan = planDrip({ text, durationMs: 60 * 60_000, seed, options: { typos: true, revisionSweep: true } });
      assert.equal(replaySteps(plan.steps), text);
      assert.ok(plan.meta.typoCount >= 1, `seed ${seed} had no typo`);
      assert.ok(plan.meta.revisionCount >= 1, `seed ${seed} had no revision`);
    }
  }
});

/* --------------------------- no character ceiling -------------------------- */

test('drafts far beyond 200,000 characters plan and replay exactly', () => {
  const text = 'word '.repeat(42_000).trim();
  assert.ok(text.length > 200_000);
  const durationMs = MIN_DURATION_MS;
  const plan = planDrip({ text, durationMs, seed: 3, options: { typos: true, revisionSweep: false } });
  assert.equal(replaySteps(plan.steps), text);
  assert.equal(plan.meta.wordCount, 42_000);
  assert.equal(plan.meta.charCount, countChars(text));
  assert.ok(plan.steps.length <= Math.floor(durationMs / 180) + 4, `too many steps: ${plan.steps.length}`);
});

test('book-length drafts stay within the plan step budget', () => {
  const text = 'word '.repeat(150_000).trim();
  const durationMs = MAX_DURATION_MS;
  const plan = planDrip({ text, durationMs, seed: 5, options: { typos: false, revisionSweep: false } });
  assert.equal(plan.meta.wordCount, 150_000);
  assert.ok(plan.steps.length > 1000);
  assert.ok(plan.steps.length <= 20_000, `too many steps: ${plan.steps.length}`);
  assert.equal(plan.steps[plan.steps.length - 1].a, durationMs);
});

/* -------------------------------- titles ---------------------------------- */

test('titles truncate on grapheme boundaries and keep emoji intact', () => {
  const family = '👨‍👩‍👧‍👦';
  const title = deriveTitle(`${family.repeat(70)}\nrest`);
  assert.ok(countChars(title) <= 60);
  assert.equal(title.endsWith('…'), true);
  assert.equal(title.isWellFormed(), true);
  assert.equal(countChars(title), 60);

  assert.equal(deriveTitle('\n\n  Hello 👋🏽 world  \nsecond'), 'Hello 👋🏽 world');
  assert.equal(deriveTitle('   \n  '), 'Untitled drip');

  const cjk = deriveTitle('你好'.repeat(40));
  assert.ok(countChars(cjk) <= 60);
  assert.equal(cjk.endsWith('…'), true);
  assert.equal(cjk.isWellFormed(), true);
});
