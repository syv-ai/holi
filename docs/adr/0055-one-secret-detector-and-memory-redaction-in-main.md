# 0055: One secret detector, and a Holi's memory redacted in main

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi's memory (`MEMORY.md` and the topic notes beside it) is committed and synced to everyone
who shares the vault. `holi holis remember` and `revise` redacted what looked like a credential
before writing, from a list of eight patterns in `packages/shared/src/holi-memory.ts`. Three things
were wrong:

- The list missed common credentials: Stripe keys, Google API keys, access tokens and refresh
  tokens, Slack app tokens, AWS temporary key ids and secret access keys, GitLab, npm, Hugging
  Face and SendGrid tokens, a `Bearer` token, `pwd=`, a JSON `"password": "…"`, a key name with a
  prefix such as `access_token` or `HOLI_GIT_TOKEN`, and the password in a URL.
- `holis.save`, which the memory page calls, wrote the text it was sent. The page redacted in the
  renderer, so main trusted the renderer for it.
- Main already had a second detector, `scrubSecrets` in `apps/desktop/src/main/activity/log.ts`,
  for the activity log, the app log and diagnostics. It knew shapes the memory list did not, and
  the memory list knew shapes it did not.

A pattern replaced its whole match, key name included, and the patterns ran one after another over
each other's output, so `token: ghp_…` was redacted twice and left a broken marker.

## Options considered

For the list:

- Add the missing patterns to the memory list. The two lists would keep drifting apart.
- Use the log scrubber for memory. It redacts a URL's user name, any long word after `token` or
  `basic`, and a `code` query parameter. That is right for a log line and wrong for prose:
  `ssh://git@github.com/…` and "basic internationalization" would lose text.
- One list in `packages/shared` that is safe on prose, used by both, with the log keeping the few
  rules that are only safe on log lines.

For where memory is redacted:

- In `saveFile` as well as in `remember` and `revise`. A guard at each caller, and the next writer
  can forget it.
- In the one function that writes a memory file, over the whole text. Every write would also
  rewrite lines a person typed or a pull brought, and a false positive would change a line nobody
  touched.
- In the one function that writes a memory file, over the lines the write adds or changes.

For prose such as "the password is hunter2":

- Redact the word after "password is". "The password is in the shared vault" and "the password is
  the same as before" would lose a word, and that is ordinary writing in a memory.
- Leave it out.

## Decision

**One detector.** `packages/shared/src/secrets.ts` holds `SECRET_PATTERNS`, each named for what it
matches, and `replaceSecrets(text, mark)`. It finds every span on the text as given, merges spans
that overlap, and replaces each once with what `mark` returns for it. `redactSecrets` in
`holi-memory.ts` calls it with the memory marker, `«redacted N chars»`, which is unchanged. N is
now the length of the secret, and not of the key name with it. `scrubSecrets` calls it with `***`.

**Matched by shape**, wherever it stands, the whole match replaced: `privateKeyBlock`,
`dashedApiKey` (`sk-`, `pk-`, `rk-`), `stripeKey` (`sk_live_`, `sk_test_`, `rk_live_`,
`rk_test_`), `githubToken`, `githubFineGrainedToken`, `gitlabToken`, `slackToken` (`xox?-` and
`xapp-`), `awsAccessKeyId` (`AKIA` and `ASIA`), `npmToken`, `huggingFaceToken`, `sendGridKey`,
`googleApiKey`, `googleAccessToken` (`ya29.`), `googleRefreshToken` (`1//` and 24 or more token
characters, not after a letter, digit, `/`, `.`, `:` or `-`) and `jsonWebToken`.

**Matched by context**, only the value replaced and what names it kept:

- `bearerToken`: 20 or more token characters after `Bearer` or `bearer`.
- `urlPassword`: the password in `scheme://user:password@`. The user name stays.
- `queryParameter`: the value of a query parameter whose name holds a key word, up to the next `&`
  or `#`.
