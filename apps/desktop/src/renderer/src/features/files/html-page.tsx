import { vaultPageUrl } from '@/lib/vault-asset'
import { basename } from '@/lib/tree-paths'

export function HtmlPage({ path, version }: { path: string; version: string | undefined }) {
  return (
    <iframe
      key={version}
      src={vaultPageUrl(path)}
      sandbox="allow-scripts allow-popups"
      aria-label={basename(path)}
      className="block min-h-0 w-full flex-1 border-0"
    />
  )
}
