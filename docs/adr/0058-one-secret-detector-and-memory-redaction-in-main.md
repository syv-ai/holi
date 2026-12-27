# 0058: One secret detector, and a Holi's memory redacted in main

- Status: Proposed
  Superseded in part by [ADR 0102](0102-redaction-preserves-memory-lines.md).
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
- It redacted ordinary writing. The word after `password:`, `secret:` or `token:` was replaced
  whatever it was, so "Secret: Ada is leaving" lost a word, and the key name went with it.
- `holis.save`, which the memory page calls, wrote the text it was sent. The page redacted in the
  renderer, so main trusted the renderer for it.

Main also had a second detector, `scrubSecrets` in `apps/desktop/src/main/activity/log.ts`, for the
activity log, the app log and diagnostics. It knew shapes the memory list did not, and the memory
list knew shapes it did not.

The memory patterns ran one after another over each other's output, so `token: ghp_…` was redacted
twice and left a broken marker.

## Options considered

For the list:

- Add the missing patterns to the memory list. The two lists would keep drifting apart.
- Use the log scrubber for memory. It redacts a URL's user name, any long word after `token` or
  `basic`, and a `code` query parameter. That is right for a log line and wrong for prose:
  `ssh://git@github.com/…` and "basic internationalization" would lose text.
- Replace the log's rules with a shared list. Tried first, and it scrubbed less than the log did:
  the log's rules take any name around a key word (`API_KEYS=`, `tokenValue=`), any amount of
  space, and short Google tokens, which a list tuned for prose does not.
- One list in `packages/shared`, tuned for prose and used by both, with the log keeping all of its
  own rules and running the shared list after them.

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

**One detector.** `packages/shared/src/secrets.ts` holds the patterns, each named for what it
matches, and `replaceSecrets(text, mark)`. It finds every span on the text as given, merges spans
that overlap, and replaces each once with what `mark` returns for it. `redactSecrets` in
`holi-memory.ts` calls it with the memory marker, `«redacted N chars»`, which is unchanged and is
written in one place (`MARK`). N is now the length of the secret, and not of the key name with it.
`scrubSecrets` calls it with `***`, after the log's own rules.

**The measure.** The list is tuned against two tables kept by the review of this change, not in
the repository: 152 ordinary lines a memory could hold, and 149 made-up credentials. The list
before this change altered 33 of the ordinary lines and missed 99 of the credentials. This one
alters 1 (`PASSWORD=changeme`) and misses 36. The rule for a document's path came later, with
[ADR 0074](0074-a-codex-jobs-last-message-is-the-holis-report.md), and is not in these numbers. The cases the repository holds it to are the tables
in `packages/shared/test/secrets.test.ts`.

**Matched by shape** (`SECRET_SHAPES`), the whole match replaced unless a part is named below.
A prefix needs a word boundary before it, so it is not found in the middle of a longer word.

- `privateKeyBlock`: `-----BEGIN … PRIVATE KEY-----` to its `END` line, and a PGP
  `PRIVATE KEY BLOCK`.
- `dashedApiKey` (`sk-`, `pk-`, `rk-`), `stripeKey` (`sk_live_`, `sk_test_`, `rk_live_`,
  `rk_test_`, `whsec_`), `githubToken`, `githubFineGrainedToken`, `gitlabToken` (`glpat-`,
  `gldt-`, `glrt-`), `slackToken` (`xox?-` and `xapp-`), `awsAccessKeyId` (`AKIA` and `ASIA`),
  `npmToken`, `pypiToken`, `dockerToken`, `huggingFaceToken`, `sendGridKey`, `notionToken`
  (`ntn_`), `linearKey`, `figmaToken`, `digitalOceanToken`, `atlassianToken`, `shopifyToken`,
  `googleApiKey`, `googleAccessToken` (`ya29.`), `googleRefreshToken` (`1//` and 24 or more token
  characters, not after a letter, digit, `_`, `/`, `.`, `:` or `-`) and `jsonWebToken`.
