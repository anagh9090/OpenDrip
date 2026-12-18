/* OpenDrip command-line interface: friendly first-run experience, guide,
 * doctor, demo and browser launcher. Runs from a source checkout and from
 * the bundled single executable. */

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { loadConfig, isSeaMode, readVersion, ROOT_DIR, PUBLIC_DIR } from './config.js';
import { createApp } from './app.js';
import { SAMPLE_DRAFT, SAMPLE_TITLE } from './sample.js';
import { hasEmbeddedAssets } from './assets.js';

/* --------------------------------- style --------------------------------- */

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = (t) => paint('1', t);
const dim = (t) => paint('2', t);
const blue = (t) => paint('38;5;63', t);
const green = (t) => paint('32', t);
const yellow = (t) => paint('33', t);
const red = (t) => paint('31', t);
const cyan = (t) => paint('36', t);

const out = (line = '') => process.stdout.write(`${line}\n`);
const errOut = (line = '') => process.stderr.write(`${line}\n`);

// Exit quietly when piped into `head` or similar.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
});
process.stderr.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
});

class CliError extends Error {
  constructor(message, hint = '') {
    super(message);
    this.hint = hint;
  }
}

function platformLabel() {
  return `${process.platform}-${process.arch}`;
}

function runtimeLabel() {
  return isSeaMode()
    ? `single executable · ${platformLabel()}`
    : `Node.js ${process.version} · ${platformLabel()}`;
}

/** How to invoke the CLI in the current mode (executable vs source checkout). */
function cli(args = '') {
  const base = isSeaMode() ? 'opendrip' : 'node server/index.js';
  return args ? `${base} ${args}` : base;
}

/* ------------------------------ arg parsing ------------------------------ */

const COMMANDS = ['start', 'serve', 'demo', 'guide', 'doctor', 'open', 'version', 'help'];

function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a === '-h' || a === '--help') flags.help = true;
    else if (a === '-v' || a === '--version') flags.version = true;
    else if (a === '--no-open') flags.noOpen = true;
    else if (a === '--quiet' || a === '-q') flags.quiet = true;
    else if (a === '-p' || a === '--port') {
      flags.port = argv[++i];
      if (flags.port == null) throw new CliError('Option --port needs a number.', `Example: ${cli('--port 9000')}`);
    } else if (a.startsWith('--port=')) flags.port = a.slice('--port='.length);
    else if (a === '--host') {
      flags.host = argv[++i];
      if (flags.host == null) throw new CliError('Option --host needs a value.', `Example: ${cli('--host 127.0.0.1')}`);
    } else if (a.startsWith('--host=')) flags.host = a.slice('--host='.length);
    else if (a === '--data-dir') {
      flags.dataDir = argv[++i];
      if (flags.dataDir == null) throw new CliError('Option --data-dir needs a folder path.', `Example: ${cli('--data-dir ./my-data')}`);
    } else if (a.startsWith('--data-dir=')) flags.dataDir = a.slice('--data-dir='.length);
    else if (a.startsWith('-')) throw new CliError(`Unknown option: ${a}`, `Run \`${cli('--help')}\` to see all options.`);
    else positionals.push(a);
  }
  if (flags.port != null) {
    const n = Number(flags.port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      throw new CliError(`Invalid port: ${flags.port}`, `Use a whole number between 1 and 65535, e.g. ${cli('--port 9000')}.`);
    }
  }
  if (flags.host != null) {
    const host = String(flags.host).trim().replace(/^\[(.*)\]$/, '$1');
    if (!host || /[\s/]/.test(host) || host.startsWith('-')) {
      throw new CliError(`Invalid host: ${String(flags.host) || '(empty)'}`, `Use an IP address or hostname, e.g. ${cli('--host 127.0.0.1')}.`);
    }
    flags.host = host;
  }
  if (flags.dataDir != null) {
    const dir = String(flags.dataDir).trim();
    if (!dir) throw new CliError('Option --data-dir needs a folder path.', `Example: ${cli('--data-dir ./my-data')}`);
    flags.dataDir = dir;
  }
  return { flags, positionals };
}

/* ------------------------------ environment ------------------------------ */

function loadEnvFileIfPresent(file) {
  if (!file || !fs.existsSync(file)) return false;
  try {
    process.loadEnvFile(file);
    return true;
  } catch {
    return false;
  }
}

