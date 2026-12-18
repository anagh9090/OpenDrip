import {
  planDrip,
  applyOpToString,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
  DEFAULT_OPTIONS,
} from './planner.js';
import { isInWorkWindow, nextWindowStart, estimateEnd } from './workclock.js';
import { HttpError, randomId, randomSeed, normalizeNewlines, clamp } from './util.js';
import { GoogleError, googleDocUrl } from './google.js';

export const TICK_INTERVAL_MS = 250;
const MAX_TICK_DELTA_MS = 10_000; // gaps longer than this are treated as server downtime
const MAX_STEPS_PER_TICK = 3;
const ACTIVE_STATUSES = new Set(['running', 'paused', 'scheduled']);
const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

const STEP_LABELS = {
  text: 'Continued writing',
  typo: 'Typo',
  backspace: 'Backspace',
  fix: 'Fixed typo & continued',
  'revise-delete': 'Re-read & revised',
  'revise-typo': 'Retyped with a typo',
  'revise-backspace': 'Backspace',
  'revise-insert': 'Corrected revision',
};

function toHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err instanceof GoogleError) {
    const status =
      err.code === 'not_connected' || err.code === 'reauth' || err.code === 'not_configured' ? 401 : 502;
    return new HttpError(status, err.message, err.code);
  }
  return new HttpError(500, err?.message || 'Unexpected error');
}

function validateDraft(text) {
  const normalized = normalizeNewlines(text ?? '');
  if (!normalized.trim()) throw new HttpError(400, 'Paste a draft first — the text is empty.');
  if (normalized.length > 200_000) throw new HttpError(400, 'Draft is too long (200,000 character limit).');
  return normalized;
}

function validateDuration(ms) {
  const n = Number(ms);
  if (!Number.isInteger(n)) throw new HttpError(400, 'Duration is invalid.');
  if (n < MIN_DURATION_MS) throw new HttpError(400, 'Duration must be at least 1 minute.');
  if (n > MAX_DURATION_MS) throw new HttpError(400, 'Duration can be at most 30 days.');
  return n;
}

