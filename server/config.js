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
  const home = env.HOME || env.USERPROFILE || os.homedir();
  if (platform === 'win32') {
    return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'OpenDrip');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'OpenDrip');
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opendrip');
}

export function loadConfig(env = process.env) {
  const portNum = Number(env.PORT || 8787);
  const port = Number.isFinite(portNum) && portNum > 0 ? portNum : 8787;
  const host = env.HOST || '127.0.0.1';
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  const sea = isSeaMode();
  const rawDataDir = env.OPENDRIP_DATA_DIR || (sea ? defaultDataDir(env) : path.join(ROOT_DIR, 'data'));
  const dataDir = path.resolve(rawDataDir);
  const redirectUri = (env.GOOGLE_REDIRECT_URI || `${baseUrl}/api/auth/google/callback`).trim();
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
