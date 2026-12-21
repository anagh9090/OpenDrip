import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './db.js';
import { createGoogleClient, GoogleError, googleDocUrl } from './google.js';
import { createEngine } from './engine.js';
import {
  DURATION_PRESETS,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
  DEFAULT_OPTIONS,
} from './planner.js';
import { normalizeWorkWindow, serverTimezone } from './workclock.js';
import { HttpError, randomId, countWords, slugifyFilename, normalizeNewlines, takeGraphemes } from './util.js';
import { PUBLIC_DIR, isSeaMode } from './config.js';
import { getEmbeddedAsset } from './assets.js';
import { SAMPLE_DRAFT, SAMPLE_TITLE } from './sample.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

const MAX_BODY_BYTES = 32 * 1024 * 1024;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
};

const HTML_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, err) {
  let status = 500;
  let message = 'Unexpected server error.';
  let code;
  if (err instanceof HttpError) {
    status = err.status;
    message = err.message;
    code = err.code;
  } else if (err instanceof GoogleError) {
    status = ['not_connected', 'reauth', 'not_configured'].includes(err.code) ? 401 : 502;
    message = err.message;
    code = err.code;
  } else {
    console.error('[opendrip] unhandled error:', err);
  }
  const payload = { error: message };
  if (code) payload.code = code;
  sendJson(res, status, payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large (32 MB limit).');
    chunks.push(chunk);
  }
  if (!size) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return parsed;
}

function decodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'Invalid URL encoding in the request path.');
  }
}

function parseOptions(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const opts = {
    wordByWord: 'wordByWord' in input ? Boolean(input.wordByWord) : DEFAULT_OPTIONS.wordByWord,
    typos: 'typos' in input ? Boolean(input.typos) : DEFAULT_OPTIONS.typos,
    revisionSweep: 'revisionSweep' in input ? Boolean(input.revisionSweep) : DEFAULT_OPTIONS.revisionSweep,
  };
  return opts;
}

function parseWorkWindow(raw) {
  try {
    return normalizeWorkWindow(raw, serverTimezone());
  } catch (err) {
    throw new HttpError(400, err.message);
  }
}

function parseTarget(raw) {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Choose where the drip should write.');
  const type = raw.type;
  if (type === 'local') {
    const docId = typeof raw.docId === 'string' && raw.docId.trim() ? raw.docId.trim() : null;
    return { type: 'local', docId };
  }
  if (type === 'google') {
    const mode = raw.mode === 'existing' ? 'existing' : 'new';
    if (mode === 'existing') {
      const docId = typeof raw.docId === 'string' ? raw.docId.trim() : '';
      if (!docId) throw new HttpError(400, 'Paste a Google Docs link or document ID.');
      return { type: 'google', mode, docId };
    }
    return { type: 'google', mode: 'new' };
  }
  throw new HttpError(400, 'Target type must be "local" or "google".');
}

