#!/usr/bin/env node
/**
 * Smoke-test a built single-file OpenDrip executable:
 *   node scripts/smoke-binary.mjs [path-to-binary]
 *
 * Verifies CLI commands, starts the server on a free port with a temporary
 * data folder, checks the embedded web assets and API, runs a local drip
 * through "finish now", and shuts the server down cleanly.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const platform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform;
const defaultBinary = path.join(ROOT, 'dist', `opendrip-${platform}-${process.arch}${process.platform === 'win32' ? '.exe' : ''}`);
const binary = path.resolve(process.argv[2] || defaultBinary);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, message) {
  if (!cond) throw new Error(`Smoke test failed: ${message}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function run(args, options = {}) {
  return spawnSync(binary, args, { encoding: 'utf8', timeout: 30_000, ...options });
}

async function waitFor(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return res;
    } catch {
      /* not ready yet */
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  assert(fs.existsSync(binary), `binary not found at ${binary} (run "npm run build:sea" first)`);
  console.log(`[smoke] ${binary}`);

  const version = run(['--version']);
  assert(version.status === 0, `--version exited ${version.status}: ${version.stderr}`);
  assert(/OpenDrip \d+\.\d+\.\d+/.test(version.stdout), `unexpected --version output: ${version.stdout}`);
  assert(/single executable/.test(version.stdout), '--version should mention single executable');
  assert(!/ExperimentalWarning/.test(version.stderr), `--version printed a Node warning: ${version.stderr}`);
  console.log(`[smoke] ${version.stdout.trim()}`);

  const help = run(['--help']);
  assert(help.status === 0 && /HOW TO USE IT/.test(help.stdout) && /opendrip demo/.test(help.stdout), '--help output incomplete');

  const guide = run(['guide']);
  assert(guide.status === 0 && /WHEN TO USE IT/.test(guide.stdout) && /USE IT HONESTLY/.test(guide.stdout), 'guide output incomplete');

  const serveHelp = run(['help', 'serve']);
  assert(serveHelp.status === 0 && /alias: serve/.test(serveHelp.stdout), 'help serve should show the start help page');

  const badPort = run(['--port', 'not-a-port']);
  assert(badPort.status === 1 && /Invalid port/.test(badPort.stderr), 'invalid --port should exit 1 with a clear message');

  const badHost = run(['--host', 'bad/host']);
  assert(badHost.status === 1 && /Invalid host/.test(badHost.stderr), 'invalid --host should exit 1 with a clear message');

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opendrip-smoke-'));
  const port = await freePort();
  const env = { ...process.env, NO_COLOR: '1', OPENDRIP_NO_OPEN: '1' };
  delete env.OPENDRIP_DATA_DIR;
  delete env.PORT;

  const child = spawn(binary, ['--port', String(port), '--data-dir', dataDir, '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));

  try {
    const base = `http://127.0.0.1:${port}`;
    await waitFor(`${base}/api/status`);

    const status = await (await fetch(`${base}/api/status`)).json();
    assert(status.name === 'OpenDrip', 'status.name');
    assert(status.runtime?.mode === 'binary', 'runtime.mode should be binary');
    assert(status.sample?.text?.length > 100, 'sample draft missing from status');

    for (const [p, needle, type] of [
      ['/', 'OpenDrip', 'text/html'],
      ['/app', 'id="view-composer"', 'text/html'],
      ['/app', 'id="help-dialog"', 'text/html'],
      ['/app', 'id="schedule-enabled"', 'text/html'],
      ['/js/app.js', 'OpenDrip dashboard', 'text/javascript'],
      ['/js/app.js', 'opendrip.composer.v1', 'text/javascript'],
      ['/css/app.css', '--accent', 'text/css'],
      ['/favicon.svg', '<svg', 'image/svg+xml'],
    ]) {
      const res = await fetch(base + p);
      const body = await res.text();
      assert(res.status === 200, `GET ${p} → ${res.status}`);
      assert((res.headers.get('content-type') || '').includes(type), `GET ${p} content-type ${res.headers.get('content-type')}`);
      assert(body.includes(needle), `GET ${p} body missing ${needle}`);
    }
    const csp = (await fetch(`${base}/app`)).headers.get('content-security-policy') || '';
    assert(csp.includes("script-src 'self'"), 'CSP header missing on /app');

    // A second launch against the same instance and data folder just reuses it.
    const second = run(['--port', String(port), '--data-dir', dataDir, '--no-open'], { env });
    assert(second.status === 0 && /already running/.test(second.stdout), `second launch should reuse the running instance:\n${second.stdout}\n${second.stderr}`);

    // Create a local drip, poll it, then finish it instantly and verify the doc.
    const created = await fetch(`${base}/api/drips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Smoke test',
        text: 'The quick brown fox jumps over the lazy dog. '.repeat(6).trim(),
        durationMs: 10 * 60_000,
        options: { typos: true, revisionSweep: true },
        target: { type: 'local' },
      }),
    });
    assert(created.status === 201, `POST /api/drips → ${created.status}`);
    const detail = await created.json();
    const dripId = detail.drip.id;
    assert(detail.drip.status === 'running', 'new drip should be running');
    assert(typeof detail.text === 'string' && detail.text.length > 0, 'detail should include draft text');

    await sleep(900);
    const mid = await (await fetch(`${base}/api/drips/${dripId}`)).json();
    assert(mid.drip.status === 'running' || mid.drip.status === 'completed', 'drip should keep running server-side');

    const finished = await fetch(`${base}/api/drips/${dripId}/finish`, { method: 'POST' });
    assert(finished.status === 200, `POST finish → ${finished.status}`);
    const done = await finished.json();
    assert(done.drip.status === 'completed', 'finish should complete the drip');
    assert(done.drip.wordsDone === done.drip.wordsTotal, 'finish should write every word');

    const doc = await (await fetch(`${base}/api/docs/${done.drip.targetDocId}`)).json();
    assert(doc.doc.content === detail.text, 'final local document should equal the draft exactly');

    // Scheduled drip: create in the future, then cancel it.
    const scheduled = await fetch(`${base}/api/drips`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'A scheduled drip should wait its turn.',
        durationMs: 5 * 60_000,
        target: { type: 'local' },
        startAt: Date.now() + 3600_000,
      }),
    });
    assert(scheduled.status === 201, `scheduled POST → ${scheduled.status}`);
    const sched = await scheduled.json();
    assert(sched.drip.status === 'scheduled', 'startAt should schedule the drip');
    const started = await fetch(`${base}/api/drips/${sched.drip.id}/start-now`, { method: 'POST' });
    assert(started.status === 200 && (await started.json()).drip.status === 'running', 'start-now should begin a scheduled drip');

    console.log('[smoke] API, assets, finish-now and scheduled start OK');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // Doctor should pass on a clean setup (port is free again after shutdown).
  const doctor = run(['doctor', '--data-dir', dataDir, '--port', String(port)]);
  assert(doctor.status === 0, `doctor exited ${doctor.status}:\n${doctor.stdout}\n${doctor.stderr}`);
  assert(/All good/.test(doctor.stdout), 'doctor should report all good');
  console.log('[smoke] doctor OK');
  console.log('[smoke] ✓ passed');
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
