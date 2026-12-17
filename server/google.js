/**
 * Google Docs integration: OAuth 2.0 (Authorization Code + offline refresh)
 * and the Google Docs API v1.
 *
 * Scopes requested: `documents` (read/write docs created or opened by OpenDrip)
 * and `userinfo.email` (only to show which account is connected).
 */

export class GoogleError extends Error {
  constructor(message, { status = 0, code = 'google' } = {}) {
    super(message);
    this.name = 'GoogleError';
    this.status = status;
    this.code = code;
  }
}

const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const DOCS_API = 'https://docs.googleapis.com/v1/documents';
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/userinfo.email',
];

export function parseGoogleDocId(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const urlMatch = /\/document\/d\/([A-Za-z0-9_-]{20,})/.exec(raw);
  if (urlMatch) return urlMatch[1];
  const idMatch = /^([A-Za-z0-9_-]{20,})(?:[/?#].*)?$/.exec(raw);
  if (idMatch) return idMatch[1];
  return null;
}

export function googleDocUrl(docId) {
  return `https://docs.google.com/document/d/${docId}/edit`;
}

/** Concatenate the visible text of a Google Doc body (paragraphs, tables, TOCs). */
export function extractBodyText(doc) {
  let text = '';
  const walk = (content) => {
    for (const el of content ?? []) {
      if (el.paragraph) {
        for (const pe of el.paragraph.elements ?? []) {
          if (pe.textRun?.content) text += pe.textRun.content;
        }
      } else if (el.table) {
        for (const row of el.table.tableRows ?? []) {
          for (const cell of row.tableCells ?? []) walk(cell.content);
        }
      } else if (el.tableOfContents) {
        walk(el.tableOfContents.content);
      }
    }
  };
  walk(doc?.body?.content);
  return text;
}

/**
 * Where OpenDrip appends: the index of the document's final newline. The
 * Google Docs body always ends with a paragraph containing that newline, so
 * inserting at `endIndex - 1` places text at the very end of the document.
 */
export function extractDocState(doc) {
  const content = doc?.body?.content ?? [];
  const last = content[content.length - 1];
  const appendIndex = Math.max(1, (last?.endIndex ?? 2) - 1);
  const raw = extractBodyText(doc);
  const baseContent = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return {
    documentId: doc?.documentId ?? null,
    title: doc?.title ?? '',
    baseContent,
    appendIndex,
  };
}

function apiErrorMessage(status, data) {
  const msg = data?.error?.message || data?.error_description || data?.error || '';
  if (status === 404) return 'Google Doc not found, or this account does not have access to it.';
  if (status === 403) return `Google denied access${msg ? `: ${msg}` : '.'}`;
  if (status === 429) return 'Google Docs rate limit reached. It will be retried automatically.';
  return `Google Docs API error${status ? ` (${status})` : ''}${msg ? `: ${msg}` : ''}`;
}

export function createGoogleClient({ store, config, fetchImpl = fetch, now = () => Date.now() }) {
  const clientId = config?.clientId || '';
  const clientSecret = config?.clientSecret || '';
  const redirectUri = config?.redirectUri || '';

  function isConfigured() {
    return Boolean(clientId && clientSecret && redirectUri);
  }

  function getAccount() {
    return store.getGoogleAccount();
  }

  function isConnected() {
    const acc = getAccount();
    return Boolean(acc && (acc.refresh_token || (acc.access_token && acc.access_expires_at > now())));
  }

  function authUrl(state) {
    if (!isConfigured()) throw new GoogleError('Google OAuth is not configured on this server.', { code: 'not_configured' });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_SCOPES.join(' '),
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent',
      state,
    });
    return `${OAUTH_AUTH_URL}?${params.toString()}`;
  }

  async function tokenRequest(params) {
    const res = await fetchImpl(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function exchangeCode(code) {
    if (!isConfigured()) throw new GoogleError('Google OAuth is not configured on this server.', { code: 'not_configured' });
    const { res, data } = await tokenRequest({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    if (!res.ok) {
      throw new GoogleError(data.error_description || data.error || 'Google token exchange failed.', { status: res.status, code: 'oauth' });
    }
    let email = null;
    try {
      const ui = await fetchImpl(USERINFO_URL, { headers: { Authorization: `Bearer ${data.access_token}` } });
      if (ui.ok) {
        const info = await ui.json();
        email = info.email ?? null;
      }
    } catch {
      /* email is cosmetic */
    }
    store.setGoogleAccount({
      email,
      refresh_token: data.refresh_token ?? null,
      access_token: data.access_token ?? null,
      access_expires_at: now() + (Number(data.expires_in) || 3600) * 1000,
      scope: data.scope ?? GOOGLE_SCOPES.join(' '),
      connected_at: now(),
    });
    return { email };
  }

  async function refreshAccessToken() {
    const acc = getAccount();
    if (!acc) throw new GoogleError('Google account is not connected.', { code: 'not_connected' });
    if (!acc.refresh_token) {
      throw new GoogleError('Google authorization has expired. Reconnect Google in Settings.', { code: 'reauth' });
    }
    const { res, data } = await tokenRequest({
      refresh_token: acc.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
    });
    if (!res.ok) {
      if (data.error === 'invalid_grant') {
        throw new GoogleError('Google authorization was revoked or expired. Reconnect Google in Settings.', { code: 'reauth', status: 401 });
      }
      throw new GoogleError(`Could not refresh Google access${data.error ? `: ${data.error}` : '.'}`, { status: res.status, code: 'oauth' });
    }
    store.updateGoogleTokens({
      access_token: data.access_token,
      access_expires_at: now() + (Number(data.expires_in) || 3600) * 1000,
      refresh_token: data.refresh_token ?? null,
    });
    return data.access_token;
  }

  async function getAccessToken(force = false) {
    const acc = getAccount();
    if (!acc) throw new GoogleError('Google account is not connected.', { code: 'not_connected' });
    if (!force && acc.access_token && acc.access_expires_at && acc.access_expires_at > now() + 60_000) {
      return acc.access_token;
    }
    return refreshAccessToken();
  }

  async function api(url, { method = 'GET', body } = {}, retry = true) {
    const token = await getAccessToken(false);
    const doFetch = (tok) =>
      fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${tok}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    let res = await doFetch(token);
    if (res.status === 401 && retry) {
      const fresh = await getAccessToken(true);
      res = await doFetch(fresh);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = res.status === 401 ? 'reauth' : 'api';
      throw new GoogleError(apiErrorMessage(res.status, data), { status: res.status, code });
    }
    return data;
  }

  async function createDocument(title) {
    const doc = await api(DOCS_API, { method: 'POST', body: { title } });
    return { documentId: doc.documentId, title: doc.title ?? title };
  }

  async function getDocument(docId) {
    return api(`${DOCS_API}/${encodeURIComponent(docId)}`);
  }

  async function getDocumentMeta(docId) {
    const q = new URLSearchParams({ fields: 'documentId,title' });
    const doc = await api(`${DOCS_API}/${encodeURIComponent(docId)}?${q.toString()}`);
    return { documentId: doc.documentId ?? docId, title: doc.title ?? 'Untitled Google Doc' };
  }

  async function batchUpdate(docId, requests) {
    return api(`${DOCS_API}/${encodeURIComponent(docId)}:batchUpdate`, { method: 'POST', body: { requests } });
  }

  async function insertText(docId, index, text) {
    return batchUpdate(docId, [{ insertText: { location: { index }, text } }]);
  }

  async function deleteRange(docId, startIndex, endIndex) {
    return batchUpdate(docId, [{ deleteContentRange: { range: { startIndex, endIndex } } }]);
  }

  async function disconnect() {
    store.clearGoogleAccount();
  }

  function status() {
    const acc = getAccount();
    return {
      configured: isConfigured(),
      connected: Boolean(acc && isConnected()),
      email: acc?.email ?? null,
      connectedAt: acc?.connected_at ?? null,
      needsReconnect: Boolean(acc && !isConnected()),
      redirectUri,
      scopes: GOOGLE_SCOPES,
    };
  }

  return {
    isConfigured,
    isConnected,
    status,
    authUrl,
    exchangeCode,
    getAccessToken,
    createDocument,
    getDocument,
    getDocumentMeta,
    insertText,
    deleteRange,
    disconnect,
    parseDocId: parseGoogleDocId,
    extractDocState,
    getRedirectUri: () => redirectUri,
  };
}
