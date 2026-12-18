/**
 * Web assets served by the HTTP server. In a source checkout they are read
 * from `public/` on disk; in a single executable they are embedded at build
 * time and registered here by `server/sea-entry.js`.
 */

let embedded = null;

/** @param {Record<string, {b64: string}>} assets */
export function setEmbeddedAssets(assets) {
  embedded = new Map(
    Object.entries(assets || {}).map(([rel, asset]) => [rel, Buffer.from(asset.b64, 'base64')]),
  );
}

export function hasEmbeddedAssets() {
  return embedded != null && embedded.size > 0;
}

/** @returns {Buffer | null} */
export function getEmbeddedAsset(rel) {
  if (!embedded) return null;
  return embedded.get(rel) || null;
}