/** Load .env from the working directory, next to the executable, and the data folder. */
function loadEnvFiles(flags) {
  const seen = new Set();
  const tryLoad = (file) => {
    const abs = path.resolve(file);
    if (seen.has(abs)) return;
    seen.add(abs);
    loadEnvFileIfPresent(abs);
  };
  tryLoad(path.join(process.cwd(), '.env'));
  if (isSeaMode()) tryLoad(path.join(path.dirname(process.execPath), '.env'));
  else tryLoad(path.join(ROOT_DIR, '.env'));

  const temp = buildConfig(flags, process.env);
  tryLoad(path.join(temp.dataDir, '.env'));
  return buildConfig(flags, process.env);
}

function buildConfig(flags, env, portOverride = null) {
  const merged = { ...env };
  if (flags.port != null) merged.PORT = String(flags.port);
  if (portOverride != null) merged.PORT = String(portOverride);
  if (flags.host != null) merged.HOST = flags.host;
  if (flags.dataDir != null) merged.OPENDRIP_DATA_DIR = flags.dataDir;
  return loadConfig(merged);
}

function urlHost(host) {
  const h = String(host || '').trim();
  return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
}

function probeHostFor(host) {
  if (!host || host === '127.0.0.1') return '127.0.0.1';
  if (host === '0.0.0.0') return '127.0.0.1';
  if (host === '::' || host === '::0') return '::1';
  return host;
}

function displayHostFor(host) {
  if (!host || host === '0.0.0.0' || host === '::' || host === '::0' || host === '127.0.0.1') return 'localhost';
  return urlHost(host);
}

function originFor(config) {
  return `http://${displayHostFor(config.host)}:${config.port}`;
}

function probeOriginFor(config) {
  return `http://${urlHost(probeHostFor(config.host))}:${config.port}`;
}

function appUrl(config, hash = '#composer') {
  return `${originFor(config)}/app${hash}`;
}

function homeUrl(config) {
  return `${originFor(config)}/`;
}

/** Compare two folder paths, resolving symlinks and Windows case differences. */
function sameDir(a, b) {
  const norm = (p) => {
    let s = String(p || '');
    try {
      s = fs.realpathSync(s);
    } catch {
      /* folder may not exist yet */
    }
    s = path.resolve(s);
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}

/* ------------------------------- networking ------------------------------ */

async function probeOpenDrip(port, host) {
  const url = `${probeOriginFor({ host, port })}/api/status`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.name === 'OpenDrip') return data;
  } catch {
    /* nothing listening, or not OpenDrip */
  }
  return null;
}

function isPortFree(port, host) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => tester.close(() => resolve(true)));
    tester.listen(port, host);
  });
}

function canOpenBrowser() {
  if (process.platform === 'darwin' || process.platform === 'win32') return true;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  return dirs.some((dir) => fs.existsSync(path.join(dir, 'xdg-open')));
}

