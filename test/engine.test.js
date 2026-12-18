import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../server/db.js';
import { createEngine, computePrefix } from '../server/engine.js';
import { extractDocState, GoogleError, parseGoogleDocId } from '../server/google.js';

const DRAFT = `The development of the internet began in the late 1960s as a U.S. Department of Defense project called ARPANET. Initially designed to connect a handful of research universities, the network relied on packet-switching technology.

By the 1980s, the introduction of TCP/IP protocols standardized communication between diverse networks. Tim Berners-Lee's invention of the World Wide Web in 1989 transformed the internet from an academic tool into a public platform.

The rapid adoption of web browsers in the mid-1990s fueled an explosion of commercial and social activity, fundamentally reshaping how people communicate, learn, and conduct business around the world.`;

function makeClock(startIso = '2026-03-02T12:00:00Z') {
  let t = Date.parse(startIso);
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    jumpTo: (iso) => {
      t = Date.parse(iso);
    },
  };
}

function makeHarness({ startIso } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendrip-test-'));
  const store = new Store(dir);
  const clock = makeClock(startIso);
  return {
    dir,
    store,
    clock,
    cleanup() {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Convert a plain string (including trailing newlines) into a fake Docs API document. */
function docFromText(documentId, title, text) {
  const content = [];
  let index = 1;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      const piece = text.slice(start, i + 1);
      content.push({
        startIndex: index,
        endIndex: index + piece.length,
        paragraph: { elements: [{ startIndex: index, endIndex: index + piece.length, textRun: { content: piece } }] },
      });
      index += piece.length;
      start = i + 1;
    }
  }
  if (start < text.length) {
    const piece = text.slice(start);
    content.push({
      startIndex: index,
      endIndex: index + piece.length,
      paragraph: { elements: [{ startIndex: index, endIndex: index + piece.length, textRun: { content: piece } }] },
    });
  }
  return { documentId, title, body: { content } };
}

function makeStubGoogle({ docs = {} } = {}) {
  const state = {
    docs: new Map(),
    nextId: 1,
    calls: [],
    failInserts: 0,
    connected: true,
  };
  for (const [id, { title, text }] of Object.entries(docs)) {
    state.docs.set(id, { documentId: id, title, text });
  }
  const google = {
    state,
    isConfigured: () => true,
    isConnected: () => state.connected,
    parseDocId: parseGoogleDocId,
    extractDocState,
    async createDocument(title) {
      const id = `gdoc${state.nextId++}`;
      state.docs.set(id, { documentId: id, title, text: '\n' });
      state.calls.push({ method: 'createDocument', id, title });
      return { documentId: id, title };
    },
    async getDocument(docId) {
      const d = state.docs.get(docId);
      if (!d) throw new GoogleError('Google Doc not found, or this account does not have access to it.', { status: 404, code: 'api' });
      return docFromText(d.documentId, d.title, d.text);
    },
    async getDocumentMeta(docId) {
      const d = state.docs.get(docId);
      if (!d) throw new GoogleError('Google Doc not found', { status: 404, code: 'api' });
      return { documentId: d.documentId, title: d.title };
    },
    async insertText(docId, index, text) {
      if (state.failInserts > 0) {
        state.failInserts--;
        throw new GoogleError('Simulated Docs API failure', { status: 500, code: 'api' });
      }
      const d = state.docs.get(docId);
      d.text = d.text.slice(0, index - 1) + text + d.text.slice(index - 1);
      state.calls.push({ method: 'insertText', docId, index, text });
    },
    async deleteRange(docId, startIndex, endIndex) {
      const d = state.docs.get(docId);
      d.text = d.text.slice(0, startIndex - 1) + d.text.slice(endIndex - 1);
      state.calls.push({ method: 'deleteRange', docId, startIndex, endIndex });
    },
  };
  return google;
}

async function runFor(engine, clock, ms, step = 250) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    clock.advance(step);
    await engine.tick();
  }
}

async function runUntilDone(engine, clock, maxMs, step = 250) {
  let elapsed = 0;
  while (elapsed < maxMs) {
    clock.advance(step);
    await engine.tick();
    elapsed += step;
    const running = engine.listDrips().filter((d) => d.status === 'running');
    if (running.length === 0) break;
  }
}

