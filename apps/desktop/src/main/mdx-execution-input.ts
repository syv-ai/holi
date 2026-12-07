export const mdxExecutionInputWorld = 'holi-mdx-file-transfer-guard'
export const mdxExecutionInputBinding = '__holiMdxActivate'

export const denyFileTransfer = `(() => {
  const block = event => {
    if (!event.isTrusted) return;
    if (event.type === 'paste' && !Array.from(event.clipboardData?.items ?? []).some(item => item.kind === 'file')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['dragenter', 'dragover', 'dragleave', 'dragexit', 'drop', 'paste']) window.addEventListener(type, block, { capture: true });
  window.addEventListener('click', event => {
    const anchor = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (!anchor) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || anchor.hasAttribute('download')) return;
    const target = anchor.getAttribute('target');
    if (target && target !== '_self') return;
    const href = anchor.getAttribute('href');
    if (!href || !anchor.href) return;
    try { globalThis.__holiMdxActivate(JSON.stringify({ href: anchor.href })); } catch {}
  }, { capture: true });
  window.addEventListener('auxclick', event => { if (event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); } }, { capture: true });
})();`

export function createMdxExecutionInput(onActivate: (href: string) => void) {
  return {
    source: denyFileTransfer,
    worldName: mdxExecutionInputWorld,
    binding: mdxExecutionInputBinding,
    activate(href: unknown) {
      if (typeof href !== 'string' || href.length > 8_192) return
      let parsed: unknown
      try {
        parsed = JSON.parse(href)
      } catch {
        return
      }
      if (!parsed || typeof parsed !== 'object' || !('href' in parsed)) return
      const destination = (parsed as { href?: unknown }).href
      if (typeof destination !== 'string' || destination.length > 8_192) return
      onActivate(destination)
    },
  }
}
