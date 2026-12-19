# 0043: One browser zoom per machine

- Status: Proposed
- Date: 2026-12-20

## Context

Browser pages could not be zoomed apart from Holi. ⌘+ in a page was replayed to Holi's window as
a synthetic key, which neither the View menu nor the page acts on. People want one zoom for web
content, remembered for later tabs, without scaling Holi itself.

Chromium remembers a page's zoom per host in its session's zoom map, which is what Electron's
`setZoomFactor` writes, and Electron persists that map with a `persist:` partition. Electron exposes
no session-wide default zoom and no per-tab zoom mode. Browser pages use their own
`persist:holi-browser` session, so its zoom map is separate from Holi's window and from every frame
inside it.

## Options considered

- Per host, as Chromium does by default: each site keeps its own level, which is not the one
  level the person asked for.
- `webPreferences.zoomFactor` at creation: only a starting value, and a host with a level of its
  own overrides it.
- A vault setting in `.holi/settings`: a personal display preference would sync to everyone
  who clones the vault; the `.local` twin would make it per vault, while the browser session it
  applies to is shared by every vault on the machine.
- Renderer `localStorage`, as Vim mode: main creates the pages, including the agent's, and would
  have to wait for the renderer to say the level.
- One level kept by main in the app data folder, set on every page as it navigates.

## Decision

Keep one level for the machine in `browser-zoom.json` in the app data folder, read by the browser
plugin's main side and shared by every vault open in the process. Step it through Chromium's
standard zoom levels, 25% to 500%, from ⌘+, ⌘- and ⌘0 in a page (matched by physical key, as
Chromium does, and by the `+` and `-` characters) and from the tab's Zoom menu. A change sets every
open page; each page sets it again on every navigation, so a new tab and a navigation to another
host start at the level.

The application menu's View ▸ Zoom In, Zoom Out and Actual Size are Electron's zoom roles and are
left as they are. Clicked while a browser page has the focus, they zoom that page by Electron's own
half-level step: a level off the browser's steps, for that host only, not saved, not shown by the
Zoom menu, and replaced by the browser level at the page's next navigation. Plugins have no seam
into the application menu, so the browser cannot take those items over; that needs a core menu
seam first.

## Consequences

Every site shows at one level and the level survives restarts. Setting a page's zoom writes the
level into the session's persisted zoom map for its host. A host last seen at an earlier level
keeps that entry across restarts, so it commits at the old level and is corrected a moment later
by the navigation handler, every time, until it is visited at the current level. A site cannot
keep a zoom of its own. Pinch and ⌘-scroll do not zoom pages.

Open point for the owner: the level, and the per-host map behind it, are shared by every vault on
this machine because the browser partition is. Keying the zoom by vault would need both a level
per vault and a browser partition per vault, since `setZoomFactor` writes the shared per-host
entry; a partition per vault also splits sign-ins, which the browser page rejects today.
