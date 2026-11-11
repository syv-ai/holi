/**
 * The window's top band on macOS: room for the traffic lights, and the
 * handle that drags the window. Everything else is in the dock
 * (docs/features/dock.md). Not drawn where there are no lights to hold: in
 * fullscreen, and on a platform that frames the window itself (index.css,
 * Window).
 */
export function TitleBar() {
  return (
    <header
      data-slot="app-chrome"
      data-window-band="lights"
      className="app-drag h-9 shrink-0 border-b"
    />
  )
}