test('local drip: text lands gradually and finishes with the exact draft', async () => {
  const h = makeHarness();
  try {
    const google = makeStubGoogle();
    const engine = createEngine({ store: h.store, google, now: h.clock.now });
    const drip = await engine.createDrip({
      title: 'Internet essay',
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: true, revisionSweep: true },
      target: { type: 'local' },
    });
    assert.equal(drip.status, 'running');
    assert.equal(drip.words_total, DRAFT.trim().split(/\s+/).length);
    assert.equal(drip.target_type, 'local');
    const docId = drip.target_doc_id;
    assert.equal(h.store.getDoc(docId).content, '');

    // First tick lands the opening chunk only.
    h.clock.advance(250);
    await engine.tick();
    let doc = h.store.getDoc(docId);
    assert.ok(doc.content.length > 0);
    assert.ok(doc.content.length < DRAFT.length / 4, 'text must not arrive all at once');
    assert.ok(DRAFT.startsWith(doc.content));

    // Halfway through, partial progress.
    await runFor(engine, h.clock, 30_000);
    doc = h.store.getDoc(docId);
    const mid = engine.getDrip(drip.id);
    assert.ok(mid.progress > 0.4 && mid.progress < 0.75, `progress was ${mid.progress}`);
    assert.ok(doc.content.length > 0 && doc.content.length < DRAFT.length);
    // A typo may be mid-flight, so the document is not always a plain prefix.
    // Whatever landed must still be exactly the replayed event history.
    const midDetail = engine.getDripDetail(drip.id);
    assert.equal(replay(midDetail.baseContent, midDetail.events), doc.content);

    // Finish.
    await runUntilDone(engine, h.clock, 60_000);
    const done = engine.getDrip(drip.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.progress, 1);
    assert.equal(done.wordsDone, done.wordsTotal);
    doc = h.store.getDoc(docId);
    assert.equal(doc.content, DRAFT);

    const detail = engine.getDripDetail(drip.id);
    const types = detail.events.map((e) => e.type);
    assert.ok(types.includes('typo'), 'expected typo events');
    assert.ok(types.includes('backspace'));
    assert.ok(types.includes('fix'));
    assert.ok(types.includes('revise-delete'));
    assert.ok(types.includes('revise-insert'));
    assert.equal(types[types.length - 1], 'completed');
    assert.equal(detail.baseContent, '');
    // Replaying events reproduces the doc.
    assert.equal(replay(detail.baseContent, detail.events), DRAFT);
  } finally {
    h.cleanup();
  }
});

function replay(baseContent, events) {
  let content = baseContent;
  for (const ev of events) {
    if (!ev.op) continue;
    const abs = baseContent.length + ev.op.at;
    if (ev.op.op === 'insert') content = content.slice(0, abs) + ev.op.text + content.slice(abs);
    else content = content.slice(0, abs) + content.slice(abs + ev.op.len);
  }
  return content;
}

test('existing local doc keeps its content and gets a paragraph break', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const doc = h.store.createDoc({ id: 'doc1', title: 'Notes', content: 'Existing notes.', now: h.clock.now() });
    const drip = await engine.createDrip({
      text: 'New paragraph text that drips in.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local', docId: doc.id },
    });
    assert.equal(drip.prefix, computePrefix('Existing notes.'));
    assert.equal(drip.prefix, '\n\n');
    await runUntilDone(engine, h.clock, 61_000);
    assert.equal(engine.getDrip(drip.id).status, 'completed');
    assert.equal(h.store.getDoc('doc1').content, 'Existing notes.\n\nNew paragraph text that drips in.');
  } finally {
    h.cleanup();
  }
});

test('cannot run two active drips on the same document', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const first = await engine.createDrip({ text: 'First draft here.', durationMs: 60_000, target: { type: 'local' } });
    await assert.rejects(
      () => engine.createDrip({ text: 'Second draft.', durationMs: 60_000, target: { type: 'local', docId: first.target_doc_id } }),
      (err) => err.status === 409,
    );
    // A different doc is fine.
    const other = await engine.createDrip({ text: 'Second draft.', durationMs: 60_000, target: { type: 'local' } });
    assert.notEqual(other.target_doc_id, first.target_doc_id);
  } finally {
    h.cleanup();
  }
});

