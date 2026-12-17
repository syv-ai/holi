# 0034: Render static HTML blocks in Markdown notes

- Status: Accepted
- Date: 2026-12-16

## Context

Markdown notes preserve raw HTML blocks for editing. Rendering them in the host document
would expose Holi's origin and styles to untrusted markup; treating all HTML as inert
source prevents static layouts and SVG from appearing.

## Options considered

- Render in the host document, which shares its DOM and styling context.
- Reuse the executable HTML or MDX preview, which grants behavior and resource
  capabilities that a static note block does not need.
- Render a sanitized static copy in a sandboxed frame while retaining exact source in the
  document model.

## Decision

Treat eligible standalone HTML blocks as rendered static islands within the existing
`htmlBlock` node. Keep source in its Markdown attribute and expose an explicit source
editor. Render only a sanitized copy in a frame with `allow-same-origin` and no scripts,
under a restrictive CSP; deny resource loads, navigation and active content. Existing
opaque HTML uses remain source-only.

## Consequences

Static CSS and SVG can be viewed without participating in the host DOM. The frame must
remain script-free and network-inert; sanitizer and CSP policy are both required. Source
round-tripping and concurrent-note behavior remain governed by the existing editor and
merge contracts. Electron acceptance is still required because a DOM test cannot prove
Chromium sandbox or CSP behavior.
