/**
 * An `.html` file, rendered: the page in a frame, its scripts running.
 *
 * The frame is `sandbox="allow-scripts allow-popups"` and deliberately not
 * `allow-same-origin`, as a vault app's is: the page's origin is opaque, so it
 * cannot reach this document, `window.holi` or Node, and cannot read what
 * `holi-page://` serves, only embed it (main/vault/page-protocol.ts). Its
 * relative css, scripts and images load from beside it in the vault. A link
 * to another page stays in the frame; a link out of the vault, or a
 * `target=_blank` one (`allow-popups`), opens in the browser (`window-guard.ts`).
 *
 * `version` is the file's time on disk: a new one is a fresh frame, so a
 * save in Source or a pull shows at once.
 */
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