function openUrl(url) {
  if (process.env.OPENDRIP_NO_OPEN === '1') return false;
  let cmd;
  let args;
  if (process.platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else if (process.platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
    cmd = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------- content -------------------------------- */

function demoPayload() {
  return {
    title: `Demo: ${SAMPLE_TITLE}`,
    text: SAMPLE_DRAFT,
    durationMs: 5 * 60_000,
    options: { wordByWord: false, typos: true, revisionSweep: true },
    target: { type: 'local' },
  };
}

function printHelp() {
  const v = readVersion();
  const example = (args, desc) => {
    const cmd = cli(args);
    const pad = ' '.repeat(Math.max(2, 30 - cmd.length));
    out(`    ${cyan(cmd)}${pad}${desc}`);
  };
  const command = (name, desc) => {
    const pad = ' '.repeat(Math.max(2, 18 - name.length));
    out(`    ${name}${pad}${desc}`);
  };
  out('');
  out(`  ${blue(bold('OpenDrip'))} ${dim(`v${v}`)} — paced writing for Google Docs and local documents`);
  out('');
  out(bold('  USAGE'));
  out(`    ${cli()} [command] [options]`);
  out('');
  out(bold('  WHAT IS OPENDRIP?'));
  out('    A free, open-source, self-hosted writing tool. Paste a draft you');
  out('    already wrote, pick a duration, and OpenDrip types it into a');
  out('    document a few words at a time — with natural pauses, occasional');
  out('    typos and fixes, and an optional end-of-session revision sweep.');
  out('');
  out(bold('  WHEN TO USE IT'));
  out('    • You have a finished draft and want it to land in a document');
  out('      gradually instead of all at once.');
  out('    • You want a calmer writing ritual: one session spread over an');
  out('      hour, a day, or a week — with a work window for office hours.');
  out('    • You publish or share drafts over time and want a natural version');
  out('      history with a timelapse you can replay.');
  out('    • You want your notes in local documents or your own Google Docs,');
  out('      without accounts, subscriptions or telemetry.');
  out('');
  out(bold('  WHY USE IT'));
  out('    • Free & open source (MIT), zero accounts, zero telemetry.');
  out('    • Local documents need no setup; Google Docs is optional and uses');
  out('      your own OAuth client.');
  out('    • Runs on your machine and keeps writing while the tab is closed.');
  out('    • Active writing time survives pauses, restarts and work windows.');
  out('    • Your words only: it never generates, rewrites or "humanizes"');
  out('      text. The final document is always exactly your draft.');
  out('');
  out(bold('  HOW TO USE IT'));
  out(`    1. Run ${cyan(cli())} — the dashboard opens in your browser.`);
  out('    2. Paste a draft, choose a duration, and pick a target (a local');
  out('       document or a Google Doc).');
  out('    3. Press Start. Come back any time to pause, resume, finish now,');
  out('       or watch the timelapse and version history.');
  out('');
  out(`    Try it in 10 seconds:  ${cyan(cli('demo'))}`);
  out(`    Read the full guide:   ${cyan(cli('guide'))}`);
  out('');
  out(bold('  COMMANDS'));
  command('start (default)', 'Start the server and open the dashboard');
  command('serve', 'Alias for start');
  command('demo', 'Start and open a ready-made sample drip');
  command('guide', 'Read what, when, why and how in your terminal');
  command('doctor', 'Check your setup and troubleshoot');
  command('open', 'Open the dashboard of a running instance');
  command('version', 'Show version and runtime information');
  command('help', `Show this help (or: ${cli('help <command>')})`);
  out('');
  out(bold('  OPTIONS'));
  out('    -p, --port <port>      Port to listen on (default 8787, env PORT)');
  out('        --host <host>      Interface to bind (default 127.0.0.1, env HOST)');
  out('        --data-dir <dir>   Where the database lives (env OPENDRIP_DATA_DIR)');
  out('        --no-open          Do not open the browser automatically');
  out('    -q, --quiet            Only print errors');
  out('    -h, --help             Show this help');
  out('    -v, --version          Show version');
  out('');
  out(bold('  EXAMPLES'));
  example('', 'Start OpenDrip and open the dashboard');
  example('demo', 'Watch a sample drip immediately');
  example('--port 9000', 'Use another port if 8787 is taken');
  example('--no-open', 'Start without opening a browser');
  example('doctor', 'Check data folder, port, Google setup');
  out('');
  out(bold('  QOL FEATURES'));
  out('    Schedule a start time · Finish now · Re-drip a draft · Work windows');
  out('    Word-by-word mode · Typos & fixes · Revision sweep · Timelapse');
  out('    Autosaved drafts · Import files by drag & drop · Browser');
  out('    notifications · Search · Keyboard shortcuts (press ? in the app)');
  out('');
  out(bold('  LEARN MORE'));
  out(`    Full guide in the dashboard: click the ? button, or run \`${cli('guide')}\`.`);
  out('    Data stays in your local SQLite database. Free & open source (MIT).');
  out('');
}

function printCommandHelp(cmd) {
  if (cmd === 'serve') cmd = 'start';
  const pages = {
    start: [
      `${cli('start')} — start the server and open the dashboard (default command; alias: serve)`,
      '',
      'Options: --port, --host, --data-dir, --no-open, --quiet',
      'If port 8787 is busy, OpenDrip opens the existing instance or picks the next free port.',
      'Running drips pause safely when you stop the server and resume on the next start.',
    ],
    demo: [
      `${cli('demo')} — start OpenDrip and create a ready-made sample drip`,
      '',
      'Creates a 5-minute local-document drip with typos and a revision sweep, then opens its',
      'live detail page. If OpenDrip is already running, the demo is added to that instance.',
    ],
    guide: [
      `${cli('guide')} — read the full guide in your terminal`,
      '',
      'Covers what OpenDrip is, when and why to use it, what you need, how it works, tips,',
      'the CLI reference, privacy and ethical use.',
    ],
    doctor: [
      `${cli('doctor')} — check that everything is set up correctly`,
      '',
      'Checks the runtime, data folder, database, port, Google Docs setup, browser launcher,',
      'timezone and bundled web assets. Exits 1 if a blocking problem is found.',
    ],
    open: [`${cli('open')} — open the dashboard of a running OpenDrip instance in your browser`],
    version: [`${cli('version')} — print the version, platform and runtime`],
    help: [`${cli('help')} — show the help text (or: ${cli('help <command>')})`],
  };
  const lines = pages[cmd];
  if (!lines) {
    out(`No help page for "${cmd}". Run \`${cli('--help')}\` to see all commands.`);
    return;
  }
  out('');
  for (const line of lines) out(`  ${line}`);
  out('');
}

function printVersion() {
  out(`OpenDrip ${readVersion()} (${process.platform}-${process.arch}${isSeaMode() ? ', single executable' : `, Node.js ${process.version}`})`);
}

function printGuide() {
  const v = readVersion();
  const commandLines = [
    ['', 'Start and open the dashboard'],
    ['demo', 'Start and open a sample drip'],
    ['guide', 'Show this guide'],
    ['doctor', 'Check runtime, data folder, port, Google setup'],
    ['open', 'Open the dashboard of a running instance'],
    ['--port 9000', 'Use a different port'],
    ['--no-open', 'Start without opening a browser'],
    ['--data-dir DIR', 'Store the database in a custom folder'],
    ['version', 'Show version and runtime'],
  ]
    .map(([args, desc]) => `${cli(args).padEnd(30)} ${desc}`)
    .join('\n');

  const sections = [
    [`${blue(bold('OpenDrip'))} ${dim(`v${v}`)} — the quick guide`, ''],
    [
      bold('WHAT IS OPENDRIP?'),
      "OpenDrip is a free, open-source, self-hosted paced-writing tool. You paste a\ndraft you already wrote, choose how long it should take, and OpenDrip types it\ninto a document a few words at a time. It adds natural pauses between sentences,\noccasional typos that get backspaced and fixed, and an optional revision sweep\nat the end. The result is always exactly your original draft.",
    ],
    [
      bold('WHEN TO USE IT'),
      "• You finished a draft and want it to land in a doc gradually, not in one paste.\n• You want a calmer routine: write in the morning, let the drip run through the\n  day, or spread a long piece over a week with a work window.\n• You publish or share work over time and want a version history you can replay.\n• You keep notes locally or in Google Docs and want a tool that stays out of\n  your way — no accounts, no subscription, no cloud middleman.",
    ],
    [
      bold('WHY USE IT'),
      "• Free & open source (MIT), zero telemetry, zero npm runtime dependencies.\n• Local documents work out of the box; Google Docs is optional and connects\n  with your own OAuth client.\n• Server-side engine: close the browser tab and it keeps writing. Pause, resume,\n  or restart the app — active writing time is preserved.\n• Work windows respect time zones and DST; time outside the window never counts.\n• Extra quality-of-life: schedule a start time, finish a drip instantly, re-drip\n  a draft, autosaved drafts, file import, search, notifications, shortcuts,\n  timelapse scrubbing and a single-file executable with no install step.\n• Ethical by design: OpenDrip only paces your own words. It never generates,\n  rewrites or \"humanizes\" text, and it has no detection-evasion features.",
    ],
    [
      bold('WHAT YOU NEED'),
      'Nothing, to start: local documents are built in and stored in a SQLite database\non your machine. Optional: a Google Cloud OAuth client (Docs API enabled) if you\nwant drips to create or continue Google Docs — setup steps are in Settings.\nNo Node.js is needed when you use the single executable; from source you need\nNode.js 22.13 or newer.',
    ],
    [
      bold('HOW TO USE IT'),
      `1. Run \`${cli()}\` (or \`${cli('demo')}\` to watch a sample drip right away).\n2. Your browser opens the dashboard. In Composer, paste or drag in a draft.\n3. Choose a duration (30m–7d presets or a custom 1 minute–30 days).\n4. Pick where it lands: a new/existing local document, or a Google Doc.\n5. Adjust rhythm if you like:\n   • Word-by-word typing — one word at a time, slower and more deliberate.\n   • Typos & fixes — occasional slips that get corrected a beat later.\n   • Revision sweep — re-reads and retypes a few words at the end.\n6. Optional: turn on a Work window (only write certain hours, in any timezone)\n   or Schedule for later (start automatically at a set date and time).\n7. Press Start (or Schedule). Close the tab whenever you want — it keeps going.\n8. On the drip page, watch the live paper preview and version history, scrub or\n   play the timelapse, pause/resume, Finish now, Stop, or Re-drip the draft.`,
    ],
    [
      bold('TIPS'),
      `• Not sure about pacing? The composer preview shows words, duration, pace\n  (words per minute) and the estimated finish time before you commit.\n• Started a drip and need it done now? Open it and press Finish now — the\n  final document is identical to letting it run.\n• Want to run the same draft again with different settings? Press Re-drip on\n  the drip page; it loads everything back into the composer.\n• Drafts are autosaved in your browser, and you can drop a .txt or .md file\n  onto the draft box to load it.\n• Press ? in the dashboard for keyboard shortcuts: g c / g d / g o / g s to\n  jump between sections, n for a new drip, / to search, Ctrl/Cmd+Enter to start.\n• The dashboard can send a browser notification when a drip finishes or errors.\n• Already have OpenDrip running? Running \`${cli()}\` again just opens it.`,
    ],
    [bold('COMMANDS'), commandLines],
    [
      bold('WHERE YOUR DATA LIVES'),
      `Everything is stored locally in \`opendrip.db\` inside the data folder printed at\nstartup (by default a per-user application data folder for the executable, or\n./data in a source checkout). Back it up by copying that folder. Google tokens,\nif you connect an account, live only in that database and can be removed from\nSettings at any time.`,
    ],
    [
      bold('USE IT HONESTLY'),
      "OpenDrip is a pacing tool, not a ghostwriter. Use it for your own writing and\nfollow the rules that apply to you (schools and employers may have policies\nabout how work is produced). Do not use it to misrepresent someone else's work\nas yours.",
    ],
    [
      bold('TROUBLESHOOTING'),
      `• Port already in use? \`${cli()}\` picks the next free port automatically, or\n  pass \`--port 9000\`.\n• Browser did not open? Copy the Dashboard URL printed in the terminal.\n• Google Docs greyed out? Connect it in Settings → Google Docs.\n• Anything else? Run \`${cli('doctor')}\` for a quick checkup.`,
    ],
  ];
  out('');
  for (const [title, body] of sections) {
    out(`  ${title}`);
    if (body) {
      for (const line of body.split('\n')) out(`  ${line}`);
    }
    out('');
  }
}

/* --------------------------------- start --------------------------------- */

function printStartBanner({ config, app, firstRun, fellBack, requestedPort, demoUrl, noOpen, quiet, demoFailed }) {
  if (quiet) return;
  const shown = appUrl(config, '');
  const home = homeUrl(config);
  const google = app.google.isConfigured()
    ? app.google.isConnected()
      ? `Connected (${app.google.status().email || 'Google account'})`
      : 'Configured — connect in Settings'
    : 'Not configured — local docs work out of the box';
  out('');
  out(`  ${blue('●')} ${bold('OpenDrip')} ${dim(`v${config.version}`)} — paced writing, at your own pace`);
  out('');
  out(`  ${green('✓')} OpenDrip is running`);
  out('');
  out(`  ${dim('Dashboard')}   ${cyan(shown)}`);
  out(`  ${dim('Homepage')}    ${home}`);
  out(`  ${dim('Data')}        ${config.dataDir}`);
  out(`  ${dim('Google')}      ${google}`);
  out(`  ${dim('Runtime')}     ${runtimeLabel()}`);
  if (fellBack) out(`  ${dim('Note')}        Port ${requestedPort} was busy, so OpenDrip is using ${config.port}.`);
  if (demoUrl) out(`  ${dim('Demo')}        ${cyan(demoUrl)}`);

  if (firstRun) {
    out('');
    out(`  ${bold('First time? Here’s the idea')}`);
    out(`  ${dim('What')}   OpenDrip types a draft you wrote into a document over time.`);
    out(`  ${dim('When')}   You have a finished draft and want it to land gradually`);
    out('         instead of all at once — over an hour, a day, or a week.');
    out(`  ${dim('Why')}    Turn a finished draft into a calm, gradual writing session:`);
    out('         publish pieces over time, keep a steady writing habit, or let a');
    out('         long draft land without doing it all in one sitting.');
    out(`  ${dim('How')}    1. Paste your draft in the composer`);
    out('         2. Pick a duration and where it lands (local doc or Google Doc)');
    out('         3. Press Start — close the tab if you like; it keeps writing');
  }

  out('');
  if (demoUrl) {
    out(`  ${green('✓')} Demo drip created — it’s writing into a local document now.`);
    if (!noOpen && !canOpenBrowser()) out(`  Open it here: ${cyan(demoUrl)}`);
  } else if (!noOpen) {
    out(canOpenBrowser() ? '  Opening the dashboard in your browser…' : `  Open the dashboard in your browser: ${cyan(shown)}`);
  }
  if (demoFailed) out(`  ${yellow('!')} ${demoFailed}`);
  out('');
  out(`  ${bold('What now?')}`);
  out('    • Paste a draft, pick a duration, and press “Start dripping”.');
  out('    • Close this window or press Ctrl+C to stop. Running drips pause safely');
  out('      and pick up right where they left off next time.');
  out('');
  const guideText = cli('guide');
  const demoText = cli('demo');
  out(`  ${dim('New here?')}  ${cyan(guideText)}  (what, when, why, how)`);
  out(`              ${cyan(demoText)}${' '.repeat(Math.max(1, guideText.length - demoText.length + 2))}(watch a sample drip)`);
  out('');
}

async function listen(server, port, host) {
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function startCommand(config, flags, { demo = false } = {}) {
  const quiet = Boolean(flags.quiet);
  const noOpen = Boolean(flags.noOpen);
  const explicitPort = flags.port != null || Boolean(process.env.PORT);
  const requestedPort = config.port;

  const existing = await probeOpenDrip(config.port, config.host);
  if (existing) {
    if (existing.dataDir != null && !sameDir(existing.dataDir, config.dataDir)) {
      throw new CliError(
        `OpenDrip is already running on port ${config.port} with a different data folder (${existing.dataDir}).`,
        `Use another port: ${cli(`--port ${Math.min(65535, config.port + 1)} --data-dir <folder>`)}`,
      );
    }
    const fetchBase = probeOriginFor(config);
    let target = appUrl(config, '#composer');
    if (demo) {
      try {
        const res = await fetch(`${fetchBase}/api/drips`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(demoPayload()),
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
        const data = await res.json();
        target = appUrl(config, `#drip/${encodeURIComponent(data.drip.id)}`);
      } catch (err) {
        throw new CliError(`OpenDrip is already running at ${originFor(config)}, but creating the demo drip failed: ${err.message}`);
      }
    }
    if (!quiet) {
      out('');
      out(`  ${blue('●')} ${bold('OpenDrip')} is already running.`);
      out(`  ${dim('Dashboard')}  ${cyan(target)}`);
      if (demo) out(`  ${green('✓')} Demo drip created on the running instance.`);
      out('');
    }
    if (!noOpen) openUrl(target);
    return 0;
  }

  let finalPort = config.port;
  let fellBack = false;
  if (!(await isPortFree(config.port, config.host))) {
    if (explicitPort) {
      throw new CliError(
        `Port ${config.port} is already in use by another app.`,
        `Try a different port: ${cli(`--port ${Math.min(65535, config.port + 1)}`)}`,
      );
    }
    let found = null;
    for (let p = config.port + 1; p <= Math.min(65535, config.port + 20); p++) {
      if (await isPortFree(p, config.host)) {
        found = p;
        break;
      }
    }
    if (!found) throw new CliError(`Could not find a free port near ${config.port}.`, `Choose one with ${cli('--port 9000')}.`);
    fellBack = true;
    finalPort = found;
    config = buildConfig(flags, process.env, finalPort);
  }

  const dbPath = path.join(config.dataDir, 'opendrip.db');
  const firstRun = !fs.existsSync(dbPath);
  let app;
  try {
    app = createApp({ config });
  } catch (err) {
    if (err.code === 'OPENDRIP_IN_USE') {
      const who = err.pid ? ` (pid ${err.pid})` : '';
      throw new CliError(
        `Another OpenDrip${who} is already using the data folder ${config.dataDir}.`,
        `Use that instance with ${cli('open --port <port>')}, stop it first, or choose another folder with ${cli('--data-dir ./my-data')}.`,
      );
    }
    throw err;
  }
  try {
    await listen(app.server, config.port, config.host);
  } catch (err) {
    app.store.close();
    if (err.code === 'EADDRINUSE') {
      throw new CliError(`Port ${config.port} is already in use.`, `Try a different port: ${cli(`--port ${Math.min(65535, config.port + 1)}`)}`);
    }
    if (err.code === 'EACCES') {
      throw new CliError(`Not allowed to listen on ${config.host}:${config.port}.`, 'Try a port above 1024, e.g. --port 8787.');
    }
    throw err;
  }

  app.engine.start();

  let demoUrl = null;
  let demoFailed = null;
  if (demo) {
    try {
      const drip = await app.engine.createDrip(demoPayload());
      demoUrl = appUrl(config, `#drip/${encodeURIComponent(drip.id)}`);
    } catch (err) {
      demoFailed = `Could not create the demo drip: ${err.message}`;
    }
  }

  printStartBanner({
    config,
    app,
    firstRun,
    fellBack,
    requestedPort: fellBack ? requestedPort : null,
    demoUrl,
    noOpen,
    quiet,
    demoFailed,
  });

  if (!noOpen) openUrl(demoUrl || appUrl(config, '#composer'));

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (!quiet) {
      out('');
      out(`  ${dim('Stopping OpenDrip')} (${signal}) — your data is saved in ${config.dataDir}`);
      out(`  ${dim('Start again any time with')} ${cyan(cli())}`);
      out('');
    }
    app.engine.stopTimer();
    const force = setTimeout(() => {
      try {
        app.store.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    }, 1200);
    force.unref?.();
    app.server.close(() => {
      clearTimeout(force);
      try {
        app.store.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // Keep the process alive while the server is listening.
  await new Promise(() => {});
  return 0;
}

/* --------------------------------- doctor -------------------------------- */

function readDbSummary(dataDir) {
  const dbPath = path.join(dataDir, 'opendrip.db');
  if (!fs.existsSync(dbPath)) return { exists: false };
  try {
    return { exists: true, dbPath, size: fs.statSync(dbPath).size };
  } catch (err) {
    return { exists: true, dbPath, error: err.message };
  }
}

async function doctorCommand(config, flags) {
  const results = [];
  let failures = 0;
  const add = (status, title, detail = '') => {
    results.push({ status, title, detail });
    if (status === 'fail') failures++;
  };

  // Runtime
  if (isSeaMode()) {
    add('ok', 'Runtime', `OpenDrip ${readVersion()} — single executable (${platformLabel()}, bundled Node.js ${process.version})`);
  } else {
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major > 22 || (major === 22 && minor >= 13)) {
      add('ok', 'Runtime', `Node.js ${process.version} (source checkout)`);
    } else {
      add('fail', 'Runtime', `Node.js ${process.version} is too old — OpenDrip needs 22.13 or newer (or use the single executable).`);
    }
  }

  // Data folder
  try {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    const probe = path.join(config.dataDir, `.opendrip-doctor-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    add('ok', 'Data folder', `${config.dataDir} (writable)`);
  } catch (err) {
    add('fail', 'Data folder', `${config.dataDir} is not writable: ${err.message}`);
  }

  // Database
  const dbInfo = readDbSummary(config.dataDir);
  if (!dbInfo.exists) {
    add('ok', 'Database', 'No database yet — it will be created on first start.');
  } else if (dbInfo.error) {
    add('warn', 'Database', `Found ${dbInfo.dbPath}, but could not inspect it: ${dbInfo.error}`);
  } else {
    let summary = `${(dbInfo.size / 1024).toFixed(1)} KB at ${dbInfo.dbPath}`;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(dbInfo.dbPath, { readOnly: true });
      try {
        const count = (sql) => Number(Object.values(db.prepare(sql).get() ?? {})[0] ?? 0);
        const drips = count('SELECT COUNT(*) FROM drips');
        const docs = count('SELECT COUNT(*) FROM documents');
        const active = count("SELECT COUNT(*) FROM drips WHERE status IN ('running', 'paused', 'scheduled')");
        summary += ` · ${drips} drips (${active} active), ${docs} local docs`;
      } finally {
        db.close();
      }
      add('ok', 'Database', summary);
    } catch (err) {
      add('warn', 'Database', `${summary} (could not read tables: ${err.message})`);
    }
  }

  // Port
  const existing = await probeOpenDrip(config.port, config.host);
  if (existing) {
    add('ok', 'Port', `OpenDrip is already running on port ${config.port} — \`${cli('open')}\` opens it.`);
  } else if (await isPortFree(config.port, config.host)) {
    add('ok', 'Port', `${config.port} is free on ${config.host}.`);
  } else if (flags.port != null || process.env.PORT) {
    add('fail', 'Port', `Port ${config.port} is in use by another app. Choose another with ${cli('--port 9000')}.`);
  } else {
    add('warn', 'Port', `Port ${config.port} is in use by another app; OpenDrip will pick the next free port automatically.`);
  }

  // Google
  if (!config.google.clientId || !config.google.clientSecret) {
    add('ok', 'Google Docs', 'Not configured (optional) — local documents work out of the box. Add credentials in Settings to enable it.');
  } else {
    let account = null;
    if (dbInfo.exists) {
      try {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(dbInfo.dbPath, { readOnly: true });
        try {
          account = db.prepare('SELECT email, refresh_token, connected_at FROM google_account WHERE id = 1').get() ?? null;
        } finally {
          db.close();
        }
      } catch {
        /* ignore */
      }
    }
    if (account?.refresh_token) {
      add('ok', 'Google Docs', `Configured and connected${account.email ? ` as ${account.email}` : ''}.`);
    } else {
      add('ok', 'Google Docs', 'Configured — not connected yet. Open Settings → Google Docs to connect.');
    }
  }

  // Browser
  if (canOpenBrowser()) add('ok', 'Browser', 'A browser launcher is available (dashboard opens automatically).');
  else add('warn', 'Browser', 'No graphical browser detected — open the Dashboard URL printed at startup manually (or use --no-open).');

  // Assets
  if (hasEmbeddedAssets()) add('ok', 'Web assets', 'Embedded in the executable.');
  else if (fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) add('ok', 'Web assets', `Found in ${PUBLIC_DIR}`);
  else add('fail', 'Web assets', `public/index.html not found (looked in ${PUBLIC_DIR}).`);

  // Timezone
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    add('ok', 'Timezone', `${tz} — ${new Date().toLocaleString()}`);
  } catch {
    add('warn', 'Timezone', 'Could not detect the system timezone; work windows fall back to UTC.');
  }

  const mark = { ok: green('✓'), warn: yellow('!'), fail: red('✗') };
  out('');
  out(`  ${blue('●')} ${bold('OpenDrip doctor')} ${dim(`v${readVersion()}`)}`);
  out('');
  for (const r of results) {
    out(`  ${mark[r.status]} ${bold(r.title)}`);
    if (r.detail) out(`      ${dim(r.detail)}`);
  }
  out('');
  if (failures) {
    out(`  ${red(`${failures} problem${failures === 1 ? '' : 's'} found.`)} Fix the items marked ✗ and run \`${cli('doctor')}\` again.`);
  } else {
    out(`  ${green('All good.')} Run ${cyan(cli())} to start writing, or ${cyan(cli('demo'))} to see it in action.`);
  }
  out('');
  return failures ? 1 : 0;
}

/* ---------------------------------- open --------------------------------- */

async function openCommand(config, flags) {
  const existing = await probeOpenDrip(config.port, config.host);
  if (!existing) {
    throw new CliError(
      `OpenDrip is not running at ${originFor(config)}.`,
      `Start it first with \`${cli()}\`, or pass --port <port> for another port.`,
    );
  }
  const target = appUrl(config, '#composer');
  if (!flags.quiet) out(`  Opening ${cyan(target)}`);
  if (!flags.noOpen && !openUrl(target)) {
    out(`  Could not open a browser automatically — visit ${cyan(target)}`);
  }
  return 0;
}

/* ---------------------------------- main --------------------------------- */

export async function main(argv = process.argv.slice(2)) {
  const { flags, positionals } = parseArgs(argv);

  if (flags.version) {
    printVersion();
    return 0;
  }
  const command = positionals[0] || 'start';
  if (!COMMANDS.includes(command)) {
    throw new CliError(`Unknown command: ${command}`, `Run \`${cli('--help')}\` to see the available commands.`);
  }
  if (flags.help || command === 'help') {
    const topic = positionals[1];
    if (topic && positionals[0] === 'help') printCommandHelp(topic);
    else if (positionals[0] && positionals[0] !== 'help') printCommandHelp(positionals[0]);
    else printHelp();
    return 0;
  }
  if (command === 'version') {
    printVersion();
    return 0;
  }
  if (command === 'guide') {
    printGuide();
    return 0;
  }

  let config;
  try {
    config = loadEnvFiles(flags);
  } catch (err) {
    throw new CliError(err.message || 'Could not read configuration.', 'Set PORT to a whole number between 1 and 65535, or remove PORT from your environment or .env file.');
  }
  if (command === 'doctor') {
    return doctorCommand(config, flags);
  }
  if (command === 'open') {
    return openCommand(config, flags);
  }
  if (command === 'demo') {
    return startCommand(config, flags, { demo: true });
  }
  return startCommand(config, flags, { demo: false });
}

export function runCli(argv = process.argv.slice(2)) {
  main(argv).then(
    (code) => {
      if (typeof code === 'number' && code !== 0) process.exit(code);
    },
    (err) => {
      if (err instanceof CliError) {
        errOut('');
        errOut(`  ${red('✗')} ${err.message}`);
        if (err.hint) errOut(`    ${dim(err.hint)}`);
        errOut('');
        process.exit(1);
      }
      errOut('');
      errOut(`  ${red('✗')} OpenDrip failed to start: ${err?.message || err}`);
      if (process.env.OPENDRIP_DEBUG) errOut(String(err?.stack || ''));
      errOut(`    ${dim(`Run \`${cli('doctor')}\` to check your setup.`)}`);
      errOut('');
      process.exit(1);
    },
  );
}