- `slackWebhook`: the path after `hooks.slack.com/services/`.
- `bearerToken`: 20 or more token characters after `Bearer` or `bearer`.
- `basicAuthorization`: the value after `Authorization: Basic`.
- `urlPassword`: the password in `scheme://user:password@`, with or without a user name. The user
  name stays.

**Matched by name** (`VALUE_RULES`), only the value replaced and what names it kept. The key words
are `password`, `passwd`, `passphrase`, `pwd`, `adgangskode`, `kodeord`, `secret`, `token`, and
`api key`, `access key`, `private key`, `account key`, `secret key` and `secret access key` with a
space, `_`, `-` or nothing between the words. A name may have a prefix (`access_token`,
`HOLI_GIT_TOKEN`, `clientSecret`) and a suffix after `_` or `-` (`DB_PASSWORD_PROD`). It ends
there: `Tokens:`, `passwords:` and `Password policy:` are not names.

- `namedValue`: the value after a name and `:` or `=`. The name may be quoted, as in JSON, and
  markdown `*`, `_` and backticks may stand between the name, a colon and the value.
  - A quoted value is replaced inside its quotes, whatever it is. It ends on its own line.
  - A value written `NAME=value` with no space is replaced unless it is a placeholder.
  - Any other value (after `:`, or `=` with a space) is replaced only when it looks like a
    credential: six characters or more, not letters only unless 16 or more, not digits and
    punctuation only, not a call such as `readToken(…)`, not a name itself (ending in `:` or `=`),
    not a document's path or file name (words and numbers with `-`, `_`, `.` or `/` between them,
    and an ending such as `.md` or `.pdf`) and not a placeholder. The rule for a document's path does
    not hold after a name with `password`, `passwd`, `passphrase`, `pwd`, `adgangskode` or `kodeord`
    in it, where `correct-horse-battery-staple.json` can be the password.
  - A placeholder starts with `/`, `~/`, `./`, a drive letter, `<`, `>`, `=`, `${`, `$(` or `{{`.
  - A bare value runs to the next whitespace. An opening `(`, `[`, `*`, `_` or backtick and a
    closing run of `)`, `]`, `*`, `_`, backtick, `.`, `,`, `;` or `~` stay outside the marker, so a
    struck line keeps its `~~`.
- `queryParameter`: the value of a query parameter whose name is a name as above, up to the next
  `&` or `#`, when it looks like a credential.

When a value is not replaced, the search goes on inside it, so `{"token": {"access_token": "…"}}`
loses the inner value.

An AWS secret access key has no shape of its own (40 characters of base64, as a commit hash is 40
of hex), so it is matched only by its name.

**Deliberately not matched:**

- A long or random-looking string with nothing naming it: a UUID, a commit hash, base64, an order
  number. Length alone cannot tell these from a key, and a memory is prose about customers and
  projects.
- Prose such as "the password is hunter2", for the reason above. The memory rules in the prompt
  still tell a run never to save a secret.
- A plain password after a colon: letters only and under 16 (`Password: sommerferie`), digits
  only, or under six characters. That is the price of leaving "Password: changed on Monday" alone.
- A label on one line and its value on the next, in one text. `remember` joins a fact into one
  line before main redacts it, so a fact written that way is caught there.
- A Mailgun `key-…`, a Twilio `SK` and 32 hex, a Notion `secret_…`, a Telegram or Discord bot
  token and an age secret key: their shapes cannot be told from ordinary words, hashes or ids
  without a name beside them.
- A URL's user name without a password, and a Stripe publishable key (`pk_live_`), which are not
  secrets.
- Personal data (a CPR number, a phone number). That is not this feature.

