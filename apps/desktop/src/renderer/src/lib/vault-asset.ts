const encodePath = (vaultRelPath: string): string =>
  vaultRelPath.split('/').map(encodeURIComponent).join('/')

export function vaultAssetUrl(vaultRelPath: string): string {
  return `holi-vault://vault/${encodePath(vaultRelPath)}`
}
