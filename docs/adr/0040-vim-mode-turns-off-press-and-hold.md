# 0040: Vim mode turns off press and hold

- Status: Proposed
- Date: 2026-12-19

## Context

On macOS, holding a letter key opens the system's accent popup instead of repeating the
key. In Vim mode that breaks held navigation keys such as `k`. The popup belongs to the
macOS text input context, which Chromium hands each keystroke before the page sees it, so
`preventDefault` on keydown cannot stop it. Vim mode is a machine preference kept in the
renderer's local storage, the same on every vault.

## Options considered

- Take the note editor out of `contenteditable` in Vim normal mode, so the focused element
  has no text input context: ProseMirror then skips the key handlers Holi's rich-text Vim
  layer is built on, the editor loses focus, and `editable` already carries the agent-run
  lock. It fights the editor library.
- Ask people to run `defaults write` themselves, as VS Code documents for its Vim users:
  correct, but easy to miss and left behind when Vim mode is turned off.
- Set Holi's own `ApplePressAndHoldEnabled` user default from Vim mode: the platform's
  supported switch, scoped to Holi, but it covers every text field in Holi, insert mode
  included.

## Decision

While Vim mode is on, Holi sets `ApplePressAndHoldEnabled` to false in its own defaults
domain; when it is off, Holi removes that key so the system-wide choice applies again,
rather than writing true. The renderer reports the preference to main on start and on
every change (`holi:vimKeyRepeat`), and main writes it with `systemPreferences`. Only a
packaged Holi acts on it; an unpackaged build and other platforms do nothing.

## Consequences

With Vim mode on, held keys repeat everywhere in Holi, because the default belongs to the
whole process: every editor and text field (insert mode included), terminals and agent
sessions, and pages in the built-in browser. The accent popup is gone in all of them; accents remain available through dead keys and the
character viewer. A change to this default is only known to apply when an app starts, so
turning Vim mode on or off is promised to take effect at Holi's next launch. The value persists in Holi's defaults domain, so
it is already right at startup. An unpackaged build (`pnpm dev`, demo recordings) shares
Electron's own domain, `com.github.Electron`, with every other unpackaged Electron app, so
it writes nothing: the behaviour exists only in a packaged Holi (`ai.syv.holi`).