test('pause freezes progress and resume continues from the same spot', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const drip = await engine.createDrip({
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
    });
    await runFor(engine, h.clock, 20_000);
    await engine.pause(drip.id);
    const paused = engine.getDrip(drip.id);
    assert.equal(paused.status, 'paused');
    const activeAtPause = paused.activeMs;
    const contentAtPause = h.store.getDoc(drip.target_doc_id).content;
    assert.ok(contentAtPause.length > 0);

    // Time passes while paused: nothing changes.
    await runFor(engine, h.clock, 5 * 60_000, 1000);
    const stillPaused = engine.getDrip(drip.id);
    assert.equal(stillPaused.activeMs, activeAtPause);
    assert.equal(h.store.getDoc(drip.target_doc_id).content, contentAtPause);
    assert.equal(stillPaused.status, 'paused');

    await engine.resume(drip.id);
    const resumed = engine.getDrip(drip.id);
    assert.equal(resumed.status, 'running');
    assert.ok(resumed.endsAt > paused.endsAt, 'ETA shifts by the pause duration');

    await runUntilDone(engine, h.clock, 70_000);
    const done = engine.getDrip(drip.id);
    assert.equal(done.status, 'completed');
    assert.equal(h.store.getDoc(drip.target_doc_id).content, DRAFT);
    const events = engine.getDripDetail(drip.id).events.map((e) => e.type);
    assert.ok(events.includes('paused'));
    assert.ok(events.includes('resumed'));
  } finally {
    h.cleanup();
  }
});

test('stop halts the drip and leaves partial text in place', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const drip = await engine.createDrip({ text: DRAFT, durationMs: 60_000, target: { type: 'local' } });
    await runFor(engine, h.clock, 15_000);
    await engine.stop(drip.id);
    const partial = h.store.getDoc(drip.target_doc_id).content;
    assert.ok(partial.length > 0 && partial.length < DRAFT.length);
    await runFor(engine, h.clock, 60_000);
    assert.equal(engine.getDrip(drip.id).status, 'stopped');
    assert.equal(h.store.getDoc(drip.target_doc_id).content, partial);
    // Stopping mid-typo keeps the typo text; replay must match what was left.
    const detail = engine.getDripDetail(drip.id);
    assert.equal(replay(detail.baseContent, detail.events), partial);
    await assert.rejects(() => engine.pause(drip.id), (err) => err.status === 409);
  } finally {
    h.cleanup();
  }
});

test('work window: time outside the window does not advance the drip', async () => {
  const h = makeHarness({ startIso: '2026-03-02T16:50:00Z' });
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const ww = { enabled: true, start: '09:00', end: '17:00', tz: 'UTC' };
    const drip = await engine.createDrip({
      text: DRAFT,
      durationMs: 20 * 60_000,
      workWindow: ww,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
    });
    // 16:50 → 17:10: only 10 minutes count.
    await runFor(engine, h.clock, 20 * 60_000, 1000);
    let s = engine.getDrip(drip.id);
    assert.equal(s.status, 'running');
    assert.equal(s.waiting, true);
    assert.ok(Math.abs(s.activeMs - 10 * 60_000) <= 1500, `activeMs=${s.activeMs}`);
    assert.equal(s.nextWindowAt, Date.parse('2026-03-03T09:00:00Z'));
    assert.ok(Math.abs(s.endsAt - Date.parse('2026-03-03T09:10:00Z')) <= 1500, `endsAt=${new Date(s.endsAt).toISOString()}`);

    // Overnight: nothing should change.
    await runFor(engine, h.clock, 30 * 60_000, 5000);
    assert.equal(engine.getDrip(drip.id).activeMs, s.activeMs);
    assert.equal(engine.getDrip(drip.id).status, 'running');

    // Jump to next morning just before opening (large gap is treated as downtime).
    h.clock.jumpTo('2026-03-03T08:59:50Z');
    await engine.tick();
    assert.equal(engine.getDrip(drip.id).activeMs, s.activeMs);

    // Run through the next window: remaining 10 minutes complete by 09:10.
    await runUntilDone(engine, h.clock, 15 * 60_000, 1000);
    const done = engine.getDrip(drip.id);
    assert.equal(done.status, 'completed');
    assert.ok(Math.abs(done.completedAt - Date.parse('2026-03-03T09:10:00Z')) <= 2000, `completedAt=${new Date(done.completedAt).toISOString()}`);
    assert.equal(h.store.getDoc(drip.target_doc_id).content, DRAFT);
  } finally {
    h.cleanup();
  }
});

