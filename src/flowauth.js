/**
 * FlowAuth adapter (v2.26-era container-upgrade family).
 *
 * FlowAuth serves a two-phase payload: an HTML/JS shell embeds an encrypted
 * blob that decrypts into the real loader. Detection is URL-shape based;
 * recovery runs the fetch + decrypt chain. The vendored decryptor re-engages
 * when vendor/flowauth returns — until then the URL detector stays honest
 * (hasFlowAuth false ⇒ the pipeline notes the two-phase shape and proceeds).
 */

export function isFlowAuthUrl(url) {
  const u = String(url || '');
  return /flowauth|flow-?auth|\/fa\//i.test(u);
}

export function hasFlowAuth() {
  return false; // vendored decryptor absent — honest, pipeline notes the shape
}

/**
 * @returns {Promise<{ok:boolean, code?:string, how?:string}|null>}
 */
export async function fetchAndRecoverFlowAuth(url, { filename = 'flowauth.lua', timeoutMs = 150_000 } = {}) {
  if (!hasFlowAuth()) return { ok: false, error: 'FlowAuth vendored decryptor absent — two-phase shape detected but not decrypted' };
  return { ok: false, error: 'unreachable' };
}
