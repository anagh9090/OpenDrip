import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(HERE, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function loadConfig(env = process.env) {
  const portNum = Number(env.PORT || 8787);
  const port = Number.isFinite(portNum) && portNum > 0 ? portNum : 8787;
  const host = env.HOST || '127.0.0.1';
  const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
  const dataDir = path.resolve(env.OPENDRIP_DATA_DIR || path.join(ROOT_DIR, 'data'));
  const redirectUri = (env.GOOGLE_REDIRECT_URI || `${baseUrl}/api/auth/google/callback`).trim();
  return {
    version: readVersion(),
    port,
    host,
    baseUrl,
    dataDir,
    google: {
      clientId: (env.GOOGLE_CLIENT_ID || '').trim(),
      clientSecret: (env.GOOGLE_CLIENT_SECRET || '').trim(),
      redirectUri,
    },
  };
}