test('google target (new doc): inserts and deletes land in the right places', async () => {
  const h = makeHarness();
  try {
    const google = makeStubGoogle();
    const engine = createEngine({ store: h.store, google, now: h.clock.now });
    const drip = await engine.createDrip({
      title: 'Google essay',
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: true, revisionSweep: true },
      target: { type: 'google', mode: 'new' },
    });
    assert.equal(drip.target_type, 'google');
    assert.match(drip.target_url, /^https:\/\/docs\.google\.com\/document\/d\/gdoc1\/edit$/);
    const docId = drip.target_doc_id;
    assert.equal(drip.region_start, 1, 'empty doc append index is 1');

    await runUntilDone(engine, h.clock, 65_000);
    const done = engine.getDrip(drip.id);
    assert.equal(done.status, 'completed');
    assert.equal(google.state.docs.get(docId).text, DRAFT + '\n');
    assert.ok(google.state.calls.some((c) => c.method === 'insertText'));
    assert.ok(google.state.calls.some((c) => c.method === 'deleteRange'), 'typos/revisions should produce deletes');
    // No warning event: verification succeeded.
    const types = engine.getDripDetail(drip.id).events.map((e) => e.type);
    assert.ok(!types.includes('warning'));
    assert.ok(!types.includes('error'));
  } finally {
    h.cleanup();
  }
});

test('google target (existing doc): continues after existing content', async () => {
  const h = makeHarness();
  try {
    const existingId = 'existingDoc00000000000001';
    const google = makeStubGoogle({ docs: { [existingId]: { title: 'My Essay Draft', text: 'Intro paragraph already written.\n' } } });
    const engine = createEngine({ store: h.store, google, now: h.clock.now });
    const drip = await engine.createDrip({
      text: 'The second paragraph drips in here, word by word.',
      durationMs: 60_000,
      options: { wordByWord: true, typos: true, revisionSweep: true },
      target: { type: 'google', mode: 'existing', docId: `https://docs.google.com/document/d/${existingId}/edit` },
    });
    assert.equal(drip.doc_title, 'My Essay Draft');
    assert.equal(drip.base_content, 'Intro paragraph already written.');
    assert.equal(drip.prefix, '\n\n');
    assert.equal(drip.region_start, 'Intro paragraph already written.\n'.length, 'append index is right before the trailing newline');
    await runUntilDone(engine, h.clock, 65_000);
    assert.equal(engine.getDrip(drip.id).status, 'completed');
    assert.equal(google.state.docs.get(existingId).text, 'Intro paragraph already written.\n\nThe second paragraph drips in here, word by word.\n');
  } finally {
    h.cleanup();
  }
});

test('google API failure marks the drip errored and resume recovers', async () => {
  const h = makeHarness();
  try {
    const google = makeStubGoogle();
    const engine = createEngine({ store: h.store, google, now: h.clock.now });
    const drip = await engine.createDrip({ text: DRAFT, durationMs: 60_000, options: { typos: false }, target: { type: 'google', mode: 'new' } });
    google.state.failInserts = 1;
    h.clock.advance(250);
    await engine.tick();
    let s = engine.getDrip(drip.id);
    assert.equal(s.status, 'error');
    assert.match(s.error, /Simulated Docs API failure/);
    let types = engine.getDripDetail(drip.id).events.map((e) => e.type);
    assert.ok(types.includes('error'));

    await engine.resume(drip.id);
    s = engine.getDrip(drip.id);
    assert.equal(s.status, 'running');
    assert.equal(s.error, null);
    await runUntilDone(engine, h.clock, 65_000);
    assert.equal(engine.getDrip(drip.id).status, 'completed');
    assert.equal(google.state.docs.get(drip.target_doc_id).text, DRAFT + '\n');
  } finally {
    h.cleanup();
  }
});

