import { randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export function nowMs() {
  return Date.now();
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

export function safeJsonParse(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function countWords(text) {
  const m = String(text ?? '').match(/\S+/g);
  return m ? m.length : 0;
}

export function slugifyFilename(name) {
  return (
    String(name || 'document')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'document'
  );
}

export function normalizeNewlines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

/** URL-safe random identifier (base64url, ~12 chars for 9 bytes). */
export function randomId(bytes = 9) {
  return randomBytes(bytes).toString('base64url');
}

/** Cryptographically strong 32-bit seed for the planner PRNG. */
export function randomSeed() {
  return randomBytes(4).readUInt32BE(0);
}
