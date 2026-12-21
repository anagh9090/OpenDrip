import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { countChars } from '../server/util.js';

const DRAFT = `The development of the internet began in the late 1960s as a U.S. Department of Defense project called ARPANET. Initially designed to connect a handful of research universities, the network relied on packet-switching technology.

By the 1980s, the introduction of TCP/IP protocols standardized communication between diverse networks. Tim Berners-Lee's invention of the World Wide Web in 1989 transformed the internet from an academic tool into a public platform.

The rapid adoption of web browsers in the mid-1990s fueled an explosion of commercial and social activity, fundamentally reshaping how people communicate, learn, and conduct business around the world.`;

async function makeServer({ env = {}, startIso = '2026-03-02T12:00:00Z' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendrip-api-'));
  let t = Date.parse(startIso);
  const clock = {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
    jumpTo: (iso) => {
      t = Date.parse(iso);
    },
  };
  const config = loadConfig({ OPENDRIP_DATA_DIR: dir, ...env });
  const app = createApp({ config, now: clock.now });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;

  async function request(method, p, body, { headers = {}, redirect = 'follow' } = {}) {
    const init = { method, headers: { ...headers }, redirect };
    if (body !== undefined) {
      if (typeof body === 'string') {
        init.body = body;
        init.headers['Content-Type'] ??= 'application/json';
      } else {
        init.body = JSON.stringify(body);
        init.headers['Content-Type'] = 'application/json';
      }
    }
    const res = await fetch(base + p, init);
    const text = await res.text();
    let json = null;
    if ((res.headers.get('content-type') || '').includes('application/json')) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  async function tick(ms = 250) {
    clock.advance(ms);
    await app.engine.tick();
  }

  async function runUntilIdle(maxMs = 70_000, step = 250) {
    let elapsed = 0;
    while (elapsed < maxMs) {
      await tick(step);
      elapsed += step;
      if (!app.engine.listDrips().some((d) => d.status === 'running')) break;
    }
    return elapsed;
  }

  return {
    dir,
    clock,
    config,
    app,
    base,
    request,
    tick,
    runUntilIdle,
    async close() {
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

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

/* ------------------------------- status/static ------------------------------ */

test('status, static pages, CSP headers and 404s', async () => {
  const h = await makeServer();
  try {
    const status = await h.request('GET', '/api/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.name, 'OpenDrip');
    assert.equal(status.json.google.configured, false);
    assert.equal(status.json.google.connected, false);
    assert.equal(status.json.limits.minDurationMs, 60_000);
    assert.equal(status.json.limits.maxDurationMs, 30 * 24 * 60 * 60 * 1000);
    assert.ok(status.json.presets.length >= 6);
    assert.deepEqual(status.json.defaults, { wordByWord: false, typos: true, revisionSweep: false });
    assert.equal(status.json.server.now, h.clock.now());
    assert.equal(status.json.stats.dripsTotal, 0);

    const home = await h.request('GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.match(home.text, /OpenDrip/);

    const appPage = await h.request('GET', '/app');
    assert.equal(appPage.status, 200);
    assert.match(appPage.text, /view-composer/);
    assert.match(appPage.headers.get('content-security-policy'), /frame-ancestors 'none'/);

    const css = await h.request('GET', '/css/app.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);

    const js = await h.request('GET', '/js/shared.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);

    for (const bad of ['/nope.html', '/js/missing.js', '/..%2fpackage.json', '/js/..%2f..%2fpackage.json']) {
      const res = await h.request('GET', bad);
      assert.equal(res.status, 404, `expected 404 for ${bad}`);
    }

    const postStatic = await h.request('POST', '/app', {});
    assert.equal(postStatic.status, 405);

    const unknownApi = await h.request('GET', '/api/does-not-exist');
    assert.equal(unknownApi.status, 404);
    assert.equal(unknownApi.json.error, 'Not found.');
  } finally {
    await h.close();
  }
});

/* --------------------------------- documents -------------------------------- */

test('local documents: create, list, read, export and delete', async () => {
  const h = await makeServer();
  try {
    const blank = await h.request('POST', '/api/docs', {});
    assert.equal(blank.status, 201);
    assert.equal(blank.json.doc.title, 'Untitled document');
    assert.equal(blank.json.doc.content, '');
    assert.equal(blank.json.doc.words, 0);
    const docId = blank.json.doc.id;

    const named = await h.request('POST', '/api/docs', { title: '  My essay  ' });
    assert.equal(named.status, 201);
    assert.equal(named.json.doc.title, 'My essay');

    const list = await h.request('GET', '/api/docs');
    assert.equal(list.status, 200);
    assert.equal(list.json.docs.length, 2);

    const one = await h.request('GET', `/api/docs/${docId}`);
    assert.equal(one.status, 200);
    assert.equal(one.json.doc.id, docId);

    const missing = await h.request('GET', '/api/docs/nope');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'Document not found.');

    const badEncoding = await h.request('GET', '/api/docs/%E0%A4%A');
    assert.equal(badEncoding.status, 400);

    // Export a doc that has text by running a drip into it.
    const created = await h.request('POST', '/api/drips', {
      text: DRAFT,
      durationMs: 60_000,
      target: { type: 'local', docId: named.json.doc.id },
    });
    assert.equal(created.status, 201);
    await h.runUntilIdle();
    const exported = await h.request('GET', `/api/docs/${named.json.doc.id}/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type'), /text\/plain/);
    assert.match(exported.headers.get('content-disposition'), /attachment; filename="My essay\.txt"/);
    assert.equal(exported.text, DRAFT);

    const missingExport = await h.request('GET', '/api/docs/nope/export');
    assert.equal(missingExport.status, 404);

    const del = await h.request('DELETE', `/api/docs/${docId}`);
    assert.equal(del.status, 200);
    assert.deepEqual(del.json, { ok: true });
    assert.equal((await h.request('GET', `/api/docs/${docId}`)).status, 404);
    assert.equal((await h.request('DELETE', `/api/docs/${docId}`)).status, 404);
  } finally {
    await h.close();
  }
});

/* --------------------------- document rename ------------------------------ */

test('local documents can be renamed and drip titles follow', async () => {
  const h = await makeServer();
  try {
    const created = await h.request('POST', '/api/docs', { title: 'Draft one' });
    assert.equal(created.status, 201);
    const docId = created.json.doc.id;

    const drip = await h.request('POST', '/api/drips', {
      text: DRAFT,
      durationMs: 60_000,
      target: { type: 'local', docId },
    });
    assert.equal(drip.status, 201);
    await h.runUntilIdle();
    const dripId = drip.json.drip.id;

    const renamed = await h.request('PATCH', `/api/docs/${docId}`, { title: '  Renamed essay  ' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.doc.id, docId);
    assert.equal(renamed.json.doc.title, 'Renamed essay');
    assert.equal(renamed.json.doc.content, DRAFT);
    assert.ok(renamed.json.doc.words > 0);

    const list = await h.request('GET', '/api/docs');
    assert.equal(list.json.docs.find((d) => d.id === docId).title, 'Renamed essay');
    const detail = await h.request('GET', `/api/drips/${dripId}`);
    assert.equal(detail.json.drip.docTitle, 'Renamed essay');
    const drips = await h.request('GET', '/api/drips');
    assert.equal(drips.json.drips.find((d) => d.id === dripId).docTitle, 'Renamed essay');

    const emojiTitle = '😀'.repeat(130);
    const clamped = await h.request('PATCH', `/api/docs/${docId}`, { title: emojiTitle });
    assert.equal(clamped.status, 200);
    assert.equal([...clamped.json.doc.title].length, 120);

    const empty = await h.request('PATCH', `/api/docs/${docId}`, { title: '   ' });
    assert.equal(empty.status, 400);
    assert.match(empty.json.error, /cannot be empty/i);
    const missingField = await h.request('PATCH', `/api/docs/${docId}`, {});
    assert.equal(missingField.status, 400);
    const missing = await h.request('PATCH', '/api/docs/nope', { title: 'x' });
    assert.equal(missing.status, 404);

    // The exported file follows the new name, and the content is untouched.
    const exportAgain = await h.request('PATCH', `/api/docs/${docId}`, { title: 'final-notes' });
    assert.equal(exportAgain.status, 200);
    const exported = await h.request('GET', `/api/docs/${docId}/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition'), /filename="final-notes\.txt"/);
    assert.equal(exported.text, DRAFT);
  } finally {
    await h.close();
  }
});

/* ------------------------------ drip lifecycle ------------------------------ */

test('local drip: create, poll incrementally, complete with the exact draft', async () => {
  const h = await makeServer();
  try {
    const created = await h.request('POST', '/api/drips', {
      title: 'History of the internet',
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: true, revisionSweep: true },
      target: { type: 'local' },
    });
    assert.equal(created.status, 201);
    const drip = created.json.drip;
    assert.equal(drip.status, 'running');
    assert.equal(drip.title, 'History of the internet');
    assert.equal(drip.targetType, 'local');
    assert.equal(drip.wordsTotal, DRAFT.trim().split(/\s+/).length);
    assert.equal(drip.progress, 0);
    assert.equal(created.json.baseContent, '');
    assert.deepEqual(created.json.events, []);
    assert.equal(created.json.serverNow, h.clock.now());
    const id = drip.id;
    const docId = drip.targetDocId;

    // Nothing has landed before the first tick.
    assert.equal((await h.request('GET', `/api/docs/${docId}`)).json.doc.content, '');

    // First tick lands only the opening chunk.
    await h.tick();
    const first = await h.request('GET', `/api/drips/${id}`);
    assert.equal(first.status, 200);
    assert.ok(first.json.events.length >= 1);
    assert.equal(first.json.baseContent, '');
    const docAfterFirst = (await h.request('GET', `/api/docs/${docId}`)).json.doc.content;
    assert.ok(docAfterFirst.length > 0 && docAfterFirst.length < DRAFT.length / 4);
    assert.ok(DRAFT.startsWith(docAfterFirst));
    assert.equal(replay(first.json.baseContent, first.json.events), docAfterFirst);

    // Halfway: partial progress, incremental polling only returns newer events.
    for (let i = 0; i < 60; i++) await h.tick();
    const mid = await h.request('GET', `/api/drips/${id}`);
    const midDrip = mid.json.drip;
    assert.equal(midDrip.status, 'running');
    assert.ok(midDrip.progress > 0.15 && midDrip.progress < 0.6, `progress was ${midDrip.progress}`);
    assert.ok(midDrip.wordsDone > 0 && midDrip.wordsDone < midDrip.wordsTotal);
    assert.ok(midDrip.activeMs > 0);
    assert.equal(mid.json.baseContent, '');
    const lastId = mid.json.events[mid.json.events.length - 1].id;

    const after = await h.request('GET', `/api/drips/${id}?after=${lastId}`);
    assert.equal(after.status, 200);
    assert.deepEqual(after.json.events, []);
    assert.equal(after.json.baseContent, undefined);

    let afterTick = null;
    // Poll until the next step lands (the plan can have long natural pauses).
    for (let i = 0; i < 240; i++) {
      await h.tick();
      afterTick = await h.request('GET', `/api/drips/${id}?after=${lastId}`);
      if (afterTick.json.events.length) break;
    }
    assert.ok(afterTick.json.events.length >= 1);
    for (const ev of afterTick.json.events) assert.ok(ev.id > lastId);
    assert.ok(afterTick.json.events.every((ev) => typeof ev.ts === 'number'));
    assert.equal(afterTick.json.baseContent, undefined);

    // Run to completion.
    const elapsed = await h.runUntilIdle();
    assert.ok(elapsed < 70_000);
    const done = await h.request('GET', `/api/drips/${id}`);
    assert.equal(done.json.drip.status, 'completed');
    assert.equal(done.json.drip.progress, 1);
    assert.equal(done.json.drip.wordsDone, done.json.drip.wordsTotal);
    assert.ok(done.json.drip.completedAt);
    const types = done.json.events.map((e) => e.type);
    assert.ok(types.includes('typo'));
    assert.ok(types.includes('backspace'));
    assert.ok(types.includes('fix'));
    assert.ok(types.includes('revise-delete'));
    assert.ok(types.includes('revise-insert'));
    assert.equal(types[types.length - 1], 'completed');
    assert.equal(done.json.baseContent, '');
    assert.equal(replay(done.json.baseContent, done.json.events), DRAFT);
    assert.equal((await h.request('GET', `/api/docs/${docId}`)).json.doc.content, DRAFT);

    // Completed drips stop changing.
    const eventsBefore = done.json.events.length;
    await h.tick();
    await h.tick();
    const still = await h.request('GET', `/api/drips/${id}`);
    assert.equal(still.json.events.length, eventsBefore);
    assert.equal(still.json.drip.activeMs, done.json.drip.activeMs);

    // Stats reflect the finished drip.
    const status = await h.request('GET', '/api/status');
    assert.equal(status.json.stats.dripsTotal, 1);
    assert.equal(status.json.stats.dripsCompleted, 1);
    assert.equal(status.json.stats.dripsActive, 0);
    assert.equal(status.json.stats.localDocs, 1);
    assert.ok(status.json.stats.wordsDripped >= done.json.drip.wordsTotal);

    // List endpoint.
    const list = await h.request('GET', '/api/drips');
    assert.equal(list.status, 200);
    assert.equal(list.json.drips.length, 1);
    assert.equal(list.json.drips[0].id, id);
    assert.equal(list.json.serverNow, h.clock.now());

    // Completed drips can be deleted; the document stays.
    const del = await h.request('DELETE', `/api/drips/${id}`);
    assert.equal(del.status, 200);
    assert.equal((await h.request('GET', `/api/drips/${id}`)).status, 404);
    assert.equal((await h.request('GET', `/api/docs/${docId}`)).json.doc.content, DRAFT);
  } finally {
    await h.close();
  }
});

test('long, emoji and non-Latin drafts land exactly in local documents', async () => {
  const h = await makeServer();
  try {
    // Far beyond the old 200,000-character ceiling.
    const long = 'word '.repeat(42_000).trim();
    assert.ok(long.length > 200_000);
    const longRes = await h.request('POST', '/api/drips', {
      title: 'A very long draft',
      text: long,
      durationMs: 60_000,
      options: { typos: true, revisionSweep: false },
      target: { type: 'local' },
    });
    assert.equal(longRes.status, 201, longRes.text);
    assert.equal(longRes.json.drip.wordsTotal, 42_000);
    assert.equal(longRes.json.drip.charsTotal, 209_999);
    await h.tick();
    const longDone = await h.request('POST', `/api/drips/${longRes.json.drip.id}/finish`);
    assert.equal(longDone.status, 200, longDone.text);
    assert.equal(longDone.json.drip.status, 'completed');
    const longDoc = await h.request('GET', `/api/docs/${longRes.json.drip.targetDocId}`);
    assert.equal(longDoc.json.doc.content, long);
    assert.equal(longDoc.json.doc.words, 42_000);

    // An emoji-only draft dripped with no typos lands one emoji per step.
    const emojiRes = await h.request('POST', '/api/drips', {
      text: '🎉🎉🚀',
      durationMs: 60_000,
      options: { typos: false, wordByWord: true },
      target: { type: 'local' },
    });
    assert.equal(emojiRes.status, 201, emojiRes.text);
    assert.equal(emojiRes.json.drip.title, '🎉🎉🚀');
    assert.equal(emojiRes.json.drip.wordsTotal, 3);
    assert.equal(emojiRes.json.drip.charsTotal, 3);
    await h.request('POST', `/api/drips/${emojiRes.json.drip.id}/finish`);
    assert.equal((await h.request('GET', `/api/docs/${emojiRes.json.drip.targetDocId}`)).json.doc.content, '🎉🎉🚀');

    // Mixed scripts, emoji and combining marks keep their exact text through
    // typos, backspaces and the revision sweep.
    const unicode =
      'Hello 👋🏽 世界！ 👨‍👩‍👧‍👦🇮🇳\n\n' +
      'यह एक छोटा सा अनुच्छेद है जो धीरे धीरे लिखा जा रहा है और हर शब्द अपनी जगह पर आता है। '.repeat(6) +
      '\nمرحبا بالعالم؟ كيف حالك اليوم۔ e\u0301le\u0300ve 🎉🎉';
    const uniRes = await h.request('POST', '/api/drips', {
      title: `👋🏽 ${'🌍'.repeat(140)}`,
      text: unicode,
      durationMs: 60_000,
      options: { typos: true, revisionSweep: true },
      target: { type: 'local' },
    });
    assert.equal(uniRes.status, 201, uniRes.text);
    assert.equal(uniRes.json.drip.charsTotal, countChars(unicode));
    assert.equal(uniRes.json.drip.title.isWellFormed(), true);
    assert.equal(countChars(uniRes.json.drip.title), 120);
    const uniDone = await h.request('POST', `/api/drips/${uniRes.json.drip.id}/finish`);
    assert.equal(uniDone.status, 200, uniDone.text);
    assert.equal(uniDone.json.drip.status, 'completed');
    assert.equal(uniDone.json.drip.wordsDone, uniDone.json.drip.wordsTotal);
    const uniDetail = await h.request('GET', `/api/drips/${uniRes.json.drip.id}`);
    const types = new Set(uniDetail.json.events.map((e) => e.type));
    for (const kind of ['typo', 'backspace', 'fix', 'revise-delete', 'revise-insert']) {
      assert.ok(types.has(kind), `missing ${kind} event`);
    }
    assert.equal((await h.request('GET', `/api/docs/${uniRes.json.drip.targetDocId}`)).json.doc.content, unicode);

    // Re-dripping that draft into the same doc appends after a paragraph break.
    const cont = await h.request('POST', '/api/drips', {
      text: '🎉 fin.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local', docId: uniRes.json.drip.targetDocId },
    });
    assert.equal(cont.status, 201, cont.text);
    await h.request('POST', `/api/drips/${cont.json.drip.id}/finish`);
    assert.equal(
      (await h.request('GET', `/api/docs/${uniRes.json.drip.targetDocId}`)).json.doc.content,
      `${unicode}\n\n🎉 fin.`,
    );
  } finally {
    await h.close();
  }
});

test('pause, resume, stop and delete rules', async () => {
  const h = await makeServer();
  try {
    const created = await h.request('POST', '/api/drips', {
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
    });
    assert.equal(created.status, 201);
    const id = created.json.drip.id;

    for (let i = 0; i < 8; i++) await h.tick();
    const running = (await h.request('GET', `/api/drips/${id}`)).json;
    const activeBefore = running.drip.activeMs;
    const eventsBefore = running.events.length;

    // Deleting a running drip is refused.
    const delRunning = await h.request('DELETE', `/api/drips/${id}`);
    assert.equal(delRunning.status, 409);

    // Pause freezes progress.
    const paused = await h.request('POST', `/api/drips/${id}/pause`);
    assert.equal(paused.status, 200);
    assert.equal(paused.json.drip.status, 'paused');
    for (let i = 0; i < 8; i++) await h.tick();
    const whilePaused = (await h.request('GET', `/api/drips/${id}`)).json;
    assert.equal(whilePaused.drip.status, 'paused');
    assert.equal(whilePaused.drip.activeMs, activeBefore);
    assert.equal(whilePaused.drip.wordsDone, running.drip.wordsDone);
    const pausedTypes = whilePaused.events.slice(eventsBefore).map((e) => e.type);
    assert.deepEqual(pausedTypes, ['paused']);

    // Still cannot delete, and cannot pause again.
    assert.equal((await h.request('DELETE', `/api/drips/${id}`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${id}/pause`)).status, 409);

    // Resume continues from the same spot.
    const resumed = await h.request('POST', `/api/drips/${id}/resume`);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.json.drip.status, 'running');
    assert.equal(resumed.json.drip.activeMs, activeBefore);
    assert.equal((await h.request('POST', `/api/drips/${id}/resume`)).status, 409);
    for (let i = 0; i < 6; i++) await h.tick();
    const afterResume = (await h.request('GET', `/api/drips/${id}`)).json;
    assert.ok(afterResume.drip.activeMs > activeBefore);
    assert.ok(afterResume.drip.wordsDone >= running.drip.wordsDone);
    assert.ok(afterResume.events.some((e) => e.type === 'resumed'));

    // Stop keeps whatever landed and ends the drip.
    const stopped = await h.request('POST', `/api/drips/${id}/stop`);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.json.drip.status, 'stopped');
    const docAtStop = (await h.request('GET', `/api/docs/${afterResume.drip.targetDocId}`)).json.doc.content;
    assert.ok(docAtStop.length > 0 && docAtStop.length < DRAFT.length);
    for (let i = 0; i < 6; i++) await h.tick();
    const afterStop = (await h.request('GET', `/api/drips/${id}`)).json;
    assert.equal(afterStop.drip.status, 'stopped');
    assert.equal((await h.request('GET', `/api/docs/${afterResume.drip.targetDocId}`)).json.doc.content, docAtStop);

    // Stopped drips cannot be paused, resumed or stopped again.
    assert.equal((await h.request('POST', `/api/drips/${id}/pause`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${id}/resume`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${id}/stop`)).status, 409);

    // The document can now be deleted, and the drip can be deleted.
    const docId = afterResume.drip.targetDocId;
    assert.equal((await h.request('DELETE', `/api/docs/${docId}`)).status, 200);
    assert.equal((await h.request('DELETE', `/api/drips/${id}`)).status, 200);
    assert.equal((await h.request('DELETE', `/api/drips/${id}`)).status, 404);
    assert.equal((await h.request('POST', '/api/drips/nope/pause')).status, 404);

    // A completed drip cannot be paused or resumed.
    const second = await h.request('POST', '/api/drips', {
      text: 'Short draft for completion checks.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
    });
    await h.runUntilIdle();
    assert.equal((await h.request('POST', `/api/drips/${second.json.drip.id}/pause`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${second.json.drip.id}/resume`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${second.json.drip.id}/stop`)).status, 409);
  } finally {
    await h.close();
  }
});

test('existing local document: continues after a paragraph break and is locked while active', async () => {
  const h = await makeServer();
  try {
    const doc = (await h.request('POST', '/api/docs', { title: 'Journal' })).json.doc;
    const created = await h.request('POST', '/api/drips', {
      text: 'A fresh entry drips in after the old text.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local', docId: doc.id },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.baseContent, '');
    assert.equal(created.json.drip.docTitle, 'Journal');

    // Busy doc: a second drip and document deletion are both refused.
    const second = await h.request('POST', '/api/drips', {
      text: 'Another drip on the same doc.',
      durationMs: 60_000,
      target: { type: 'local', docId: doc.id },
    });
    assert.equal(second.status, 409);
    const busyDelete = await h.request('DELETE', `/api/docs/${doc.id}`);
    assert.equal(busyDelete.status, 409);
    assert.match(busyDelete.json.error, /active drip/i);

    await h.runUntilIdle();
    assert.equal((await h.request('GET', `/api/drips/${created.json.drip.id}`)).json.drip.status, 'completed');
    assert.equal(
      (await h.request('GET', `/api/docs/${doc.id}`)).json.doc.content,
      'A fresh entry drips in after the old text.',
    );

    // Now that the doc has text, a second drip appends after a blank line.
    const appended = await h.request('POST', '/api/drips', {
      text: 'Second paragraph.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local', docId: doc.id },
    });
    assert.equal(appended.status, 201);
    assert.equal(appended.json.baseContent, 'A fresh entry drips in after the old text.');
    await h.runUntilIdle();
    const finalDoc = (await h.request('GET', `/api/docs/${doc.id}`)).json.doc;
    assert.equal(finalDoc.content, 'A fresh entry drips in after the old text.\n\nSecond paragraph.');
    assert.equal(finalDoc.words, 11);
    const detail = (await h.request('GET', `/api/drips/${appended.json.drip.id}`)).json;
    assert.equal(replay(detail.baseContent, detail.events), finalDoc.content);

    // Unknown local doc target is a 404.
    const missingDoc = await h.request('POST', '/api/drips', {
      text: 'Hello there.',
      durationMs: 60_000,
      target: { type: 'local', docId: 'missing' },
    });
    assert.equal(missingDoc.status, 404);
  } finally {
    await h.close();
  }
});

test('word-by-word mode drips single words and still lands the exact draft', async () => {
  const h = await makeServer();
  try {
    const text = 'One two three four five six seven eight nine ten.';
    const created = await h.request('POST', '/api/drips', {
      text,
      durationMs: 60_000,
      options: { wordByWord: true, typos: false, revisionSweep: false },
      target: { type: 'local' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.drip.options.wordByWord, true);
    await h.tick();
    const detail = (await h.request('GET', `/api/drips/${created.json.drip.id}`)).json;
    const inserts = detail.events.filter((e) => e.op?.op === 'insert');
    assert.ok(inserts.length >= 1 && inserts.length <= 3, 'at most 3 steps per tick');
    for (const ev of inserts) assert.ok(ev.op.text.trim().split(/\s+/).length <= 1, `chunk was ${JSON.stringify(ev.op.text)}`);
    await h.runUntilIdle();
    const done = (await h.request('GET', `/api/drips/${created.json.drip.id}`)).json;
    assert.equal(done.drip.status, 'completed');
    assert.equal(replay(done.baseContent, done.events), text);
    assert.equal((await h.request('GET', `/api/docs/${done.drip.targetDocId}`)).json.doc.content, text);
  } finally {
    await h.close();
  }
});

test('work window: waits outside the window and writes inside it', async () => {
  // 12:00 UTC is outside 01:00–02:00 UTC.
  const h = await makeServer({ startIso: '2026-03-02T12:00:00Z' });
  try {
    const created = await h.request('POST', '/api/drips', {
      text: DRAFT,
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      workWindow: { enabled: true, start: '01:00', end: '02:00', tz: 'UTC' },
      target: { type: 'local' },
    });
    assert.equal(created.status, 201);
    const drip = created.json.drip;
    assert.deepEqual(drip.workWindow, { enabled: true, start: '01:00', end: '02:00', tz: 'UTC' });
    assert.equal(drip.waiting, true);
    assert.equal(drip.nextWindowAt, Date.parse('2026-03-03T01:00:00Z'));
    assert.equal(drip.endsAt, Date.parse('2026-03-03T01:01:00Z'));

    for (let i = 0; i < 8; i++) await h.tick();
    const waiting = (await h.request('GET', `/api/drips/${drip.id}`)).json;
    assert.equal(waiting.drip.status, 'running');
    assert.equal(waiting.drip.waiting, true);
    assert.equal(waiting.drip.activeMs, 0);
    assert.equal(waiting.drip.wordsDone, 0);
    assert.equal((await h.request('GET', `/api/docs/${drip.targetDocId}`)).json.doc.content, '');

    // Jump into the window and tick: the first tick after a long gap only
    // refreshes the clock (downtime gaps are discarded), the next one writes.
    h.clock.jumpTo('2026-03-03T01:00:00Z');
    await h.tick();
    await h.tick();
    const writing = (await h.request('GET', `/api/drips/${drip.id}`)).json;
    assert.equal(writing.drip.waiting, false);
    assert.ok(writing.drip.activeMs > 0);
    assert.ok(writing.drip.wordsDone > 0);

    // Leaving the window again pauses progress.
    const activeBefore = writing.drip.activeMs;
    h.clock.jumpTo('2026-03-03T02:00:00Z');
    await h.tick();
    await h.tick();
    const outside = (await h.request('GET', `/api/drips/${drip.id}`)).json;
    assert.equal(outside.drip.waiting, true);
    assert.equal(outside.drip.activeMs, activeBefore);
    assert.equal(outside.drip.nextWindowAt, Date.parse('2026-03-04T01:00:00Z'));

    // Invalid windows are rejected up front.
    const badTz = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      workWindow: { enabled: true, start: '09:00', end: '17:00', tz: 'Mars/Olympus' },
      target: { type: 'local' },
    });
    assert.equal(badTz.status, 400);
    const same = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      workWindow: { enabled: true, start: '09:00', end: '09:00', tz: 'UTC' },
      target: { type: 'local' },
    });
    assert.equal(same.status, 400);
    const badFmt = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      workWindow: { enabled: true, start: '25:00', end: '09:00', tz: 'UTC' },
      target: { type: 'local' },
    });
    assert.equal(badFmt.status, 400);
    // Disabled work window is ignored.
    const disabled = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      workWindow: { enabled: false, start: '09:00', end: '17:00', tz: 'UTC' },
      target: { type: 'local' },
    });
    assert.equal(disabled.status, 201);
    assert.equal(disabled.json.drip.workWindow, null);
  } finally {
    await h.close();
  }
});

/* --------------------------------- validation ------------------------------- */

test('drip creation validation errors', async () => {
  const h = await makeServer();
  try {
    const cases = [
      [{ durationMs: 60_000, target: { type: 'local' } }, 400, /paste a draft/i],
      [{ text: '   \n  ', durationMs: 60_000, target: { type: 'local' } }, 400, /paste a draft/i],
      [{ text: 42, durationMs: 60_000, target: { type: 'local' } }, 400, /paste a draft/i],
      [{ text: 'Hello world.', target: { type: 'local' } }, 400, /duration/i],
      [{ text: 'Hello world.', durationMs: 'soon', target: { type: 'local' } }, 400, /duration/i],
      [{ text: 'Hello world.', durationMs: 60_000.5, target: { type: 'local' } }, 400, /duration/i],
      [{ text: 'Hello world.', durationMs: 59_999, target: { type: 'local' } }, 400, /at least 1 minute/i],
      [{ text: 'Hello world.', durationMs: 30 * 86_400_000 + 1, target: { type: 'local' } }, 400, /at most 30 days/i],
      [{ text: 'Hello world.', durationMs: 60_000 }, 400, /where the drip should write/i],
      [{ text: 'Hello world.', durationMs: 60_000, target: { type: 'carrier-pigeon' } }, 400, /target type/i],
      [{ text: 'Hello world.', durationMs: 60_000, target: { type: 'google', mode: 'existing' } }, 400, /google docs link/i],
    ];
    for (const [body, status, re] of cases) {
      const res = await h.request('POST', '/api/drips', body);
      assert.equal(res.status, status, `body ${JSON.stringify(body)} → ${res.status} ${res.text}`);
      assert.match(res.json.error, re);
    }

    // Google target without configuration.
    const googleNew = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      target: { type: 'google', mode: 'new' },
    });
    assert.equal(googleNew.status, 400);
    assert.equal(googleNew.json.code, 'google_not_configured');
    const googleExisting = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      target: { type: 'google', mode: 'existing', docId: 'https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz/edit' },
    });
    assert.equal(googleExisting.status, 400);
    assert.equal(googleExisting.json.code, 'google_not_configured');

    // Malformed JSON bodies.
    const badJson = await h.request('POST', '/api/drips', '{"text": ');
    assert.equal(badJson.status, 400);
    assert.match(badJson.json.error, /valid JSON/i);
    const arrJson = await h.request('POST', '/api/drips', '[1,2,3]');
    assert.equal(arrJson.status, 400);
    assert.match(arrJson.json.error, /JSON object/i);

    // Oversized bodies are rejected before parsing.
    const huge = JSON.stringify({ text: 'a'.repeat(32 * 1024 * 1024 + 10), durationMs: 60_000, target: { type: 'local' } });
    const tooBig = await h.request('POST', '/api/drips', huge);
    assert.equal(tooBig.status, 413);

    // Nothing was created by any of the failed requests.
    assert.equal((await h.request('GET', '/api/drips')).json.drips.length, 0);
    assert.equal((await h.request('GET', '/api/docs')).json.docs.length, 0);
  } finally {
    await h.close();
  }
});

/* ---------------------------------- google ---------------------------------- */

test('google endpoints report not-configured state and OAuth callback redirects safely', async () => {
  const h = await makeServer();
  try {
    const auth = await h.request('GET', '/api/auth/google');
    assert.equal(auth.status, 400);
    assert.equal(auth.json.code, 'google_not_configured');

    const resolve = await h.request('POST', '/api/google/resolve', {
      url: 'https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz/edit',
    });
    assert.equal(resolve.status, 400);
    assert.equal(resolve.json.code, 'google_not_configured');

    // Disconnect is idempotent even when nothing is connected.
    const disconnect = await h.request('POST', '/api/auth/google/disconnect');
    assert.equal(disconnect.status, 200);
    assert.deepEqual(disconnect.json, { ok: true });

    // Callback with an error redirects back to the app with a message.
    const denied = await h.request('GET', '/api/auth/google/callback?error=access_denied', undefined, { redirect: 'manual' });
    assert.equal(denied.status, 302);
    const deniedLoc = new URL(denied.headers.get('location'), h.base);
    assert.equal(deniedLoc.pathname, '/app');
    assert.equal(deniedLoc.searchParams.get('google'), 'error');
    assert.match(deniedLoc.searchParams.get('message'), /cancelled/i);
    assert.equal(deniedLoc.hash, '#settings');

    // Callback without a valid state fails cleanly.
    const badState = await h.request('GET', '/api/auth/google/callback?code=abc&state=forged', undefined, { redirect: 'manual' });
    assert.equal(badState.status, 302);
    const badLoc = new URL(badState.headers.get('location'), h.base);
    assert.equal(badLoc.searchParams.get('google'), 'error');
    assert.match(badLoc.searchParams.get('message'), /expired|invalid/i);

    // Unknown drip routes.
    assert.equal((await h.request('GET', '/api/drips/missing')).status, 404);
    assert.equal((await h.request('DELETE', '/api/drips/missing')).status, 404);
    assert.equal((await h.request('POST', '/api/drips/missing/stop')).status, 404);
  } finally {
    await h.close();
  }
});

test('configured but disconnected Google reports not_connected for resolve and drips', async () => {
  const h = await makeServer({ env: { GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' } });
  try {
    const status = await h.request('GET', '/api/status');
    assert.equal(status.json.google.configured, true);
    assert.equal(status.json.google.connected, false);
    assert.match(status.json.google.redirectUri, /\/api\/auth\/google\/callback$/);

    const resolve = await h.request('POST', '/api/google/resolve', { url: 'abcdefghijklmnopqrstuvwxyz' });
    assert.equal(resolve.status, 401);
    assert.equal(resolve.json.code, 'not_connected');

    const drip = await h.request('POST', '/api/drips', {
      text: 'Hello world.',
      durationMs: 60_000,
      target: { type: 'google', mode: 'new' },
    });
    assert.equal(drip.status, 401);
    assert.equal(drip.json.code, 'not_connected');

    // Starting OAuth redirects to Google's consent screen with the right parameters.
    const auth = await h.request('GET', '/api/auth/google', undefined, { redirect: 'manual' });
    assert.equal(auth.status, 302);
    const loc = new URL(auth.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(loc.searchParams.get('client_id'), 'client-id');
    assert.equal(loc.searchParams.get('response_type'), 'code');
    assert.match(loc.searchParams.get('scope'), /documents/);
    assert.match(loc.searchParams.get('scope'), /userinfo\.email/);
    assert.equal(loc.searchParams.get('redirect_uri'), status.json.google.redirectUri);
    assert.ok(loc.searchParams.get('state'));
    assert.equal(loc.searchParams.get('access_type'), 'offline');
  } finally {
    await h.close();
  }
});

test('state persists across server restarts in the same data directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendrip-restart-'));
  try {
    let t = Date.parse('2026-03-02T12:00:00Z');
    const config = loadConfig({ OPENDRIP_DATA_DIR: dir });
    const first = createApp({ config, now: () => t });
    await new Promise((resolve) => first.server.listen(0, '127.0.0.1', resolve));
    const base1 = `http://127.0.0.1:${first.server.address().port}`;
    const created = await (
      await fetch(`${base1}/api/drips`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Survives restart',
          text: 'This drip keeps going across a server restart.',
          durationMs: 60_000,
          options: { typos: false, revisionSweep: false },
          target: { type: 'local' },
        }),
      })
    ).json();
    for (let i = 0; i < 10; i++) {
      t += 250;
      await first.engine.tick();
    }
    await first.close();

    // "Restart": new app instance on the same data directory and clock.
    const second = createApp({ config, now: () => t });
    await new Promise((resolve) => second.server.listen(0, '127.0.0.1', resolve));
    const base2 = `http://127.0.0.1:${second.server.address().port}`;
    const detail = await (await fetch(`${base2}/api/drips/${created.drip.id}`)).json();
    assert.equal(detail.drip.status, 'running');
    assert.equal(detail.drip.title, 'Survives restart');
    assert.ok(detail.events.length > 0);

    for (let i = 0; i < 260 && second.engine.listDrips().some((d) => d.status === 'running'); i++) {
      t += 250;
      await second.engine.tick();
    }
    const done = await (await fetch(`${base2}/api/drips/${created.drip.id}`)).json();
    assert.equal(done.drip.status, 'completed');
    const doc = await (await fetch(`${base2}/api/docs/${created.drip.targetDocId}`)).json();
    assert.equal(doc.doc.content, 'This drip keeps going across a server restart.');
    await second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------ quality of life ----------------------------- */

test('scheduled start: create, start now, auto-start, cancel and validation', async () => {
  const h = await makeServer();
  try {
    const startAt = h.clock.now() + 60 * 60_000;
    const created = await h.request('POST', '/api/drips', {
      title: 'Scheduled essay',
      text: 'A scheduled drip waits for its moment and then writes the whole draft.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
      startAt,
    });
    assert.equal(created.status, 201);
    const drip = created.json.drip;
    assert.equal(drip.status, 'scheduled');
    assert.equal(drip.scheduled, true);
    assert.equal(drip.startAt, startAt);
    assert.equal(drip.startedAt, startAt);
    assert.equal(drip.progress, 0);
    assert.equal(drip.wordsDone, 0);
    assert.deepEqual(created.json.events.map((e) => e.type), ['scheduled']);
    assert.equal(created.json.text, 'A scheduled drip waits for its moment and then writes the whole draft.');

    // Nothing is written while scheduled, even as time passes towards the start.
    await h.tick(10_000);
    assert.equal((await h.request('GET', `/api/docs/${drip.targetDocId}`)).json.doc.content, '');
    const still = (await h.request('GET', `/api/drips/${drip.id}`)).json.drip;
    assert.equal(still.status, 'scheduled');
    assert.equal(still.wordsDone, 0);

    // Scheduled drips are active: cannot be deleted, paused, resumed or finished.
    assert.equal((await h.request('DELETE', `/api/drips/${drip.id}`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${drip.id}/pause`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${drip.id}/resume`)).status, 409);
    assert.equal((await h.request('POST', `/api/drips/${drip.id}/finish`)).status, 409);

    // Start now begins it immediately and drops the schedule.
    const started = await h.request('POST', `/api/drips/${drip.id}/start-now`);
    assert.equal(started.status, 200);
    assert.equal(started.json.drip.status, 'running');
    assert.equal(started.json.drip.startAt, null);
    assert.equal((await h.request('POST', `/api/drips/${drip.id}/start-now`)).status, 409);
    for (let i = 0; i < 4; i++) await h.tick();
    const running = (await h.request('GET', `/api/drips/${drip.id}`)).json;
    assert.ok(running.drip.wordsDone > 0);
    assert.ok(running.events.some((e) => e.type === 'started'));

    // Finish now lands the rest of the draft exactly.
    const finished = await h.request('POST', `/api/drips/${drip.id}/finish`);
    assert.equal(finished.status, 200);
    assert.equal(finished.json.drip.status, 'completed');
    assert.equal(finished.json.drip.wordsDone, finished.json.drip.wordsTotal);
    assert.equal(
      (await h.request('GET', `/api/docs/${drip.targetDocId}`)).json.doc.content,
      'A scheduled drip waits for its moment and then writes the whole draft.',
    );
    assert.equal((await h.request('POST', `/api/drips/${drip.id}/finish`)).status, 409);

    // A scheduled drip starts automatically once the clock reaches startAt.
    const later = h.clock.now() + 5_000;
    const auto = await h.request('POST', '/api/drips', {
      text: 'This one starts on its own.',
      durationMs: 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
      startAt: later,
    });
    assert.equal(auto.status, 201);
    assert.equal(auto.json.drip.status, 'scheduled');
    h.clock.advance(4_000);
    await h.app.engine.tick();
    assert.equal((await h.request('GET', `/api/drips/${auto.json.drip.id}`)).json.drip.status, 'scheduled');
    h.clock.advance(1_500);
    await h.app.engine.tick();
    const autoStarted = (await h.request('GET', `/api/drips/${auto.json.drip.id}`)).json;
    assert.equal(autoStarted.drip.status, 'running');
    assert.equal(autoStarted.drip.startAt, null);
    assert.ok(autoStarted.events.some((e) => e.type === 'started'));
    await h.runUntilIdle();
    assert.equal((await h.request('GET', `/api/drips/${auto.json.drip.id}`)).json.drip.status, 'completed');

    // Cancelling a scheduled drip leaves the document empty and allows deletion.
    const cancelled = await h.request('POST', '/api/drips', {
      text: 'Never mind.',
      durationMs: 60_000,
      target: { type: 'local' },
      startAt: h.clock.now() + 60_000,
    });
    const cancelId = cancelled.json.drip.id;
    const stopped = await h.request('POST', `/api/drips/${cancelId}/stop`);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.json.drip.status, 'stopped');
    const cancelDetail = (await h.request('GET', `/api/drips/${cancelId}`)).json;
    assert.equal(cancelDetail.events[cancelDetail.events.length - 1].label, 'Cancelled');
    assert.equal((await h.request('DELETE', `/api/drips/${cancelId}`)).status, 200);

    // Validation for startAt.
    const now = h.clock.now();
    for (const [startAtValue, re] of [
      [now - 10_000, /future/i],
      ['soon', /invalid/i],
      [now + 366 * 86_400_000, /a year/i],
    ]) {
      const bad = await h.request('POST', '/api/drips', {
        text: 'Hello world.',
        durationMs: 60_000,
        target: { type: 'local' },
        startAt: startAtValue,
      });
      assert.equal(bad.status, 400, `startAt ${startAtValue}`);
      assert.match(bad.json.error, re);
    }
  } finally {
    await h.close();
  }
});

test('finish now writes every remaining step with typos and revisions, from running or paused', async () => {
  const h = await makeServer();
  try {
    const created = await h.request('POST', '/api/drips', {
      title: 'Finish me',
      text: DRAFT,
      durationMs: 24 * 60 * 60_000,
      options: { typos: true, revisionSweep: true },
      target: { type: 'local' },
    });
    assert.equal(created.status, 201);
    const id = created.json.drip.id;
    const docId = created.json.drip.targetDocId;

    // Let a few steps land, pause, then finish from the paused state.
    for (let i = 0; i < 6; i++) await h.tick();
    assert.equal((await h.request('POST', `/api/drips/${id}/pause`)).status, 200);
    const finished = await h.request('POST', `/api/drips/${id}/finish`);
    assert.equal(finished.status, 200);
    assert.equal(finished.json.drip.status, 'completed');
    assert.equal(finished.json.drip.wordsDone, finished.json.drip.wordsTotal);
    assert.equal(finished.json.drip.progress, 1);
    assert.equal(finished.json.drip.pausedAt, null);

    const detail = (await h.request('GET', `/api/drips/${id}`)).json;
    const types = detail.events.map((e) => e.type);
    assert.ok(types.includes('typo'));
    assert.ok(types.includes('backspace'));
    assert.ok(types.includes('fix'));
    assert.ok(types.includes('revise-delete'));
    assert.ok(types.includes('revise-insert'));
    assert.equal(types[types.length - 1], 'completed');
    assert.equal(replay(detail.baseContent, detail.events), DRAFT);
    assert.equal((await h.request('GET', `/api/docs/${docId}`)).json.doc.content, DRAFT);

    // Finishing a drip from the running state also works; stats update.
    const second = await h.request('POST', '/api/drips', {
      text: 'Running drips can finish instantly too.',
      durationMs: 24 * 60 * 60_000,
      options: { typos: false, revisionSweep: false },
      target: { type: 'local' },
    });
    const secondId = second.json.drip.id;
    await h.tick();
    const done = await h.request('POST', `/api/drips/${secondId}/finish`);
    assert.equal(done.status, 200);
    assert.equal(done.json.drip.status, 'completed');
    assert.equal(
      (await h.request('GET', `/api/docs/${second.json.drip.targetDocId}`)).json.doc.content,
      'Running drips can finish instantly too.',
    );
    const status = await h.request('GET', '/api/status');
    assert.equal(status.json.stats.dripsCompleted, 2);
    assert.equal(status.json.stats.dripsActive, 0);
    assert.equal(status.json.sample.title.length > 0, true);
    assert.equal(status.json.runtime.mode, 'node');
    assert.equal(status.json.dataDir, h.dir);
  } finally {
    await h.close();
  }
});

test('config validates PORT and trims environment values', () => {
  assert.throws(() => loadConfig({ PORT: '8787.5' }), /PORT must be/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /PORT must be/);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT must be/);
  assert.equal(loadConfig({}).port, 8787);
  const cfg = loadConfig({ PORT: ' 9000 ', HOST: ' localhost ', OPENDRIP_DATA_DIR: ' /tmp/opendrip-config-test ' });
  assert.equal(cfg.port, 9000);
  assert.equal(cfg.host, 'localhost');
  assert.equal(cfg.dataDir, path.resolve('/tmp/opendrip-config-test'));
  assert.equal(loadConfig({ HOST: ' [::1] ' }).host, '::1');
});

test('two servers cannot share one data folder at the same time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendrip-lock-'));
  try {
    const config = loadConfig({ OPENDRIP_DATA_DIR: dir });
    const first = createApp({ config });
    assert.throws(() => createApp({ config }), (err) => err.code === 'OPENDRIP_IN_USE' && err.pid === process.pid);
    await first.close();
    const second = createApp({ config });
    await second.close();
    // Stale lock left by a dead process is reclaimed.
    fs.writeFileSync(
      path.join(dir, 'opendrip.lock'),
      JSON.stringify({ pid: 999999, host: os.hostname(), token: 'stale', startedAt: 0 }),
    );
    const third = createApp({ config });
    await third.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