test('server downtime is not counted as writing time', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const drip = await engine.createDrip({ text: DRAFT, durationMs: 60_000, options: { typos: false }, target: { type: 'local' } });
    await runFor(engine, h.clock, 5_000);
    const before = engine.getDrip(drip.id).activeMs;
    // Simulate the server sleeping for 3 hours.
    h.clock.advance(3 * 60 * 60_000);
    await engine.tick();
    const after = engine.getDrip(drip.id);
    assert.equal(after.activeMs, before);
    assert.equal(after.status, 'running');
    await runUntilDone(engine, h.clock, 60_000);
    assert.equal(engine.getDrip(drip.id).status, 'completed');
  } finally {
    h.cleanup();
  }
});

test('incremental event fetch and delete rules', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const drip = await engine.createDrip({ text: DRAFT, durationMs: 60_000, options: { typos: false }, target: { type: 'local' } });
    await runFor(engine, h.clock, 20_000);
    const first = engine.getDripDetail(drip.id);
    assert.ok(first.events.length > 0);
    assert.ok('baseContent' in first);
    const lastId = first.events[first.events.length - 1].id;
    await runFor(engine, h.clock, 20_000);
    const next = engine.getDripDetail(drip.id, String(lastId));
    assert.ok(next.events.length > 0);
    assert.ok(next.events.every((e) => e.id > lastId));
    assert.ok(!('baseContent' in next));
    await assert.rejects(() => engine.deleteDrip(drip.id), (err) => err.status === 409);
    await engine.stop(drip.id);
    await engine.deleteDrip(drip.id);
    assert.equal(engine.listDrips().length, 0);
  } finally {
    h.cleanup();
  }
});

test('pause during an in-flight Google tick is serialized without losing progress', async () => {
  const h = makeHarness();
  try {
    const google = makeStubGoogle();
    const engine = createEngine({ store: h.store, google, now: h.clock.now });
    const drip = await engine.createDrip({
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'google', mode: 'new' },
    });
    const targetDoc = google.state.docs.get(drip.target_doc_id);
    const originalInsert = google.insertText.bind(google);
    let release;
    let call = 0;
    google.insertText = async (...args) => {
      call++;
      if (call === 1) await new Promise((resolve) => { release = resolve; });
      return originalInsert(...args);
    };

    h.clock.advance(250);
    const ticking = engine.tick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(release, 'tick should be waiting on the Google insert');
    const pausing = engine.pause(drip.id);
    release();
    await Promise.all([ticking, pausing]);

    const paused = engine.getDrip(drip.id);
    assert.equal(paused.status, 'paused');
    const detail = engine.getDripDetail(drip.id);
    const applied = detail.events.filter((e) => e.op);
    assert.ok(applied.length > 0);
    assert.equal(paused.stepIndex, applied.length, 'applied steps must be persisted before pausing');
    assert.equal(replay(detail.baseContent, detail.events), targetDoc.text.slice(0, -1));

    await engine.resume(drip.id);
    await runUntilDone(engine, h.clock, 65_000);
    assert.equal(engine.getDrip(drip.id).status, 'completed');
    assert.equal(targetDoc.text, DRAFT + '\n');
    const finalDetail = engine.getDripDetail(drip.id);
    assert.equal(replay(finalDetail.baseContent, finalDetail.events), DRAFT);
  } finally {
    h.cleanup();
  }
});

test('concurrent drips on the same document are serialized', async () => {
  const h = makeHarness();
  try {
    const engine = createEngine({ store: h.store, google: makeStubGoogle(), now: h.clock.now });
    const doc = h.store.createDoc({ id: 'doc-concurrent', title: 'Shared', content: 'Existing text.', now: h.clock.now() });
    const input = {
      text: 'More words drip in.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local', docId: doc.id },
    };
    const results = await Promise.allSettled([engine.createDrip(input), engine.createDrip(input)]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409);
    assert.equal(engine.listDrips().filter((d) => d.targetDocId === doc.id && d.status === 'running').length, 1);
  } finally {
    h.cleanup();
  }
});