**Every pattern is bounded**, so the time on hostile text grows with its length: an open-ended run
is the last part of its pattern, and every part before it has an upper length. A bare value is read
512 characters ahead to judge it and taken to its end only once it is to be replaced. A test walks
the pattern list and holds that rule; no test measures time. Measured once on this change, over 78
hostile texts built to make each pattern scan and fail: `redactSecrets` took 1.1 s in all at
100,000 characters each and 2.2 s at 200,000, `scrubSecrets` 1.4 s and 2.8 s, and the slowest
single text took 0.5 s at 200,000. The bounds
have an edge. A JSON web token whose header or payload is over 4096 characters is left whole, and
so are a key block over 16384 characters and a URL password over 4096. A quoted value over 8192 is
read as a bare one, to the next whitespace. The list before redacted the first two; without a bound a text of many `BEGIN` lines or `eyJ`
starts takes time that grows with the square of its length.

**The log keeps all of its rules** (`scrubLogRules`), as they were, and runs the shared list over
their output. The one change to them is a length of 30 on the scheme before `://`, which was
unbounded and quadratic on a long run of letters. A log line can therefore only lose more than it
did:

- It also loses the shapes above that the log did not know (Stripe, Slack, AWS, GitLab, npm and
  the rest, a JSON web token, a private key block), a `password:` or `X-Auth-Token:` value that
  looks like a credential, and the password in `redis://:password@`.
- It also loses any quoted value under a name with a key word, which includes harmless ones:
  `"token_type":"Bearer"` becomes `"token_type":"***"`.
- Lines such as `sync failed: token: expired`, `{hasToken: true}` and
  `secret: not found in keychain` come out as before.

**Memory is redacted in main, in the one function that writes a memory file.** `writeMemory` in
`apps/desktop/src/plugins/holis/main/memory.ts` takes the new text and the text it replaces, and
writes `redactAddedLines(text, before)`. That finds the secrets on the whole new text and leaves
alone only those that sit entirely on lines the old text already has. A key block is therefore
redacted when it has a blank line inside it or when its `BEGIN` line is already on disk. Its
callers:

- `remember`: `MEMORY.md` or the topic note. The lines it moves to the archive are redacted as one
  text with nothing on disk, and `archiveMoved` redacts each archive text once more, with the
  archive's old lines as on disk, before it writes it.
- `revise`: the file with the old line struck and the new one added.
- `forget`: the file without the line.
- `saveFile` for `memory`, which is `holis.save` from the page. The hash it answers is of the text
  as written.

`saveFile` for `soul` does not go through it: the soul is the approved text and is written as
typed. `Holis.create` writes an empty `MEMORY.md`. Nothing else in the Holis plugin writes a
Holi's memory.

`memoryEntry` and `withLineEdited` still redact in `packages/shared`, so the entry `remember`
builds and the page's own preview are redacted before `writeMemory` sees them. A marker already in
the text is left as it is. The text around it is read again, piece by piece between the markers,
so a second pass can still replace something: a credential that only shows once a fact's lines are
joined, and in rare cases text that read differently before the first marker stood there.

**What the caller is told.** `remember`, `revise` and `forget` list the lines they redacted in
their answer ([ADR 0068](0068-a-memory-command-says-what-it-redacted.md)); the page reloads the
file after a save and shows it.

## Consequences

Redaction is best effort. It catches a credential pasted by accident, and it does not stop a run or
a person who writes a secret in a form no pattern names.

It covers only the writes above. `MEMORY.md` is a file in the vault, so these write it unredacted:
a person editing it by hand or in Holi's document editor, a run editing it with its own Edit or
Write tool and not the memory commands, and a pull or merge that brings a teammate's version.

Memory already on disk is not rewritten. A line with a credential in it stays until a write changes
that line, and then only that line is redacted. Three writes change an old line: `revise` strikes
the line it replaces, `remember` adds a date to a line it moves to the archive, and `remember`,
`revise` and `forget` trim trailing spaces or a carriage return off the file's last line, which
then counts as changed. Committed history is not cleaned: a credential that was synced once must
be revoked.

A false positive changes what was written, and the marker is all that is left.
