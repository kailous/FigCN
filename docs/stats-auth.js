// Shared by the routing middleware and the API. Never embed a secret in HTML.
export function isStatsAdmin(header, token) {
  if (!token || !header?.startsWith("Basic ")) return false;
  try {
    const bytes = Uint8Array.from(atob(header.slice(6)), c => c.charCodeAt(0));
    const expected = new TextEncoder().encode("admin:" + token);
    if (bytes.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < bytes.length; i++) diff |= bytes[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}