- `namedValue`: the value after a name that holds a key word and then `:` or `=`. The key words
  are `password`, `passwd`, `passphrase`, `pwd`, `secret`, `token`, `api key`, `access key`,
  `private key` and `secret key` or `secret access key`, the last five with a space, `_`, `-` or
  nothing between the words. The name may have a prefix (`access_token`, `HOLI_GIT_TOKEN`) and a
  suffix after `_` or `-` (`secret_key`), and may be quoted, as in JSON. A quoted value is replaced
  inside its quotes; any other value runs to the next whitespace.

An AWS secret access key has no shape of its own (40 characters of base64, as a commit hash is 40
of hex), so it is matched only by its name.

**Deliberately not matched:**

- A long or random-looking string with nothing naming it: a UUID, a commit hash, base64, an order
  number. Length alone cannot tell these from a key, and a memory is prose about customers and
  projects.
- Prose such as "the password is hunter2", for the reason above. The memory rules in the prompt
  still tell a run never to save a secret.
- A plural or a longer word: `Tokens:`, `passwords:`, `Password policy:`.
- A URL's user name without a password, and a Stripe publishable key (`pk_live_`), which are not
  secrets.
- Personal data (a CPR number, a phone number). That is not this feature.

A name with `:` and then a word is still redacted when the word is not a secret ("Secret: Ada is
leaving" loses "Ada"). It did so before.

**Every pattern is bounded.** An open-ended run is the last part of its pattern, and every part
before it has an upper length, so the time on hostile text grows with its length.

**The log keeps three rules of its own**, applied before the shared detector: a URL's whole user
info, a `code` query parameter, and 16 or more token characters after `bearer`, `token` or `basic`
in any case. Its output is as before, with one difference: a quoted value after `=` keeps its
quotes (`access_token="***"`), as one after `:` already did.

**Memory is redacted in main, in the one function that writes a memory file.** `writeMemory` in
`apps/desktop/src/plugins/holis/main/memory.ts` takes the new text and the text it replaces, and
writes `redactAddedLines(text, before)`: a line that is in the old text is written as it is, and
each run of new or changed lines is redacted together, so a private key block over several lines
is found. Its callers:

- `remember`: `MEMORY.md` or the topic note, and the archive when older lines move into it.
- `revise`: the file with the old line struck and the new one added.
- `forget`: the file without the line.
- `saveFile` for `memory`, which is `holis.save` from the page. The hash it answers is of the text
  as written.

`saveFile` for `soul` does not go through it: the soul is the approved text and is written as
typed. `Holis.create` writes an empty `MEMORY.md`. Nothing else in main writes a Holi's memory.

`memoryEntry` and `withLineEdited` still redact in `packages/shared`, so the entry `remember`
builds and the page's own preview are redacted before `writeMemory` sees them. Redacting twice
changes nothing: a marker already in the text is left as it is.

**What the caller is told is unchanged.** `remember` and `revise` answer as before and do not say
that something was redacted. A run sees the marker when it next reads its memory; the page reloads
the file after a save and shows it.

## Consequences

Redaction is best effort. It catches a credential pasted by accident, and it does not stop a run or
a person who writes a secret in a form no pattern names. A file edited by hand, or brought by a
pull, is not redacted at all.

Memory already on disk is not rewritten. A line with a credential in it stays until a write changes
that line, and then only that line is redacted. Two writes do change an old line: `revise` strikes
the line it replaces, and `remember` adds a date to a line it moves to the archive; both are then
redacted. Committed history is not cleaned: a credential that was synced once must be revoked.

A false positive changes what was written, and the marker is all that is left. The cases this list
is known to leave alone are the table in `packages/shared/test/secrets.test.ts`.

Logs now also lose the shapes the memory list knew (Stripe, Slack, AWS, GitLab, npm, Hugging Face,
SendGrid, Google API keys, a JSON web token, a private key block).
