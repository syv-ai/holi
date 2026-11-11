import type { ReactNode } from 'react'

import './spine-bulge.css'

/**
 * A body that bulges out of the spine at its left (docs/features/sidebar.md):
 * a card with rounded outer corners, joined to the spine by two concave
 * corners, one rim around the shape. It fills its box; the spine is whatever
 * sits flush against that box's left edge.
 *
 * `ground` paints the page's ground around the card too, for a bulge that
 * stands where nothing else does (the sidebar's panel); one that lies over
 * the page (the folded sidebar's tab) leaves it out.
 */
export function SpineBulge({
  ground = false,
  children,
}: {
  ground?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div data-spine="bulge" data-ground={ground || undefined}>
      {ground ? (
        <>
          <span aria-hidden="true" data-spine-part="ground-top" />
          <span aria-hidden="true" data-spine-part="ground-bottom" />
        </>
      ) : null}
      <span aria-hidden="true" data-spine-part="joint-top" />
      <span aria-hidden="true" data-spine-part="joint-bottom" />
      <span aria-hidden="true" data-spine-part="root" />
      <div data-spine-part="card">{children}</div>
    </div>
  )
}
