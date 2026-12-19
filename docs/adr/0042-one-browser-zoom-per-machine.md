# 0042: One browser zoom per machine

- Status: Accepted
- Date: 2026-12-20

## Context

Browser pages could not be zoomed apart from Holi. ⌘+ in a page was replayed to Holi's window as
a synthetic key, which neither the View menu nor the page acts on. People want one zoom for web
content, remembered for later tabs, without scaling Holi itself.

Chromium remembers a page's zoom per host in its session's zoom map, which is what Electron's
`setZoomFactor` writes. Electron exposes no session-wide default zoom and no per-tab zoom mode.
Browser pages use their own `persist:holi-browser` session, so its zoom map is separate from Holi's
window and from every frame inside it.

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
standard zoom levels, 25% to 500%. A change sets every open page; each page sets it again on
every navigation, so a new tab and a navigation to another host start at the level. Holi's View
menu zoom is left as it is.

## Consequences

Every site shows at one level, as asked, and the level survives restarts and vault switches.
Setting a page's zoom writes the level into the session's zoom map for its host, so entries for
sites not open at a change keep the old level until they are next visited, when the page sets the
current one. A site cannot keep a zoom of its own. Pinch and ⌘-scroll do not zoom pages.
