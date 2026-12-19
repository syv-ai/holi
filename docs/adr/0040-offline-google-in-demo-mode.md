# 0040: Offline Google in demo mode

- Status: Accepted
- Date: 2026-12-19

## Context

Every UI pull request carries a video recorded by `pnpm demo record`, which runs the
built app in demo mode on a throwaway profile, signed in to GitHub offline. Mail and
Calendar had no data there, so a change to either could not be shown. Recording them
against a real Google account would put a person's mail in a public video and would
need the keychain and the network. Mail and Calendar also carry a lot of logic between
the screen and Google (the cache and history sync, invitation verification, RSVP
fencing), and a video is only evidence if that logic is the shipped code.

## Options considered

- Pre-seed the plugin's mail cache: no main change, but it bypasses sync, invitation
  verification and every write, so most bugs could not be shown.
- Inject a fake `fetch` into the Google plugin: keeps the logic, but the plugin builds
  its Google client in many places, each falling back to the global `fetch`, so the
  injection would touch most of the plugin.
- Answer Google's HTTP API from a local stand-in: demo mode sends Google's hosts to it,
  everything above the HTTP boundary stays shipped code.

## Decision

Demo mode answers Google from a local stand-in. In `main/demo-mode.ts`, an unpackaged
Holi started with `HOLI_DEMO_PROFILE` replaces main's global `fetch` with one that
sends every request for a Google host to the loopback origin in `HOLI_DEMO_GOOGLE` (and
fails it as offline when that is unset), passing every other host through unchanged.
The renderer's default session cancels requests to Google hosts (sender favicons) with
`onBeforeSendHeaders`, the one `webRequest` event core leaves free on that session.
Credentials are read through `credentialStorage()` (`main/credential-storage.ts`, in
the plugin API), which is Electron `safeStorage` normally and a plaintext store in demo
mode, so the demo never touches the keychain.

The stand-in and its data belong to the demo tooling, not to the app:
`apps/desktop/scripts/demo/google.ts` serves the slice of Gmail v1, Calendar v3 and
People v1 the plugin calls, from `google-fixtures.ts`, with state per run (labels,
history, sent mail, drafts, RSVP) so writes show up in the UI. The profile writes one
Google grant per vault in the same files a real connection writes, so the accounts stay
per vault.

## Consequences

A demo video of Mail or Calendar runs the shipped renderer, IPC, cache, sync and
invitation code, and no request leaves for Google. The stand-in only implements what
the plugin calls today; a new Google endpoint answers 404 in the demo until the stand-in
learns it, and its answers are only as faithful as the fixtures, so it proves the app's
behaviour against plausible Google data, not Google's own behaviour. The global `fetch`
replacement covers Node `fetch` in main only; a Google call made through another HTTP
client would escape it. A packaged build never enters demo mode, so none of this is
reachable there. See [architecture](../architecture.md#7-state-outside-the-repo),
[Google](../features/google.md) and `apps/desktop/scripts/demo/`.
