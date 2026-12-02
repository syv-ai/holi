/** Each segment percent-encoded (spaces, `#`, …), the `/` separators kept. */
const encodePath = (vaultRelPath: string): string =>
  vaultRelPath.split('/').map(encodeURIComponent).join('/')

/**
 * A vault-relative path → a `holi-vault://` URL for `<img src>`. The host is a
 * fixed `vault`; the main-process handler resolves it against the active vault
 * (see main/vault/asset-protocol.ts).
 */
export function vaultAssetUrl(vaultRelPath: string): string {
  return `holi-vault://vault/${encodePath(vaultRelPath)}`
}

/**
 * A vault-relative `.html` path → its `holi-page://` URL, for the sandboxed
 * frame that renders it (`features/files/html-page.tsx`). The page's relative
 * links resolve against it, so the files beside it load through the same
 * scheme (main/vault/page-protocol.ts).
 */
export function vaultPageUrl(vaultRelPath: string): string {
  return `holi-page://vault/${encodePath(vaultRelPath)}`
}
