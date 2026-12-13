# 0022: Offline network ad blocking in Browser

- Status: Accepted
- Date: 2026-12-13

## Context

The Browser's manual, CLI, popup and restored tabs all create guests through
`createPages().open` on the persistent `persist:holi-browser` session. There was no
request listener there. Ad blocking must cover its first navigation without changing
core's default session, MDX's request policy, or the Browser guest's sandbox and
permission model.

## Options considered

- Fetch lists or initialize an updater at runtime: introduces network dependence and
  makes startup behavior vary with connectivity and remote changes.
- Add hand-maintained URL denials: misses filter-list semantics such as resource type,
  initiator domain and compatibility exceptions.
- Use a maintained parser with a pinned, shipped list and native session request hook.

## Decision

Use `@ghostery/adblocker` 2.20.3 (MPL-2.0) with the full EasyList snapshot vendored in
`apps/desktop/src/plugins/browser/main/filters/easylist.txt`. The upstream header records
revision `2ec0d7e2ea3f1966826f4e8592a20007fe5b13db`, version `202612130528`, and its
license URL. The snapshot SHA-256 is
`2fd3b47c196c527aabb8b16637572880032a34472053c4c28798bb49b822bc73`. The engine's
required MPL notice is included alongside it in `filters/GHOSTERY-MPL-2.0.txt`.
EasyList is redistributed under its CC BY-SA 3.0 option, with the full terms in
`filters/EASYLIST-CC-BY-SA-3.0.txt` and attribution in `filters/NOTICE.txt`. The
packaged app includes this filters directory, preserving the unmodified snapshot,
provenance and license terms alongside the compiled matcher.

The `installBrowserAdBlocking(session)` module parses the snapshot locally once and
installs `onBeforeRequest` idempotently per session. `createPages().open` does this
before constructing any guest; initialization failure therefore prevents an
unprotected guest. The listener uses native resource types and the initiating document: parent
context for subframe navigation, inherited document ancestors for blank frames,
and the native referrer when frame context is unavailable. Frame-access failures
still permit referrer-based matching. It completes its callback once and records
installation only after native listener registration succeeds. It is
never removed when a vault closes because the session is shared across vaults.

Use EasyList only, not EasyList's Acceptable Ads companion list. Do not fetch lists,
update at startup, apply cosmetic rules, or use a preload/cosmetic adapter. Release
refreshes update the bundled snapshot deliberately and revise its source revision and
hash here. The scope is network filtering: it does not hide ad elements or promise to
block every advertisement, and EasyList compatibility exceptions remain effective.

## Consequences

Browser guests have deterministic offline network filtering before their first request.
The list and parser are shipped with the app, and changes to either are deliberate release
inputs. Native page rendering and the MDX and core default-session request policies remain
independent. Network-only filtering can leave blank ad placements and cannot address ads
served from the same origin when the list does not match them.
