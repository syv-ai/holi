import type { ReactNode } from 'react'

import './edge-bulge.css'

/**
 * A body that bulges out of the window's left edge (docs/features/sidebar.md):
 * a card with rounded outer corners, joined to the edge by two concave
 * corners, one rim around the shape. It fills its box, whose left edge is
 * the window's.
 *
 * `ground` paints the page's ground around the card too, for a bulge that
 * stands where nothing else does (the sidebar's panel); one that lies over
 * the page (the folded sidebar's tab) leaves it out.
 */
export function EdgeBulge({
  ground = false,
  children,
}: {
  ground?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div data-edge="bulge" data-ground={ground || undefined}>
      {ground ? (
        <>
          <span aria-hidden="true" data-edge-part="ground-top" />
          <span aria-hidden="true" data-edge-part="ground-bottom" />
        </>
      ) : null}
      <span aria-hidden="true" data-edge-part="joint-top" />
      <span aria-hidden="true" data-edge-part="joint-bottom" />
      <span aria-hidden="true" data-edge-part="root" />
      <div data-edge-part="card">{children}</div>
    </div>
  )
}