export function createApp({ config, now = () => Date.now() }) {
  const store = new Store(config.dataDir);
  const google = createGoogleClient({ store, config: config.google, now });
  const engine = createEngine({ store, google, now });

  // In-memory OAuth state store (single-user, short-lived).
  const oauthStates = new Map();
  function issueOAuthState() {
    const at = now();
    for (const [k, exp] of oauthStates) if (exp <= at) oauthStates.delete(k);
    const state = randomId(18);
    oauthStates.set(state, at + 10 * 60_000);
    return state;
  }
  function consumeOAuthState(state) {
    if (!state || !oauthStates.has(state)) return false;
    const exp = oauthStates.get(state);
    oauthStates.delete(state);
    return exp > now();
  }

  function serveStatic(req, res, pathname) {
    let rel;
    if (pathname === '/' || pathname === '/index.html') rel = 'index.html';
    else if (pathname === '/app' || pathname === '/app/' || pathname === '/app.html') rel = 'app.html';
    else rel = pathname.replace(/^\/+/, '').replace(/\\/g, '/');

    const sendBuffer = (body, ext) => {
      const isHtml = ext === '.html';
      const headers = {
        ...SECURITY_HEADERS,
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': 'no-cache',
      };
      if (isHtml) headers['Content-Security-Policy'] = HTML_CSP;
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    };

    // Single-executable builds embed the web assets in the binary.
    if (!rel.split('/').includes('..')) {
      const embedded = getEmbeddedAsset(rel);
      if (embedded) {
        sendBuffer(embedded, path.extname(rel).toLowerCase());
        return;
      }
    }

    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const isHtml = ext === '.html';
      const headers = {
        ...SECURITY_HEADERS,
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
      };
      if (isHtml) headers['Content-Security-Policy'] = HTML_CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
  }

  function redirect(res, location) {
    res.writeHead(302, { ...SECURITY_HEADERS, Location: location, 'Cache-Control': 'no-store' });
    res.end();
  }

  function redirectApp(res, params) {
    const q = new URLSearchParams(params).toString();
    redirect(res, `/app${q ? `?${q}` : ''}#settings`);
  }

  async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;
    const query = url.searchParams;

    /* ------------------------------ status ------------------------------ */
    if (method === 'GET' && pathname === '/api/status') {
      return sendJson(res, 200, {
        name: 'OpenDrip',
        version: config.version,
        google: google.status(),
        server: { timezone: serverTimezone(), now: now() },
        runtime: {
          mode: isSeaMode() ? 'binary' : 'node',
          node: process.version,
          platform: process.platform,
          arch: process.arch,
        },
        dataDir: config.dataDir,
        sample: { title: SAMPLE_TITLE, text: SAMPLE_DRAFT },
        limits: { minDurationMs: MIN_DURATION_MS, maxDurationMs: MAX_DURATION_MS },
        presets: DURATION_PRESETS,
        defaults: DEFAULT_OPTIONS,
        stats: store.stats(),
      });
    }

    /* ------------------------------ OAuth ------------------------------- */
    if (method === 'GET' && pathname === '/api/auth/google') {
      if (!google.isConfigured()) {
        throw new HttpError(400, 'Google OAuth is not configured on this server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then restart.', 'google_not_configured');
      }
      const state = issueOAuthState();
      return redirect(res, google.authUrl(state));
    }

    if (method === 'GET' && pathname === '/api/auth/google/callback') {
      const error = query.get('error');
      if (error) return redirectApp(res, { google: 'error', message: error === 'access_denied' ? 'Google access was cancelled.' : `Google sign-in failed: ${error}` });
      const state = query.get('state');
      if (!consumeOAuthState(state)) return redirectApp(res, { google: 'error', message: 'Sign-in link expired or was invalid. Please try again.' });
      const code = query.get('code');
      if (!code) return redirectApp(res, { google: 'error', message: 'Google did not return an authorization code.' });
      try {
        await google.exchangeCode(code);
        return redirectApp(res, { google: 'connected' });
      } catch (err) {
        return redirectApp(res, { google: 'error', message: err.message || 'Could not connect Google.' });
      }
    }

    if (method === 'POST' && pathname === '/api/auth/google/disconnect') {
      await google.disconnect();
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/google/resolve') {
      const body = await readJsonBody(req);
      if (!google.isConfigured()) throw new HttpError(400, 'Google Docs is not configured on this server.', 'google_not_configured');
      if (!google.isConnected()) throw new HttpError(401, 'Connect your Google account first.', 'not_connected');
      const docId = google.parseDocId(body.url || body.docId || '');
      if (!docId) throw new HttpError(400, 'That does not look like a Google Docs link or document ID.');
      const meta = await google.getDocumentMeta(docId);
      return sendJson(res, 200, { docId, title: meta.title, url: googleDocUrl(docId) });
    }

    /* --------------------------- local documents ------------------------ */
    if (method === 'GET' && pathname === '/api/docs') {
      const docs = store.listDocs().map((d) => ({
        id: d.id,
        title: d.title,
        content: d.content,
        words: countWords(d.content),
        createdAt: d.created_at,
        updatedAt: d.updated_at,
      }));
      return sendJson(res, 200, { docs });
    }

    if (method === 'POST' && pathname === '/api/docs') {
      const body = await readJsonBody(req);
      const title = typeof body.title === 'string' && body.title.trim() ? takeGraphemes(body.title.trim(), 120) : 'Untitled document';
      const doc = store.createDoc({ id: randomId(), title, content: '', now: now() });
      return sendJson(res, 201, {
        doc: { id: doc.id, title: doc.title, content: doc.content, words: 0, createdAt: doc.created_at, updatedAt: doc.updated_at },
      });
    }

    let m = /^\/api\/docs\/([^/]+)$/.exec(pathname);
    if (m && method === 'GET') {
      const doc = store.getDoc(decodeParam(m[1]));
      if (!doc) throw new HttpError(404, 'Document not found.');
      return sendJson(res, 200, { doc: { id: doc.id, title: doc.title, content: doc.content, words: countWords(doc.content), createdAt: doc.created_at, updatedAt: doc.updated_at } });
    }
    if (m && method === 'PATCH') {
      const id = decodeParam(m[1]);
      const doc = store.getDoc(id);
      if (!doc) throw new HttpError(404, 'Document not found.');
      const body = await readJsonBody(req);
      const raw = typeof body.title === 'string' ? body.title.trim() : '';
      if (!raw) throw new HttpError(400, 'Document title cannot be empty.');
      const title = takeGraphemes(raw, 120);
      const stamp = now();
      store.updateDoc(id, { title, updated_at: stamp });
      // Keep drip cards and detail headers in step with the renamed document.
      for (const drip of store.listDripsByTarget('local', id)) {
        store.updateDrip(drip.id, { doc_title: title });
      }
      const updated = store.getDoc(id);
      return sendJson(res, 200, {
        doc: { id: updated.id, title: updated.title, content: updated.content, words: countWords(updated.content), createdAt: updated.created_at, updatedAt: updated.updated_at },
      });
    }
    if (m && method === 'DELETE') {
      const id = decodeParam(m[1]);
      const doc = store.getDoc(id);
      if (!doc) throw new HttpError(404, 'Document not found.');
      const busy = store.listDripsByTarget('local', id).some((d) => d.status === 'running' || d.status === 'paused' || d.status === 'scheduled');
      if (busy) throw new HttpError(409, 'This document has an active drip. Stop it before deleting the document.');
      store.deleteDoc(id);
      return sendJson(res, 200, { ok: true });
    }

    m = /^\/api\/docs\/([^/]+)\/export$/.exec(pathname);
    if (m && method === 'GET') {
      const doc = store.getDoc(decodeParam(m[1]));
      if (!doc) throw new HttpError(404, 'Document not found.');
      const filename = `${slugifyFilename(doc.title)}.txt`;
      const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
      const body = doc.content;
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      });
      return res.end(body);
    }

    /* ------------------------------- drips ------------------------------ */
    if (method === 'GET' && pathname === '/api/drips') {
      return sendJson(res, 200, { drips: engine.listDrips(), serverNow: now() });
    }

    if (method === 'POST' && pathname === '/api/drips') {
      const body = await readJsonBody(req);
      if (typeof body.text !== 'string') throw new HttpError(400, 'Paste a draft first — the text is empty.');
      const durationMs = Number(body.durationMs);
      if (!Number.isFinite(durationMs)) throw new HttpError(400, 'Choose a duration for the drip.');
      const options = parseOptions(body.options);
      const workWindow = parseWorkWindow(body.workWindow);
      const target = parseTarget(body.target);
      const title = typeof body.title === 'string' ? body.title : '';
      const drip = await engine.createDrip({ title, text: body.text, durationMs, options, workWindow, target, startAt: body.startAt });
      return sendJson(res, 201, engine.getDripDetail(drip.id));
    }

    m = /^\/api\/drips\/([^/]+)$/.exec(pathname);
    if (m && method === 'GET') {
      const id = decodeParam(m[1]);
      return sendJson(res, 200, engine.getDripDetail(id, query.get('after')));
    }
    if (m && method === 'DELETE') {
      await engine.deleteDrip(decodeParam(m[1]));
      return sendJson(res, 200, { ok: true });
    }

    m = /^\/api\/drips\/([^/]+)\/(pause|resume|stop|start-now|finish)$/.exec(pathname);
    if (m && method === 'POST') {
      const id = decodeParam(m[1]);
      const action = m[2];
      if (action === 'pause') await engine.pause(id);
      else if (action === 'resume') await engine.resume(id);
      else if (action === 'start-now') await engine.startNow(id);
      else if (action === 'finish') {
        const done = await engine.finish(id);
        if (!done) throw new HttpError(409, 'The drip was stopped before it could finish.');
      } else await engine.stop(id);
      return sendJson(res, 200, { drip: engine.getDrip(id) });
    }

    throw new HttpError(404, 'Not found.');
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    const pathname = url.pathname;
    if (pathname.startsWith('/api/')) {
      handleApi(req, res, url).catch((err) => {
        if (res.headersSent) {
          res.end();
          return;
        }
        sendError(res, err);
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
      return;
    }
    serveStatic(req, res, pathname);
  });

  async function close() {
    engine.stopTimer();
    await new Promise((resolve) => server.close(() => resolve()));
    store.close();
  }

  return { server, store, engine, google, config, close };
}
