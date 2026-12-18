import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function moduleDir() {
  try {
    if (import.meta?.url) return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    /* bundled single executable: no module URL */
  }
  return process.cwd();
}

const HERE = moduleDir();
export const ROOT_DIR = path.resolve(HERE, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

/** True when running as a bundled single executable (see server/sea-entry.js). */
export function isSeaMode() {
  return globalThis.__OPENDRIP_SEA__ === true;
}

export function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
    if (pkg?.version) return pkg.version;
  } catch {
    /* not a source checkout (single executable) */
  }
  try {
    if (typeof __OPENDRIP_VERSION__ === 'string') return __OPENDRIP_VERSION__;
  } catch {
    /* define not present in source mode */
  }
  return '0.0.0';
}

/** Platform-appropriate per-user data directory for the standalone binary. */
export function defaultDataDir(env = process.env, platform = process.platform) {
  const home = String(env.HOME || env.USERPROFILE || '').trim() || os.homedir();
  if (platform === 'win32') {
    return path.join(String(env.APPDATA || '').trim() || path.join(home, 'AppData', 'Roaming'), 'OpenDrip');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'OpenDrip');
  }
  return path.join(String(env.XDG_DATA_HOME || '').trim() || path.join(home, '.local', 'share'), 'opendrip');
}

function parsePort(raw) {
  const text = raw == null ? '' : String(raw).trim();
  if (!text) return 8787;
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number between 1 and 65535 (got "${text}").`);
  }
  return port;
}

export function loadConfig(env = process.env) {
  const port = parsePort(env.PORT);
  let host = String(env.HOST ?? '').trim() || '127.0.0.1';
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const baseUrl = (String(env.BASE_URL ?? '').trim() || `http://localhost:${port}`).replace(/\/+$/, '') || `http://localhost:${port}`;
  const sea = isSeaMode();
  const rawDataDir = String(env.OPENDRIP_DATA_DIR ?? '').trim() || (sea ? defaultDataDir(env) : path.join(ROOT_DIR, 'data'));
  const dataDir = path.resolve(rawDataDir);
  const redirectUri = String(env.GOOGLE_REDIRECT_URI ?? '').trim() || `${baseUrl}/api/auth/google/callback`;
  return {
    version: readVersion(),
    port,
    host,
    baseUrl,
    dataDir,
    mode: sea ? 'binary' : 'node',
    google: {
      clientId: (env.GOOGLE_CLIENT_ID || '').trim(),
      clientSecret: (env.GOOGLE_CLIENT_SECRET || '').trim(),
      redirectUri,
    },
  };
}