export function deriveTitle(text) {
  const line = String(text).split('\n').map((l) => l.trim()).find(Boolean) || 'Untitled drip';
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

/** Separator inserted before the draft when continuing an existing document. */
export function computePrefix(baseContent) {
  if (!baseContent) return '';
  return baseContent.endsWith('\n') ? '\n' : '\n\n';
}

export function createEngine({ store, google, now = () => Date.now() }) {
  const endCache = new Map();
  let timer = null;
  let queue = Promise.resolve();

  /** Serialize all engine work so steps, lifecycle changes and target checks never interleave. */
  function serialize(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  function requireDrip(id) {
    const drip = store.getDrip(id);
    if (!drip) throw new HttpError(404, 'Drip not found.');
    return drip;
  }

  function assertNoActiveDrip(targetType, targetDocId) {
    const existing = store
      .listDripsByTarget(targetType, targetDocId)
      .find((d) => ACTIVE_STATUSES.has(d.status));
    if (existing) {
      throw new HttpError(
        409,
        'That document already has an active drip. Wait for it to finish or stop it first.',
        'doc_busy',
      );
    }
  }

  /* ------------------------------ summaries ----------------------------- */

  function summary(drip, at = now()) {
    const ww = drip.work_window;
    const waiting = drip.status === 'running' && Boolean(ww?.enabled) && !isInWorkWindow(at, ww);
    return {
      id: drip.id,
      title: drip.title,
      status: drip.status,
      targetType: drip.target_type,
      targetDocId: drip.target_doc_id,
      targetUrl: drip.target_url,
      docTitle: drip.doc_title,
      durationMs: drip.duration_ms,
      activeMs: drip.active_ms,
      progress: drip.duration_ms > 0 ? clamp(drip.active_ms / drip.duration_ms, 0, 1) : 0,
      wordsTotal: drip.words_total,
      wordsDone: drip.words_done,
      charsTotal: drip.chars_total,
      stepCount: drip.step_count,
      stepIndex: drip.step_index,
      createdAt: drip.created_at,
      startedAt: drip.started_at,
      startAt: drip.start_at ?? null,
      scheduled: drip.status === 'scheduled',
      endsAt: drip.ends_at,
      pausedAt: drip.paused_at,
      completedAt: drip.completed_at,
      waiting,
      nextWindowAt: waiting ? nextWindowStart(at, ww) : null,
      options: {
        wordByWord: Boolean(drip.options?.wordByWord),
        typos: Boolean(drip.options?.typos),
        revisionSweep: Boolean(drip.options?.revisionSweep),
      },
      workWindow: ww ?? null,
      error: drip.error ?? null,
    };
  }

  function listDrips() {
    const at = now();
    return store.listDrips().map((d) => summary(d, at));
  }

  function getDripDetail(id, afterEventId = null) {
    const drip = requireDrip(id);
    const after = afterEventId == null || afterEventId === '' ? null : Number(afterEventId);
    if (after != null && !Number.isFinite(after)) throw new HttpError(400, 'Invalid event cursor.');
    const events = store.listEvents(id, after);
    const detail = { drip: summary(drip), events, serverNow: now() };
    if (after == null) {
      detail.baseContent = drip.base_content;
      detail.text = drip.text;
    }
    return detail;
  }

  function addLifecycleEvent(dripId, type, label, at, extra = {}) {
    const drip = store.getDrip(dripId);
    return store.addEvent(dripId, {
      ts: at,
      type,
      label,
      words: drip?.words_done ?? 0,
      chars: 0,
      op: null,
      ...extra,
    });
  }

  /* ------------------------------ creating ------------------------------ */

  async function prepareTarget(target, dripTitle) {
    if (!target || typeof target !== 'object') throw new HttpError(400, 'Choose where the drip should write.');
    if (target.type === 'local') {
      if (target.docId) {
        const doc = store.getDoc(String(target.docId));
        if (!doc) throw new HttpError(404, 'Local document not found.');
        assertNoActiveDrip('local', doc.id);
        return {
          targetType: 'local',
          targetDocId: doc.id,
          targetUrl: null,
          docTitle: doc.title,
          baseContent: doc.content,
          regionStart: doc.content.length,
        };
      }
      const doc = store.createDoc({ id: randomId(), title: dripTitle, content: '', now: now() });
      return { targetType: 'local', targetDocId: doc.id, targetUrl: null, docTitle: doc.title, baseContent: '', regionStart: 0 };
    }

    if (target.type === 'google') {
      if (!google.isConfigured()) {
        throw new HttpError(400, 'Google Docs is not configured on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or use a local document.', 'google_not_configured');
      }
      if (!google.isConnected()) {
        throw new HttpError(401, 'Connect your Google account first (Settings → Google Docs).', 'not_connected');
      }
      try {
        if (target.mode === 'existing') {
          const docId = google.parseDocId(target.docId || target.url || '');
          if (!docId) throw new HttpError(400, 'Paste a valid Google Docs URL or document ID.');
          assertNoActiveDrip('google', docId);
          const doc = await google.getDocument(docId);
          const state = google.extractDocState(doc);
          return {
            targetType: 'google',
            targetDocId: docId,
            targetUrl: googleDocUrl(docId),
            docTitle: state.title || 'Untitled Google Doc',
            baseContent: state.baseContent,
            regionStart: state.appendIndex,
          };
        }
        const created = await google.createDocument(dripTitle);
        const doc = await google.getDocument(created.documentId);
        const state = google.extractDocState(doc);
        return {
          targetType: 'google',
          targetDocId: created.documentId,
          targetUrl: googleDocUrl(created.documentId),
          docTitle: state.title || dripTitle,
          baseContent: state.baseContent,
          regionStart: state.appendIndex,
        };
      } catch (err) {
        throw toHttpError(err);
      }
    }

    throw new HttpError(400, 'Unknown target type. Use "local" or "google".');
  }

  function createDrip(input) {
    return serialize(async () => {
      const { title, text, durationMs, options = {}, workWindow = null, target, startAt = null } = input;
      const normalized = validateDraft(text);
      const dur = validateDuration(durationMs);
      const opts = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
      const cleanOpts = {
        wordByWord: Boolean(opts.wordByWord),
        typos: Boolean(opts.typos),
        revisionSweep: Boolean(opts.revisionSweep),
      };
      let cleanTitle = typeof title === 'string' ? title.trim().slice(0, 120) : '';
      if (!cleanTitle) cleanTitle = deriveTitle(normalized);

      const createdAt = now();
      let startAtMs = null;
      if (startAt != null && startAt !== '') {
        const n = Number(startAt);
        if (!Number.isFinite(n)) throw new HttpError(400, 'Start time is invalid.');
        if (n < createdAt + 1000) throw new HttpError(400, 'Scheduled start time must be in the future.');
        if (n > createdAt + MAX_SCHEDULE_AHEAD_MS) {
          throw new HttpError(400, 'Scheduled start time can be at most a year ahead.');
        }
        startAtMs = Math.round(n);
      }
      const prepared = await prepareTarget(target, cleanTitle);
      const prefix = computePrefix(prepared.baseContent);

      let plan;
      try {
        plan = planDrip({ text: normalized, durationMs: dur, seed: randomSeed(), options: cleanOpts, prefix });
      } catch (err) {
        throw new HttpError(400, err.message);
      }

      const drip = {
        id: randomId(),
        title: cleanTitle,
        text: normalized,
        prefix,
        target_type: prepared.targetType,
        target_doc_id: prepared.targetDocId,
        target_url: prepared.targetUrl,
        doc_title: prepared.docTitle,
        status: startAtMs != null ? 'scheduled' : 'running',
        duration_ms: dur,
        active_ms: 0,
        last_tick_at: startAtMs ?? createdAt,
        started_at: startAtMs ?? createdAt,
        start_at: startAtMs,
        ends_at: estimateEnd(startAtMs ?? createdAt, dur, workWindow),
        paused_at: null,
        total_paused_ms: 0,
        completed_at: null,
        step_index: 0,
        step_count: plan.steps.length,
        words_total: plan.meta.wordCount,
        words_done: 0,
        chars_total: plan.meta.charCount,
        options: cleanOpts,
        work_window: workWindow ?? null,
        plan: plan.steps,
        region_start: prepared.regionStart,
        base_content: prepared.baseContent,
        error: null,
        created_at: createdAt,
        updated_at: createdAt,
      };
      store.createDrip(drip);
      if (startAtMs != null) addLifecycleEvent(drip.id, 'scheduled', 'Scheduled', createdAt);
      return store.getDrip(drip.id);
    });
  }

  /* ------------------------------ stepping ------------------------------ */

  async function applyStep(drip, step, at) {
    if (drip.target_type === 'local') {
      const doc = store.getDoc(drip.target_doc_id);
      if (!doc) throw new Error('The local document for this drip no longer exists.');
      const content = applyOpToString(doc.content, drip.region_start, step);
      store.updateDoc(doc.id, { content, updated_at: at });
      return;
    }
    // google
    const abs = drip.region_start + step.at;
    if (step.op === 'insert') {
      await google.insertText(drip.target_doc_id, abs, step.text);
    } else {
      await google.deleteRange(drip.target_doc_id, abs, abs + step.len);
    }
  }

  function eventForStep(drip, step, index, at) {
    let label = STEP_LABELS[step.kind] || 'Continued writing';
    if (step.kind === 'text' && index === 0) label = 'Started writing';
    const op = step.op === 'insert' ? { op: 'insert', at: step.at, text: step.text } : { op: 'delete', at: step.at, len: step.len };
    return {
      ts: at,
      type: step.kind,
      label,
      words: step.wordsAfter,
      chars: step.op === 'insert' ? step.text.length : step.len,
      op,
      step: index,
    };
  }

  async function verifyGoogleDrip(drip, at) {
    try {
      const doc = await google.getDocument(drip.target_doc_id);
      const state = google.extractDocState(doc);
      const expected = drip.prefix + drip.text;
      if (!state.baseContent.endsWith(expected)) {
        addLifecycleEvent(
          drip.id,
          'warning',
          'The document text differs from the draft — it may have been edited while the drip was running.',
          at,
        );
      }
    } catch (err) {
      addLifecycleEvent(drip.id, 'warning', `Could not verify the final document: ${err.message}`, at);
    }
  }

  async function tickDrip(drip, at) {
    const ww = drip.work_window;
    const inWin = isInWorkWindow(at, ww);

    if (!inWin) {
      // Time outside the work window never counts as active writing time.
      const patch = { last_tick_at: at, updated_at: at };
      const cache = endCache.get(drip.id);
      if (!cache || cache.inWin !== false) {
        patch.ends_at = estimateEnd(at, drip.duration_ms - drip.active_ms, ww);
        endCache.set(drip.id, { inWin: false, at });
      }
      store.updateDrip(drip.id, patch);
      return;
    }

    let delta = at - drip.last_tick_at;
    if (delta < 0 || delta > MAX_TICK_DELTA_MS) delta = 0; // server was offline or asleep
    const activeMs = Math.min(drip.duration_ms, drip.active_ms + delta);
    const steps = drip.plan;
    let stepIndex = drip.step_index;
    let wordsDone = drip.words_done;
    let executed = 0;
    let failure = null;

    while (stepIndex < steps.length && steps[stepIndex].a <= activeMs && executed < MAX_STEPS_PER_TICK) {
      const step = steps[stepIndex];
      try {
        await applyStep(drip, step, at);
      } catch (err) {
        failure = err;
        break;
      }
      store.addEvent(drip.id, eventForStep(drip, step, stepIndex, at));
      wordsDone = step.wordsAfter;
      stepIndex++;
      executed++;
      // Persist progress with every step so a crash mid-tick cannot replay it.
      store.updateDrip(drip.id, { step_index: stepIndex, words_done: wordsDone, updated_at: at });
    }

    if (failure) {
      const message = failure?.message || 'Unknown error';
      store.updateDrip(drip.id, {
        status: 'error',
        error: message,
        active_ms: activeMs,
        last_tick_at: at,
        step_index: stepIndex,
        words_done: wordsDone,
        updated_at: at,
      });
      store.addEvent(drip.id, { ts: at, type: 'error', label: `Stopped with an error: ${message}`, words: wordsDone, chars: 0, op: null });
      endCache.delete(drip.id);
      return;
    }

    const completed = stepIndex >= steps.length;
    const patch = {
      active_ms: activeMs,
      last_tick_at: at,
      step_index: stepIndex,
      words_done: wordsDone,
      updated_at: at,
    };
    if (completed) {
      patch.status = 'completed';
      patch.completed_at = at;
      patch.ends_at = at;
      endCache.delete(drip.id);
    } else {
      const cache = endCache.get(drip.id);
      if (!ww || !cache || cache.inWin !== true || at - cache.at > 30_000) {
        patch.ends_at = estimateEnd(at, drip.duration_ms - activeMs, ww);
        endCache.set(drip.id, { inWin: true, at });
      }
    }
    store.updateDrip(drip.id, patch);

    if (completed) {
      store.addEvent(drip.id, {
        ts: at,
        type: 'completed',
        label: drip.options?.revisionSweep ? 'Finished writing & final revision' : 'Finished writing',
        words: drip.words_total,
        chars: 0,
        op: null,
      });
      if (drip.target_type === 'google') await verifyGoogleDrip(drip, at);
    }
  }

  function activateScheduled(drip, at, label) {
    store.updateDrip(drip.id, {
      status: 'running',
      start_at: null,
      started_at: at,
      last_tick_at: at,
      ends_at: estimateEnd(at, drip.duration_ms, drip.work_window),
      updated_at: at,
    });
    addLifecycleEvent(drip.id, 'started', label, at);
    endCache.delete(drip.id);
  }

  function tick() {
    return serialize(async () => {
      const at = now();
      const scheduled = store.listDripsByStatus('scheduled');
      for (const drip of scheduled) {
        if (drip.start_at != null && drip.start_at <= at) activateScheduled(drip, at, 'Started writing');
      }
      const running = store.listDripsByStatus('running');
      for (const drip of running) {
        await tickDrip(drip, at);
      }
    });
  }

  function start(intervalMs = TICK_INTERVAL_MS) {
    if (timer) return;
    let busy = false;
    timer = setInterval(() => {
      // Skip this beat if the previous tick is still running or queued.
      if (busy) return;
      busy = true;
      tick()
        .catch((err) => console.error('[opendrip] tick failed:', err))
        .finally(() => {
          busy = false;
        });
    }, intervalMs);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  /* ----------------------------- lifecycle ------------------------------ */

  function pause(id) {
    return serialize(() => {
      const drip = requireDrip(id);
      if (drip.status !== 'running') throw new HttpError(409, `Only a running drip can be paused (this one is ${drip.status}).`);
      const at = now();
      store.updateDrip(id, { status: 'paused', paused_at: at, last_tick_at: at, updated_at: at });
      addLifecycleEvent(id, 'paused', 'Paused', at);
      endCache.delete(id);
      return store.getDrip(id);
    });
  }

  function resume(id) {
    return serialize(() => {
      const drip = requireDrip(id);
      if (drip.status !== 'paused' && drip.status !== 'error') {
        throw new HttpError(409, `Only a paused or errored drip can be resumed (this one is ${drip.status}).`);
      }
      if (drip.status === 'error' && drip.target_type === 'google' && !google.isConnected()) {
        throw new HttpError(401, 'Reconnect Google in Settings, then resume the drip.', 'not_connected');
      }
      const at = now();
      const pausedFor = drip.status === 'paused' && drip.paused_at ? Math.max(0, at - drip.paused_at) : 0;
      const remaining = Math.max(0, drip.duration_ms - drip.active_ms);
      store.updateDrip(id, {
        status: 'running',
        paused_at: null,
        last_tick_at: at,
        total_paused_ms: drip.total_paused_ms + pausedFor,
        error: null,
        ends_at: estimateEnd(at, remaining, drip.work_window),
        updated_at: at,
      });
      addLifecycleEvent(id, 'resumed', 'Resumed', at);
      endCache.delete(id);
      return store.getDrip(id);
    });
  }

  function startNow(id) {
    return serialize(() => {
      const drip = requireDrip(id);
      if (drip.status !== 'scheduled') {
        throw new HttpError(409, `Only a scheduled drip can be started now (this one is ${drip.status}).`);
      }
      const at = now();
      activateScheduled(drip, at, 'Started now');
      return store.getDrip(id);
    });
  }

  function stopDrip(id) {
    return serialize(() => {
      const drip = requireDrip(id);
      if (!['running', 'paused', 'error', 'scheduled'].includes(drip.status)) {
        throw new HttpError(409, `This drip is already ${drip.status}.`);
      }
      const at = now();
      const wasScheduled = drip.status === 'scheduled';
      store.updateDrip(id, {
        status: 'stopped',
        completed_at: at,
        ends_at: at,
        paused_at: null,
        start_at: null,
        last_tick_at: at,
        updated_at: at,
      });
      addLifecycleEvent(id, 'stopped', wasScheduled ? 'Cancelled' : 'Stopped', at);
      endCache.delete(id);
      return store.getDrip(id);
    });
  }

  /** Write every remaining step immediately, then complete the drip. */
  function finish(id) {
    return serialize(async () => {
      const drip = requireDrip(id);
      if (drip.status !== 'running' && drip.status !== 'paused') {
        throw new HttpError(409, `Only a running or paused drip can be finished now (this one is ${drip.status}).`);
      }
      const at = now();
      const steps = drip.plan;
      let stepIndex = drip.step_index;
      let wordsDone = drip.words_done;
      const stillActive = () => {
        const current = store.getDrip(drip.id);
        return current && (current.status === 'running' || current.status === 'paused') ? current : null;
      };
      try {
        while (stepIndex < steps.length) {
          if (!stillActive()) return null;
          const step = steps[stepIndex];
          await applyStep(drip, step, at);
          store.addEvent(drip.id, eventForStep(drip, step, stepIndex, at));
          wordsDone = step.wordsAfter;
          stepIndex++;
          store.updateDrip(drip.id, { step_index: stepIndex, words_done: wordsDone, updated_at: at });
        }
      } catch (err) {
        const message = err?.message || 'Unknown error';
        store.updateDrip(drip.id, {
          status: 'error',
          error: message,
          step_index: stepIndex,
          words_done: wordsDone,
          last_tick_at: at,
          updated_at: at,
        });
        store.addEvent(drip.id, { ts: at, type: 'error', label: `Stopped with an error: ${message}`, words: wordsDone, chars: 0, op: null });
        endCache.delete(id);
        throw toHttpError(err);
      }
      if (!stillActive()) return null;
      store.updateDrip(id, {
        status: 'completed',
        completed_at: at,
        ends_at: at,
        paused_at: null,
        active_ms: drip.duration_ms,
        last_tick_at: at,
        step_index: stepIndex,
        words_done: drip.words_total,
        error: null,
        updated_at: at,
      });
      endCache.delete(id);
      store.addEvent(id, {
        ts: at,
        type: 'completed',
        label: drip.options?.revisionSweep ? 'Finished writing & final revision' : 'Finished writing',
        words: drip.words_total,
        chars: 0,
        op: null,
      });
      if (drip.target_type === 'google') await verifyGoogleDrip(drip, at);
      return store.getDrip(id);
    });
  }

  function deleteDrip(id) {
    return serialize(() => {
      const drip = requireDrip(id);
      if (ACTIVE_STATUSES.has(drip.status)) {
        throw new HttpError(409, 'Stop the drip before deleting it.');
      }
      store.deleteDrip(id);
      endCache.delete(id);
    });
  }

  return {
    createDrip,
    listDrips,
    getDripDetail,
    getDrip: (id) => summary(requireDrip(id)),
    pause,
    resume,
    startNow,
    finish,
    stop: stopDrip,
    deleteDrip,
    tick,
    start,
    stopTimer: stop,
  };
}
