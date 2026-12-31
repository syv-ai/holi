# Architecture

A map of how Holi fits together. Each section points at the pages that own the detail.

## 1. System shape

Holi is one desktop app. There is no server, no database and no hosted service.

```
┌──────────────────────── apps/desktop (Electron) ────────────────────────┐
│  Renderer (React, Jotai, Tiptap)           Main (Node)                  │
│  editor · board · drawers · views          vault store (walk, watcher)  │
│              │                             sync engine (commit, pull,   │
│              │  tRPC over IPC                push, reconcile)           │
│  preload / contextBridge ◄──────────────── PTYs → `claude agents|attach`│
│                                            GitHub · Google · Typst      │
└────────────────────────────────────────────────────┬────────────────────┘
                                                     │ git over HTTPS, REST
                                                     ▼
                                          GitHub: the vault repo,
                                          collaborators, history

  ~/Holi/<owner>/<repo>            packages/shared
  the vault: a git clone           pure rules: paths, wiki-links, dates,
  of markdown files                settings, plugins, themes, text merge
```

**The filesystem is the truth.** The editor, the board, the file tree and the agent all
read and write the same files in one directory. Nothing is derived and stored elsewhere,
so nothing can disagree.

`packages/shared` holds the rules the app uses with itself and with the files on disk.
It is a separate package because its contents are pure and browser-safe, which keeps
them testable without Electron. `@holi/shared/path-safety-node` is the one Node-only
entrypoint.

### Mobile native Git preparation

Mobile vault storage creates files exclusively. Callers that must stay inside an
existing folder opt into `createParents: false` when constructing storage; the native
adapter refuses missing or unsafe ancestors and revalidates the path after staging.
Other callers retain automatic parent creation.

`apps/mobile/App_Resources/iOS/src/HoliNativeGit.m` prepares integrations with libgit2
in an owned `HoliGitSnapshot`. `HoliGitIntegration` owns publication and recovery
through the existing journal and integration file modules. The mobile authorizer checks
each commit tree independently before content access; a union of tree paths is not a
tree when one side replaces a directory with a file.

Version-2 retained-conflict transactions persist commit identities, base/ours/theirs
path/blob/mode stages, the real conflicted index, clean merge entries, premerge index
bytes, original tracked-file permissions and witnessed preimages. The coordinator
publishes an ours-based unresolved layout and the conflicted index without advancing
HEAD, then releases its Git locks. A settled retained merge is semantic state, not
pending crash recovery: storage remains usable and cold recovery never republishes its
working files. Native tree preparation and ordinary commits remain held even if an
external writer clears the conflict stages.

Working-copy status includes nullable merge metadata (`id`, `headOID`, `incomingOID`,
`baseOID`). Its retained path fence refuses aliases without reading working bytes;
ordinary edits and deletions remain visible. Managed `abortMerge(id)` is offline,
serialized and identity-checked, including its no-active idempotent result. Before
inverse publication it checks working images, inode ownership, structural overlap,
guarded metadata and foreign locks. It restores exact premerge index bytes when
unchanged, or inverses only merge-owned entries while preserving unrelated newer
staging. Overlapping newer working or staged changes refuse without turning a settled
merge into pending recovery. Inverse files use the same witnessed publisher with
separate progress, and interrupted destructive aborts replay from the existing journal.
Only owned artifacts, locks and empty created directories are retired. Version-1
completed integration recovery remains separate.

`acknowledgeMerge(id, resultEntries)` verifies a complete path/blob/mode inventory
against the working files and durably publishes its conflict-free index without changing
HEAD or those files. Consent is bound to the exact retained merge and result; clearing
stages or markers alone is not consent. An exact repeat returns the existing receipt
only if the live result and index still match. A fresh complete declaration can replace
settled consent through the same witnessed index publication, invalidating the old
receipt without changing premerge evidence or overwriting newer staging. The
acknowledged state stays settled, preserves ordinary commit holds and remains safely
abortable. The checked managed interface also exposes `inspectMerge()`,
`readMergeSide(id, path, side)` and `captureMergeResult(id)`. Inspection is scoped to the
retained identity and reports conflict stages, clean entries and acknowledgment evidence;
side reads address only recorded base/ours/theirs stages and preserve binary bytes while
keeping a missing stage distinct from an empty blob. Capture returns the complete current
path/blob/mode inventory for later review only; it neither acknowledges nor publishes it.
These operations remain under canonical-root serialization and managed identity checks,
with native root, recovery and authorization authority. See
[retained merge inspection](adr/0039-managed-retained-merge-inspection.md).
`completeMerge(id, acknowledgmentId, metadata)` revalidates that consent and
uses `HoliGitCommit` to publish an offline commit with ordered parents [ours, theirs].
Completion progress belongs to the same retained journal, not a competing commit
transaction. Before-ref recovery abandons only completion preparation, retaining the
resolution for retry or abort. After-ref recovery finishes the recorded commit, index
and reflogs without recapturing working content. Owned evidence is retired only after
durable publication and cleanup. The app-owned note-draft coordinator retires its
resolution writers after successful native abort or completion. It preserves newer text as
recovered content while fencing queued saves; cold open uses the same native lifecycle
evidence and never replays that text over restored or completed files. A native refusal
leaves the retained resolution handle and its text intact. In iPhone Settings a retained
conflict opens a native inspection page. Base, Local and Incoming read recorded stages;
Result reads the current working file without acquiring a writer. Editing uses the
coordinator’s full-source resolution draft and revokes an existing body editor. Before
granting a resolution editor or preparing drafts for review, the coordinator checks that
every conflict supports text resolution. An unsupported sibling leaves inspection and
safe abort available without a partial resolution replacing a working file. Saving
is not consent. The page shows the captured path, mode and blob inventory and omissions,
then offers acknowledgment and local completion separately. Leaving the page or restarting
requires fresh review, even if a native receipt exists. Confirmed abort and completion
report local outcomes, never a successful sync. The mobile shell also lets
Settings dismiss the exact inspection it returned, clearing local evidence, side reads,
review, consent and editor authority without changing the retained merge. Late reads and
reviews cannot restore dismissed evidence; admitted recovery remains owned until it drains,
and a later inspection of the same merge is a new selection. See the
[retained lifecycle](adr/0002-retained-mobile-merge-lifecycle.md) and
[acknowledged completion](adr/0004-acknowledged-mobile-merge-completion.md) decisions.

The mobile production shell is the default iOS root. Successful restore, open and
acquisition publish a notes browser and vault identity together and select Notes;
a failed or cancelled switch preserves the prior usable browser. The native shell
provides a notes library with recent and favourite collections, folder and note
navigation, existing-note body editing, note metadata actions and distinct content and
metadata recovery.
Its native search field matches note paths and bodies across the selected vault; results
retain full relative paths and unreadable notes are reported without hiding matches.
Browsing and search lists remain separate so clearing a query restores browsing and
returning from a note preserves search results and position. Settings and vault selection
are native pages above the current browser page, so Back returns to the same page;
replacing vault identity resets browser navigation. A cancelled iOS edge swipe leaves
the current page and its pending note read intact. Committed departure cancels the read,
and a vault switch disposes the old browser. Collections refresh their metadata on return
without replacing their lists. Settings exposes explicit sync, retry and cancellation for
the selected remote and branch. It observes retained drafts and working-copy state locally,
including after restore, but never starts sync automatically. Sync uses the same note-draft
coordinator queue for checkpoint, fetch, integration, publication and final status; cancellation
keeps that operation owned until native work settles. A pending marker for the remote
and branch survives a restart after checkpointing, even when the working tree is clean.
Only confirmed publication and final status clear the marker. Offline, denied write
access, retained conflicts, pending work and completion remain distinct. Sync never
resolves conflicts.
The note page offers explicit on-device summaries of the
unsaved body and explanations of a selected passage. Explanation captures the current
native selection and unsaved editor body at invocation, validates their match, and sends
only the selected text as data. Both use the shared bounded one-shot request lifetime and
never persist or mutate notes.
Existing-note body drafts are owned by an app-lifetime registry keyed by canonical remote,
branch and path, not by a browser page. A versioned machine-local settings record retains
the original Markdown projection basis, expected source and revision, projected saved
body, newest LF body, and any uncertain publication candidate. The original basis survives
clean saves so typed frontmatter-like body text and the initial newline convention remain
interpretable after restart. Before publishing, the candidate and latest body are
confirmed in settings; edits made while publication is pending update that record without
replacing the candidate. A later open accepts only the expected source or the exact
candidate bytes, and never replays over unrelated source changes. Clean records preserve
projection context but do not block external changes. Failed settings writes retain the
newest in-memory body and retryable acknowledged state; uncertain rollback blocks that
key for the process. Settings are size-limited; confirmed flush supports ordinary process
restart, not guarantees against power loss.
The native notes browser creates blank Markdown notes only in the root or an existing public folder, using an exclusive storage create after validating the basename and destination. Creation does not create parent folders or target hidden, local, secret, or ignored paths. Its scrollable native naming page retains the result across Settings navigation and blocks Back while creation is pending. Once creation succeeds, the same full-screen note editor opens the file through the app-owned draft handle; a subsequent draft or navigation failure never causes creation to be retried. See [ADR 0026](adr/0026-exclusive-mobile-note-creation.md).

Note relocation is owned by that same draft coordinator, through `move(from, to)`
and `retryMoveRecovery(path)`. The browser optionally exposes relocation after
validating a basename and a real existing public destination folder or root; read-only
adapters need not support it. Opens and file publications share the coordinator's
operation queue with relocation. Required source and backlink drafts, including retained
records not yet opened in this process, flush strictly before moving; unrelated drafts
are not flushed. The storage move receives the source's acknowledged revision, never
a newly accepted external revision.

Before storage runs, versioned machine-local evidence records the original projection
contexts and exact full-document postimages from shared link rewriting. Storage's
schema-4 journal owns filesystem roll-forward; coordinator recovery reads storage and
requires source absence and every affected postimage, not destination existence alone.
Recovery never resubmits the filesystem move. After proof, retained source handles follow
the new path and backlink handles adopt rewritten projection contexts and bodies, while
newer typing and recovered bodies survive. Confirmed draft bookkeeping advances evidence
to a settled phase so metadata-only retry remains valid after further editing. The result
always distinguishes the durable new path and draft from draft-bookkeeping and metadata
warnings; production relocation and browsing share one lazy metadata instance. See
[ADR 0027](adr/0027-coordinator-owned-mobile-note-relocation.md).

The coordinator exposes explicit offline `checkpoint(metadata)` and
`integrateFetched(metadata)` operations, plus networked `fetchAndIntegrate(metadata)`
and `publish(metadata)`. They capture and validate author metadata at invocation,
serialize with opens, publications and relocation, and recover native Git journal state
against the canonical root and validated working-copy identity before strict storage
reads. They recover retained records for the exact remote and branch and strictly
publish dirty drafts. Fetched integration checkpoints before applying the already-
fetched tracking ref; publication checkpoints before delegating to managed publication
in the same coordinator queue operation. Fetch-and-integrate checkpoints, then fetches
and integrates in that queue operation; a failed fetch cannot apply an older tracking
ref. Network credentials are resolved lazily. Typing and confirmed retention remain
synchronous during native commit, integration and publication; results report whether
newer work remains pending. Clean projection records are not replayed, and unresolved
settings, publication or relocation state refuses the operation. Cold resolution records
are reconciled against native merge evidence before relocation; an active merge still
blocks the move, and unsaved resolution text is retained rather than replayed. Offline
operations never access credentials or network; publication uses the existing bounded
non-fast-forward recovery and stops at retained conflicts without acknowledgment or
completion.
`sync(metadata, { signal })` holds the same queue across checkpoint, fetch, integration,
managed publication and a final working-copy status observation. It stops before push
when integration reports a retained merge. Its outcome applies only to the fetched
history and confirmed publication; newer drafts or working-copy changes remain pending,
and it does not claim permanent remote freshness. Recovery copies are history, not
pending edits. A stale relocation records unresolved work separately until reload.
Before an ordinary save touches a conflicted path, the coordinator checks the live
merge for text resolution support. If that check fails, the draft stays local and
the working file remains available for safe abort. Sync never runs automatically. See
[ADR 0032](adr/0032-mobile-note-draft-checkpoints.md) and
[ADR 0037](adr/0037-mobile-note-draft-publication.md).

The coordinator queues read-only `inspectMerge()` and `readMergeSide(id, path, side)`
with opens, publication and relocation. `reviewMerge(id)` strictly prepares resolution
drafts before capturing the complete result inventory. It reports omissions relative to
both retained parents and the clean entries. Acknowledgment accepts only the immutable
review issued by that coordinator, with no intervening edits. Native acknowledgment
revalidates the inventory; its current receipt and exact acknowledged entries must match
before the coordinator returns consent. Completion snapshots metadata at invocation and
requires the current native receipt and no pending drafts, including after restart.
Edits during an admitted native action remain separate from the approved work.
The production shell exposes read-only retained conflict inspection and base, ours and
incoming side reads through the app-owned draft coordinator. Inspection accepts an
optional shell cancellation signal: a pre-cancelled call does not disturb an existing
request, while cancellation during inspection immediately clears that request's loading
state and fences its late result or error without granting inspection authority. The
cancellation listener is removed when inspection settles. Results are scoped to the active
remote, branch and retained merge identity; selection changes and sync invalidate in-flight
evidence. Starting a saved vault restore also clears inspections, pending
reads and review consent, even if restore fails or finds no vault. A new inspection
must wait until restore finishes. The shell publishes the requested path and side in
`pendingMergeSide` until the latest read settles, the inspection is invalidated or an
abort or completion attempt starts. A side detail can pass a cancellation signal to
retire its pending read, bytes and error without dismissing the inspection. A cancelled
request or a superseded detail cannot disturb another read. Cancellation fences
results without interrupting coordinator work. The listener is removed when the read
settles. If a subscriber dismisses the inspection or starts
another side read during notification, the shell skips dispatch of the superseded read
or returns null instead of handing its bytes to the caller. Reads do not flush drafts
or commit changes. Each accepted read pairs the original evidence with
`retainedMergeSide.content`: missing, binary (NUL or invalid UTF-8), or exact text.
An empty file is text with an empty string. Decoding preserves the BOM and line
endings. Snapshots copy the classification and bytes without decoding again. The model
requires the exact current inspection for side reads, review, explicit abort and opening
a resolution editor. Paths are checked against the shell’s own snapshot, not the copy
returned to the caller. Opening the vault list, browsing repositories or reopening
any vault clears conflict evidence, revokes the editor and drops review consent before
publishing the new screen. Even reopening the same vault with its existing browser
requires a fresh inspection. Back from Settings does the same without releasing a
running recovery operation before it drains. The shell publishes
`recoveryRunning` from the start of review, acknowledgment, completion, abort or editor
open or save until the operation succeeds or fails. Before dispatch and after notifying
idle subscribers, review and acknowledgment check the inspection and selected vault against
the privately retained merge ID and remote/branch. A changed target or review merge ID
invalidates the request, including its result, error and consent. Inspection and side
reads do not hold this lock. The shell opens an
editor only for a conflict path whose base, ours and theirs stages all name that path.
It wraps the coordinator's full-source draft handle in a revocable editor exposing draft
state, source changes and explicit save, never the coordinator handle itself. Detachment,
replacement, inspection refresh, sync, vault restore or switch, settlement and disposal
revoke the editor. Opening and saving hold shell operation ownership through coordinator
queue drainage; a late open cannot attach after revocation. Editing invalidates prior
review and acknowledgment, but does not infer consent or publish. Review returns the
coordinator's exact inventory and omissions. A review screen can pass a cancellation
signal without tying its lifetime to the inspection. A pre-cancelled request leaves any
review or receipt intact. Detaching or dismissing the inspection during the busy
notification prevents dispatch. Once dispatched, review holds recovery ownership until
it drains. The shell checks attachment again after notifying idle subscribers, before
granting review authority or reporting an error. A detached or superseded request
returns null. Acknowledgment accepts the same optional signal. A pre-cancelled
attempt preserves the review. Once admitted, acknowledgment consumes it even on
refusal. Detachment during the busy notification prevents dispatch. After dispatch,
the shell waits for the coordinator to settle and notifies idle subscribers before
making the receipt available. A detached or superseded attempt returns false without
exposing a receipt or error. Only explicit completion with the same review object can
use the resulting receipt. The shell never restores this authority from an inspection
or after restart. A new review, inspection refresh, sync, vault switch, disposal or
settlement attempt retires it. Recovery operations block each other, sync and vault
switches until the coordinator settles. Abort and completion accept a confirmation
signal. A pre-cancelled attempt leaves the editor and consent intact. Once admitted,
the attempt revokes both. After the busy notification, the shell dispatches only if
the inspection still belongs to the selected vault and both the inspection and any
confirmed review still name the retained merge. Dismissal or cancellation during
that notification also prevents dispatch. After dispatch, cancelling confirmation
cannot undo the mutation or hide its outcome. Detaching the editor during the busy
notification
prevents opening or saving it. The shell checks attachment again after the idle
notification before returning an editor or reporting an open failure. A detached or
replaced request returns null even if opening failed. Detachment does not cancel work
already sent to the coordinator. Refused completion or abort preserves the
inspection but requires fresh review before completion. Success clears the conflict
locally without pushing or claiming synchronization. The coordinator's
`openResolution(mergeId, path)` opens a full-source, merge-bound draft only when all
base, ours and theirs stages are present and same-path regular text, and working bytes
match ours or an exactly verified body publication. It checks each immutable stage and
working bytes before creating a handle. A body record is accepted over ours only
when its saved source, revision and exact body projection still match; arbitrary external
changes remain refused.
These records use the existing version-3 settings key and candidate publication protocol.
Conversion preserves a matching body projection through settlement and restart. Resolution
saves retain BOM and newline projection evidence, reject NUL or invalid UTF-8, and recheck
the merge identity before publishing. Changing draft modes retires the previous editor
instead of forwarding edits. `prepareResolution(mergeId)` converts body drafts on
conflict paths into complete-source records without losing their frontmatter, then
strictly publishes live and cold drafts through the same checkpoint preparation queue.
It verifies every conflict and rechecks merge identity and outstanding edits before
returning, without an ordinary commit. A converted draft keeps its prior body projection
when that projection still reproduces the saved result after the merge. Binary or
structural conflicts, changed sources, stale merge identities, and unresolved settings
or publication state prevent preparation. Native operations drain before release.

The native note page edits only the Markdown body through its app-owned draft handle;
opening a note neither focuses the keyboard nor writes the source. It reports whether
text is saved to the local file, retained as a durable draft, or only held in memory,
and exposes retained text and explicit retry after recoverable failures. A stale source
or corrupt recovery remains read-only. An explicit stale-note reload retains the draft
body in the confirmed record before adopting the current saved revision; recovered
bodies remain available to copy after restart. See the
[stale-draft recovery decision](adr/0025-mobile-stale-draft-recovery.md).
Autosave is serialized by the draft coordinator,
which follows newer typing after an older publication and stops automatic retries after
failure. Page and browser disposal do not own save work. App suspension attempts a
best-effort flush; confirmed draft persistence remains the recovery guarantee. These
local file writes do not imply a Git commit, push or sync. See the
[durable draft decision](adr/0024-durable-mobile-note-drafts.md).

The native note page offers Ask AI for the current public draft or selected passage.
Its on-device session supports follow-ups, read and search with source references,
and a replacement preview. Only explicit approval can send the replacement to the
draft coordinator, which checks the saved revision before modifying the draft.
Leaving the note, changing vaults or suspending the app ends the session. See
[ADR 0091](adr/0091-mobile-note-tool-authority.md).

From the full-note panel, **Ask vault** ends the conversation and answers one
question from up to four matching saved Markdown passages. The active browser
searches public paths and bodies, excluding frontmatter. The panel lists the
retrieved paths and flags partial results. The model has no tools in this mode;
selection sessions never offer it. See [ADR 0093](adr/0093-mobile-vault-questions.md).

The separate one-shot summary and explanation actions remain read-only. Summary
work is scoped to the visible note and is cancelled when that context
leaves or the app suspends. Opening or resuming a note does not probe availability or
start generation. The iOS `HoliFoundationModels` NSObject bridge preserves availability
queries and exposes explicit one-shot text requests through `startFoundationModelsText(prompt,
onEvent)`. Each request creates a fresh tools-disabled `LanguageModelSession` with
`SystemLanguageModel.default`, streams cumulative text snapshots (which may revise
previous text), and ends with completion, error or cancellation. Immutable request IDs
correlate JSON-string envelopes across the native seam. Swift owns the task,
cancellation arbitration and callback release; delivery is always asynchronously on
the main thread. The checked TypeScript interface fences terminal/cancelled requests
and converts malformed native callbacks into a stable integration error while
cancelling native work. Blank prompts fail before model-session creation; simulator requests
refuse inference. Requests do not persist prompts or responses, access files, invoke
cloud services, or start automatically. Normal compatibility diagnostics create an
explicit text-session handle, pass a blank prompt through it and dispose it, then cancel
an independent one-shot request before queued model start. Reports retain correlated events and main-thread observations made in
JavaScript even after later compatibility failures; recovery phases skip the probe.
This evidence does not verify physical-device inference or cancellation during
generation. Explicit consumers may instead call `createFoundationModelsTextSession()`
for a handle with `start(prompt, onEvent)` and synchronous, idempotent `dispose()`.
Swift alone owns admission and disposal. A handle lazily retains one tools-disabled model
session for successful sequential turns. Overlap and starts after disposal receive
asynchronous `session-busy` and `session-disposed` errors. The admitted slot remains owned
until terminal delivery commits, then becomes available before calling the listener, so
completion callbacks can start the next turn. Cancelling an admitted turn, including before
queued start or while completion is queued, permanently closes its session; cancelling a
rejected request cannot close another turn's session. Disposal fences queued callbacks,
cancels active work and delivers one asynchronous cancellation. Generation failure closes
the session, while blank, unavailable (with its reason), and simulator preflight refusals
preserve it. One-shot requests create independent handles and use the same native generation
adapter and checked TypeScript request implementation. Compiled native contract tests inject
a scripted generation adapter to exercise context, isolation, terminal arbitration and
lifetime release without inference; unsupported hosts explicitly skip that runner. See
[ADR 0035](adr/0035-mobile-foundation-models-text-requests.md) and
[ADR 0036](adr/0036-mobile-foundation-models-session-continuity.md).

The diagnostic fixture uses the same storage-backed browser and acquisition contracts.
The model composes GitHub device authorization, Keychain credentials, paginated
repository and branch discovery, and native vault acquisition. Views receive sanitized
discovery and selection state, never tokens or filesystem roots. Remembered vaults
reopen and switch offline without credential access. Discovery callbacks lose currency
when the chooser closes or changes. Offline open and acquisition keep the chooser in
place until native work drains, including when a durable activation has already committed. The code is presented before device-flow polling;
verification links are restricted to GitHub's exact HTTPS device endpoint. Compatibility
remains an explicit simulator launch mode. Fixture acceptance requires the native
diagnostics entitlement and a valid run identifier. OAuth client configuration is a
public iOS bundle value, never a secret.

The mobile vault-acquisition module composes this managed working copy with the existing
versioned selection preferences. Same-remote acquisition receipts may coexist across
branches: only an exact remote-and-branch receipt can resume or publish for the current
selection, while other validated receipts and stage contents remain intact. A different
remote remains a recovery refusal. Publication remains exclusive, and an existing target
is accepted only when its saved native identity, remote and branch match the receipt. See
[retained-selection recovery](adr/0007-retained-mobile-acquisition-selections.md).
Restore, open and acquire are serialized in request order; inputs are snapshotted at invocation. Restore and open validate the reopened
remote and branch offline before activation. New remote identities and sandbox paths use
lowercase; existing selections retain their stored spelling. Native path discovery
resolves a single existing owner/repository spelling and refuses ambiguous aliases,
symlinks and non-directories. Offline opens never create missing folders, and
acquisition leaves the checkout leaf absent for native publication. Credentials are
constructed and read only for network operations. `integrateFetched(metadata)` applies
the already-fetched selected-branch tracking ref offline through the existing integration
journal. The note-draft coordinator's `fetchAndIntegrate(metadata)` checkpoints retained
notes before fetching and integrating under its queue; its lazy credential lookup is used
only for transport. `commitLocal(metadata)` commits already-saved filesystem content
offline under the canonical-root hold after identity-checked recovery; it does not flush
drafts or access the network. It rejects retained merges and validates the native commit
receipt. The native commit selector requires the pinned managed identity and rechecks it under its mutation lease, including when the tree is unchanged. `publish(metadata)`
serializes recovery and publication under the canonical-root lock. A structured non-fast-forward
refusal gets one selected-branch fetch, identity-checked integration, retained-merge check and
publication retry; retained conflicts stop without discarding work or approving a resolution.
Acquisition activates its selection only after native publication; if preference persistence fails,
the published clone remains available for a later offline open. Roots are derived by the
iOS adapter under
Documents, not supplied by a screen. Existing diagnostic UI remains unchanged.

Acquisition accepts an optional cancellation signal. Clone transport runs on a native
worker; libgit2 progress and operation-local socket polling observe a thread-safe native
token without calling JavaScript off the main thread. The canonical-root hold lasts
until native completion, including cancellation. Publication uses the existing
acquisition receipt on a native worker: cancellation before its exclusive rename retains
the stage, while cancellation after rename cannot interrupt durable publication. Before
selection activation, cancellation leaves the previous selection and any published clone
intact. Successful selection persistence is the commit point; later cancellation does
not change its success. DNS resolution remains OS-bounded on the worker. See the
[cancellation decision](adr/0006-cancellable-mobile-vault-acquisition.md).

Managed `fetch(options?)`, `fetchAndIntegrate(metadata?, options?)` and
`publish(metadata?, options?)` accept the same cancellation signal. Production fetch
and authorized plan-based push copy their inputs onto native utility workers and
complete once on the main thread. Push tree authorization remains in JavaScript;
workers revalidate remote, branch and native identity, and retain the existing
head/base plan, remote advertisement and selected-branch restrictions. Transport uses
the acquisition token and socket cancellation machinery, not a second transport or journal.

Signals are captured at invocation. Pre-aborted and queued-aborted requests start no
transport. Aborting only cancels the native token: the Promise, listener and canonical-root
hold remain until native completion, while other roots remain usable. Between phases,
cancellation prevents further checkpoint, fetch, integration or publication work,
including the bounded non-fast-forward retry. A started draft checkpoint or journaled
integration finishes without interruption; cancellation never discards drafts, commits
or retained conflicts. A confirmed final native success is not relabeled by a late
abort, and unrelated failures retain their classification. A push accepted remotely
before its response is interrupted is not rolled back; cancellation is not proof of
synchronization. Explicit retry revalidates the remote through the existing publication
flow. The draft coordinator's network operations forward the same options without
releasing its queue between checkpoint and transport.

## 2. Build only what Claude Code does not do

The agent is a coding agent's own CLI, unmodified: Claude Code, Codex, Pi or a
custom CLI harness ([agent-sessions](features/agent-sessions.md), Providers). Holi adds
no adapter layer and no prompt-building, and fixes forward when a release changes
something. The terminal is the interface, whichever agent runs in it: Holi draws around
it (the session list, the tab, links to vault files) and never re-draws it, which is
what lets any agent with a CLI be a session. A provider's core is the command it runs;
what else it offers (a supervisor that runs sessions unwatched, hooks that report turns,
a context reading) are capabilities the UI reads rather than assumes. With the vault
being plain files in a git repo, the agent needs no Holi-specific operations at all.
Holi once drew Claude Code as a conversation on its structured channel; it was retired
because it bound the session UI to one agent's protocol.

## 3. Processes and the IPC seam

- **Main** owns everything with side effects: the filesystem, git, GitHub and Google
  calls, the vault store and watcher, sync, reminders, Typst, the Claude PTYs, the
  bottom panel's shells (`main/terminal/`) and the activity log (`main/activity/`). It
  holds every credential.
- **Preload** is a narrow `contextBridge` adapter over `ipcRenderer`.
- **Renderer** is the React UI. It runs with `contextIsolation` and without Node, and
  never sees a token. It reaches main through a typed tRPC router
  (`src/main/router.ts`). Its layers (stock shadcn and ReUI in `components/`,
  `composites/`, `features/`, `state/`, `lib/`) and the direction imports may go are
  [renderer](renderer.md); notes are Tiptap (`features/documents/rich-text`), code files
  and plain markdown CodeMirror (`editor/`).

Across the seam a document is named by its vault-relative path, validated with
`vaultRelPath`, never by an absolute path or a generated id. Shared path grammar
and main-process canonicalization are described in the
[canonical path authority decision](adr/0017-canonical-path-authority.md). A binary
the renderer draws itself (a PDF) crosses as bytes; `holi-vault://` serves `<img>` only, and `holi-page://`
an html file's page to its sandboxed frame. Vault-scoped stores (the tree, the task set)
mount in the app shell for the life of the active vault: a store loaded by whichever
view reads it first cannot tell "not loaded" from "empty", and the failure looks like
data loss.

The desktop shell separates the saved regular workspace from its selected destination.
Board, the Apps launcher and sidebar apps fill the content area without becoming tab
entries or changing a hidden split. Both render through `TabView` and the same retained
portal hosts; domain state is never copied into navigation. Actual presentation drives
sidebar hosting, focus reports and read badges, while tab inventory drives session
attachment and file lifetime. Machine-local workspace storage restores the destination
and regular layout separately. See [tabs and panes](features/tabs-panes.md) and
[ADR 0030](adr/0030-workspace-destinations.md).

What a vault app or the agent's `holi` CLI may ask main for is one capability registry
(`src/main/capabilities/`). Each entry is named `<namespace>.<verb>`, says which doors
reach it (an app's bridge, the CLI) and holds its own refusals, and, for the CLI, how
its answer reads (`cliValue`, `text`). Core registers its namespaces and each feature
registers its own from the composition root (`src/main/index.ts`); a namespace has one
owner.

The CLI door's output lands in an agent's context and stays there, so it is kept short
and actionable (`src/main/bridge/`):

- **A refusal names its code and the next step**:
  `holi google search: UNAUTHORIZED: <cause>`, then `next: <what to do>`. The step is
  the thrower's own when it knows one (`CapabilityError`'s `next`: "ask the person to
  press Reconnect for Google in Holi's vault settings"), else the code's default
  (`NEXT_STEP`); a bad request also prints the command's usage line. An error that is
  not a refusal is a failure inside Holi and prints its message alone.
- **An answer over 16 KiB is spilled to a file** (`SPILL_BYTES`): written to
  `.holi/state/out/spill-<stamp>-<command>-<rand>.local.json` (`.txt` when it is not
  JSON), while the command prints the path, the size and the shape (an array's length
  and its items' keys, an object's keys). Asked for `--json`, that notice is JSON too,
  `{"spilled": "<path>", "bytes": <n>, "shape": "<shape>"}`, so a pipe into `jq` still
  parses. The agent then reads only the part it needs. 16 KiB is about 4k tokens, under
  Claude Code's own 30,000-character cut of a command's output, past which the agent
  would read a truncated answer without knowing it. The files are machine state, never
  committed and out of a vault app's reach; the newest 50 spills are kept
  (`main/vault/out-files.ts`).
- **The agent's view of a result can differ from an app's.** An entry's `cliValue` turns
  its result into what the CLI door answers, before `text` and for `--json` alike.
  Google's reads use it to fence text other people wrote (`fenceUntrusted`), so a mail
  reaches the agent's context as data, not instructions, while an app gets the result as
  it is.

A name in an automation's first turn is a quoted identifier: the scheduler writes the
schedule's path and what triggered a run through `quoteIdentifier`
(`packages/shared/src/untrusted.ts`), and a schedule file whose name that rule would alter
lists as invalid. See [ADR 0056](adr/0056-a-name-reaches-a-run-as-a-quoted-identifier.md).
`holi schedules list` writes each row on one line: the slug as a JSON string that reads back
to the exact slug, with every character of the categories that rule removes (control, format,
surrogate, private-use, unassigned, and the line and paragraph separators) written as an
escape (`quoteExactIdentifier`), `name` by the rule above, and the error or the time as a JSON string of one line
(`oneLine`). An automation's page shows its file's path as it is, or by the slug's rule when
the path holds a character that does not show. An error that repeats a stored schedule's
path or `name` writes it by the rule for `name`, and the reason after `cannot run:` is on
one line. An error that repeats the path the caller sent (`No schedule`, and `is gone` and
`is not an automation's file` from
`schedules.save`) repeats it as it came.

The scheduler lists and saves in `.holi/schedules` only by that exact path (`schedulePath` in
`automations/main/schedule-path.ts`, on `exactPath`). It tells three faults apart: `linked`
when a symbolic link is on the way, `spelled` when the disk stores the folder under another
spelling (`.holi/Schedules` on a disk that ignores case), and `unreadable` when the vault
folder is gone, the path is one the vault refuses, or the folder cannot be listed or entered
(its permissions, a file in its place). A folder that does not exist is no fault: it lists as
empty. With a fault on the folder the list answers that `fault` and its message in place of the
schedules, and for `spelled` the message names the spelling on disk. With `--json`,
`holi schedules list` prints that answer as it is: `{ schedules }`, or `{ fault, message }`. The
automations view shows the message in a notice where its rows would be, and a Holi's habits
show it in place of the habits, both with a Retry that reads the list again; the view's New
automation button is off and the command menu leaves that entry out meanwhile, the automation
that is open stays open with its unsaved edits, and `holi schedules list` prints the message.
Every other call (`enable`, `disable`, `run`, `save`, `remove`) answers the fault itself
(`SchedulesFolderFault`, `UNAVAILABLE`) and writes nothing, in the vault or in
`schedules.json`. The clock warns through the plugin's log once for each fault, and again when
a fault that had cleared comes back.

Schedules must be regular files with one link. Save checks the path and the previous
contents before atomic replacement. A one-off's existing date is read-only in the editor.
Opening Automations refreshes the list. Schedule changes reach Habits through the vault
event bus, including folder faults and repairs.

The review fingerprint in a schedule or Holi summary is not the stored approval.
Main signs approvals with a machine key protected by system credential storage. Existing
unsigned approvals no longer match; history is retained. See
[ADR 0098](adr/0098-machine-approvals-and-event-delivery.md).

A schedule or a Holi whose file does not read is listed with the reason and `unread`, the file's path
and whether its text or the file itself (its name, a link, its permissions) is to be put right, and
none of what it holds. `schedules.save` and `holis.update` refuse to write over it and leave it as it
is. The app shows a notice in place of the settings, with the reason, the path and, when the text is
at fault, a button that opens it; it can still be deleted there. Edits not yet saved stay on screen
instead, and saving them says why it is refused. A file that reads and cannot run (its Holi is gone, a
Google account is not connected) keeps its editor, and so does an empty schedule file, which a save
fills. A scan that finds a file under `.holi/schedules` or `.holi/holis` added, changed or removed
makes the app read that list again. A Holi in one `.local.yaml` file is found by the 30 second scan
only, and what a linked Holi points to by none. See [ADR 0081](adr/0081-a-definition-that-does-not-read-is-not-edited-by-field.md).

For an existing definition, `schedules.save` and `holis.update` require the revision
that the editor read. Main refuses a stale draft without replacing the file. See
[ADR 0106](adr/0106-save-the-definition-that-was-edited.md).

While a file automation runs, the note and code editors report successful saves
through the vault’s plugin events. The scheduler queues matching saves for the next
run and deduplicates the snapshot by path and modification time. It waits for the
previous run’s sync changes before dispatching that batch. Other local writes still
count as the run’s own. See
[ADR 0088](adr/0088-sync-runs-in-rounds-while-a-session-waits.md).

A time in `schedules.json` is read when it is an ISO 8601 date and time with its zone (`Z` or
an offset); Holi writes `toISOString()`. A run whose own time, trigger or outcome cannot be
read is dropped, and an optional field that cannot be read is left out of the run it is on.
`scheduledAt` is the exception: one that cannot be read is kept as `null`, a moment nobody
knows, because a run without the field has its moment inferred. See
[ADR 0057](adr/0057-one-rule-holds-an-automations-starts-apart.md).

A document sent to a Holi is checked in main before anything reads it: `holis.send` starts
a run only for a path that is exactly a vault path and a regular file reached through no
link, and writes it into the first turn through `quoteExactIdentifier`, which escapes the
characters `quoteIdentifier` removes and trims nothing. See
[ADR 0066](adr/0066-a-document-sent-to-a-holi-is-a-file-in-the-vault.md).

### Plugins

Optional parts of Holi are plugins: first-party modules in the build, under
`apps/desktop/src/plugins/<id>/`, listed once per process in `src/plugins/main.ts` and
`src/plugins/renderer.ts`. Only the composition roots (`src/main/index.ts`, the
renderer's `main.tsx`) import those lists. A plugin reaches core through one module per
process, `src/main/plugin-api.ts` and `@/plugin-api`, plus the renderer's
`components/ui` and `composites/`; ESLint holds the renderer side and plugin code to
that, and `test/plugin-boundary.test.ts` holds main. Work a plugin does at a time on this
machine (automations, scheduled send, task reminders) runs on the one clock that module
offers, `startMachineClock` ([ADR 0048](adr/0048-one-machine-clock.md)); what each does
on a check is its own. Automations lazily load Electron power events during activation;
their scheduler owns per-automation missed-run policy and awake polling tolerance
([ADR 0054](adr/0054-a-moment-found-within-a-grace-is-on-time.md)).
A `cron` line's times, on the nights the clock changes too, come from `nextCronTime` in
`packages/shared/src/cron.ts`, which every check, list and editor asks
([ADR 0075](adr/0075-a-cron-line-has-one-set-of-moments-over-a-clock-change.md)).
The independent start spacing rule is in
[ADR 0057](adr/0057-one-rule-holds-an-automations-starts-apart.md).
Its strictly-less-than-120-seconds on-time spacing classification is independent of
ADR 0054's inclusive 60-second `none` eligibility within an uninterrupted awake attachment.
Before dispatch and when checking for a missed Stop, the scheduler asks the agent
for the run’s current state, not the last displayed list. Unknown status holds a
start and does not finish a run ([ADR 0099](adr/0099-run-status-before-acting.md)).
Successful clock runs record their actual due occurrence in the additive `scheduledAt`
field, including late runs; only legacy records missing the field reconstruct a moment
from the schedule. A present invalid value does not enable that fallback. Final admission
rechecks the current schedule, provider, Holi and account readiness, approved state,
fresh time, live sessions, ownership, awake continuity and clock eligibility after awaited
prerequisites; it reads a held event batch only immediately before dispatch and the batch
is removed once the run has started. Clock runs include the waiting events and record
their cause; the editor shows the waiting count. Task and calendar progress is written
with the run instead of on empty checks. The scheduler records outcomes in the agent's
machine-local work log through the UI capability door.
Successful timestamps share that admission time, and power changes after dispatch do not
cancel launch ownership. A temporary Google account lookup failure prevents routing,
interest, sweeps and launches but retains already-held causes while the current schedule,
provider and Holi identity still match the approved fingerprint. Verified removal,
disablement, invalidity or approval changes discard them, as does detach; an unrelated
approval update does not prune them. Only the same verified approval restores routing.
A batch of events and a one-off `at` time come once, so a start of theirs that is refused
waits for the next check instead of being skipped, and a batch whose launch failed is tried
again ([ADR 0062](adr/0062-what-comes-once-waits-for-its-start.md)).
A plugin's renderer reaches its main side only through capabilities that open the `ui`
door: the `cap.run` mutation,
called through `capClient<typeof table>(namespace)`, which offers just those verbs with
their types read from the table (params cross as JSON, results by structured clone).
Plugins call each other the same way, each typing only the slice it calls, and a
plugin's main side reaches another's through `ctx.call(name, params)`, the same UI-door
call its renderer makes; before offering such a call, a plugin asks
`useHasCapability(name)`, backed by the `cap.names` query (the UI door's names whose
owner the vault runs), so a button for another plugin's verb hides while that plugin is
off. Tasks' `tasks.create` is one: the board and the Google views create tasks through
it. A plugin that builds on another says so in `PluginInfo.requires`: it runs only where
every plugin it requires runs, down a chain, so turning one off turns off what stands on
it, its seeds included. The dependency runs one way: the plugin underneath knows nothing
of what requires it. One resolver, `resolvePlugins`, answers which plugins run and why
each other one does not (off in the vault, off on this machine, or needing one that is
off), and every reader in both processes asks it. Both processes check their list with
`checkPluginCatalogue` at boot, which refuses a missing or circular requirement. A part
of Holi may be written to the plugin contract without being optional:
`PluginInfo.builtIn`. The agent is built in. The resolver runs a built-in part in every
vault whatever the plugins files say, the settings tab and the onboarding act do not
list it, a write refuses to pin it, and the writer leaves its id out of the `plugins`
block, so a pin an older Holi wrote (`agent: false`) is ignored at once and gone at the
file's next write, as is a retired part's (`chat`, `RETIRED_PLUGINS`). They stay under
`src/plugins/` rather than moving into core: the contract is what keeps core free of
Claude Code, Codex, Pi and custom CLI harnesses, and what lets plugins build on the agent
(`requires`, `ctx.hear`, its `.claude/` seed) without core knowing them. Provider-neutral
mail, calendar and contact resource types and a collision-safe JSON-tuple
`resourceKey` live in browser-safe `@holi/shared` and are re-exported by both plugin
API seams. Keys include vault, provider, account, kind and resource identity, plus
required message, address-book or calendar parents; recurring exceptions retain
their recurrence identity when moved. Message folder membership and labels are
distinct, as are date-only exclusive calendar ends from timed instants. Provider
adapters map to these records without exposing transport payloads or credentials
([ADR 0112](adr/0112-provider-neutral-plugin-resources.md)). Shared service contracts
define paged mail, calendar and contacts operations and structured operation errors.
A provider registers one typed operation map per account and service kind;
optional handlers determine capabilities, so mail can omit labels and a calendar can be
read-only. `PluginCtx` exposes only provider listings and typed execution, never raw
adapters. Registrations are scoped to the vault activation, plugin owner and service
kind, and are withdrawn by their disposer or plugin deactivation. Unsupported
operations return a structured error without calling an adapter. The main-only
`PluginCtx` also provides a host-owned encrypted account registry for account secrets,
explicit per-vault service bindings, independent unlink, and account removal. Secret
reads require a live plugin and a connected binding. Discovery and dispatch also require
registered operations for the same vault, account and service. Disabling a plugin
preserves selections. Revoking a grant suspends access across vaults until that identity
reconnects. The owning plugin reads encrypted snapshots and pending work through
`PluginCtx`. Refresh takes the binding returned by `providerBindings()` and coalesces
concurrent requests. Adapters return a complete JSON snapshot with its next cursor and
must propagate cancellation to network calls and subprocesses. Consumers abort the
previous selection when switching accounts. See
[ADR 0113](adr/0113-guarded-provider-operations.md),
[ADR 0114](adr/0114-host-owned-provider-account-registry.md) and
[ADR 0115](adr/0115-provider-sync-lifetimes.md). Proton is an independent, default-off
plugin, not a Google dependency. Its main-only adapter requires `proton-cli` 5.11.0 and
uses a fixed QR approval command with a generated isolated profile. It parses only
bounded half-block QR output and verifies the approved profile's account identity in a
separate operation. Cancellation and activation shutdown remain active through the
guarded registry commit; no arbitrary command or credentials are exposed. A single
verified identity covers mail, calendar and contacts, replaced or disconnected as one
observed binding group. It registers mail operations, calendar reads and a narrow contacts suggestion operation
independently for their verified, active bindings; it does not register exhaustive
contacts listing or mail history fetching. Proton suggestions use only a bounded,
nonblank keyword and the first bounded page of `contacts list`. proton-cli 5.11.0
internally decrypts the whole address book for that command, but Holi does not invoke
`contacts export`, request unfiltered rows, page through the book, or retain fields other
than names and email addresses. The CLI matches only each row's primary name and email,
so a query matching only an alias can be omitted; when a row matches, Holi offers its
valid email aliases and preserves distinct addresses for namesakes. Disabling Proton or
replacing its binding cancels the scoped operation and discards late results. Calendar
reads use the verified profile rather than public feeds. Mail detail dry-runs require the
matching Calendar binding; dispatch requires the matching Contacts binding and preserves
recipient security lookups. A generated profile's plaintext CLI completion file is removed
on a best-effort basis after commands, separately from session revocation. A Mail dispatch
stores an encrypted non-replayable marker while its outcome is uncertain; same-account
reapproval preserves that pending state but invalidates old binding IDs. Calendar writes verify the current
calendar role, event revision and exact target; a recurring occurrence keeps its original
identity even after moving. Visible Proton Mail and Calendar views perform bounded,
read-only refreshes; they do not persist data snapshots or replay writes. Expired
sessions revoke only the observed grant. An approved same-identity replacement migrates
exact prior service selections in the group transaction. See [Proton](features/proton-cli.md),
[ADR 0116](adr/0116-proton-cli-profile-adapter.md) and
[ADR 0117](adr/0117-proton-calendar-reads.md), and
[ADR 0118](adr/0118-proton-foreground-refresh.md).
The [Google plugin](features/google.md#shared-provider-operations) registers these services
per vault connection. Its account reference points to the existing Google session rather
than copying its refresh token. The host discards late results; the plugin waits for
already dispatched writes to settle before shutdown ([ADR 0079](adr/0079-a-google-client-carries-what-cancels-it.md)).
A built-in part may require only other built-in parts, which
`checkPluginCatalogue` checks. A plugin
that only adds to another says so in `PluginInfo.addsTo`: Google, PDF and vault apps add
skills, hooks and settings fragments to the agent. Unlike `requires`, it runs without
the other; what it adds waits until that one runs, and the resolver says what each
running plugin is adding to right now (`addingTo`). A plugin claims vault paths: the
first enabled claim with a `view` opens a note tab of that path, and its `rowMenu` items
join the file tree's menu. A claim can say more about its files: what the explorer's New
makes (`create`), that they stay out of the tree until shown (`hideable`), what it adds
to the notes editor (`editor`: how a link to one is drawn, what the `@` menu offers, a
layer for its own files) and how their frontmatter is drawn (`frontmatter`: fields,
controls by key, an always-open block, suggestions), and how the graph draws them
(`graph`). One `useEditorDeps` wires every notes editor from them. On the main side a
claim (`MainPlugin.claims`, `{match, parse, normalize?, checkNoteWrite?}`) owns markdown
files in the snapshot: the scanner (`scanVault(root, claims)`, the claims from
`PluginHost.scanClaimsFor`) parses them into `snapshot.claimed[id]` instead of `docs`,
and a settings write that changes `plugins` rescans. Core asks a claimed file's plugin
about it through the claims rather than naming the plugin: a capability reads the
vault's (`ctx.claims()`), so a vault app's note write (`docs.write`) is checked by
`checkNoteWrite` (a task's body only), and a file a running plugin claims takes no
comments. The vault apps surface gives the first turn of a session that builds a
new app (`Surface.newPrompt`, which core reads for the `app` surface only): core asks the
person, the plugin's main side checks the request and answers the turn or a refusal, and
core starts the session through the agent's service, where main picks this machine's
default agent. A plugin adds `surfaces` (tab kinds) and `rail` items to the nav menu
([tabs and panes](features/tabs-panes.md)), each with a badge if it likes, registered
beside core's own, `settingsSections` to the settings tab
([settings](features/settings.md)), `slashCommands` to the notes editor's slash menu
([editor](features/editor.md)), and `commandMenu` rows to ⌘K, the one way it adds a
command ([command palette](features/command-palette.md)). It marks paths in the tree and
the tabs (`pathMarks`: a glyph, a strike, a badge) and lays `overlays` over the panes (a
drawer, quick add), each deciding whether it shows. Its dialogs open as
`{id: 'plugin', render}`. Main tells a plugin's renderer something through events:
`ctx.emit(remote, name, payload)` sends `{remote, name, payload}` on the plugin's one
channel, `plugin:<id>`, read by one preload member, `window.holi.plugin.on(id, cb)`.
Main sends only about a vault that runs the plugin, so the renderer subscribes every
installed plugin's `events` handlers at boot, and a handler drops an event about a vault
it does not care about. The other way, `window.holi.plugin.send(id, event)` is ordered
and unanswered, and `ctx.on(name, handler)` hears only messages about the open vault.
`ctx.onSnapshot` hears each scan of the
vault, the latest one at once. A plugin may serve URL schemes (`MainPlugin.schemes`).
Electron takes schemes only before the app is ready, so every scheme in the build (vault
apps' `holi-app:`) is registered at boot beside core's `holi-vault:` and `holi-page:`,
and a plugin's handler answers 404 while the open vault has the plugin off. A scheme
marked `frame` serves framed pages: the window guard lets such a frame move within its
scheme and sends a link out of it to the browser. A plugin's own code sits in `main/`,
`renderer/` and `test/` under its folder, and `shared/` where it has rules of its own
(apps, browser, links, pdf); its renderer imports its main side as types only, for
`capClient`, and its tests live in its own `test/`. The built-in part is the agent
([agent-sessions](features/agent-sessions.md)). The optional plugins are tasks
([tasks](features/tasks.md)), Automations ([automations](features/automations.md)),
Holis ([holis](features/holis.md)), PDF ([pdf](features/pdf.md)), Read all the things
([reader](features/reader.md)), links ([links](features/links.md)), the browser
([browser](features/browser.md)), Google ([google](features/google.md)), vault apps
([vault apps](features/vault-apps.md)) and community plugins
([community plugins](features/community-plugins.md)), which hosts
plugins from other repositories as processes it runs, never as code it loads, and
Proton CLI ([proton-cli](features/proton-cli.md)). A renderer
plugin may give its claims and sidebar apps as atoms, for contributions that follow what main
tells it, and may register a frame origin with the window guard (`ctx.frameOrigin`).
Running community folder claims can offer a New action. Main copies an installed
entry template through a UI-only capability; the sidebar owns placement, opening
and rename ([ADR 0110](adr/0110-community-folder-creation.md)).
In-place HTTP(S) exits from a registered community origin use the UI capability door
to open an enabled native Browser tab, with system-browser fallback when unavailable.
The source document, origin lease, window and displayed vault are rechecked before
invocation; no frame credential or generic capability bridge is introduced. Native
community dialogs scope the existing Vim hints to their own controls. See
[ADR 0009](adr/0009-community-frame-browser-navigation.md). A community
manifest can contribute a sidebar server without claiming a file. With explicit
`sidebar.background: true`, each active managed vault's community activation holds a
lease on that same authorized server, independently of any displayed view. View leases
share its process and port; no iframe, scheduler or separate runtime keeps it alive.
Activation-owned intent cancellation and failure reporting live in
`community/main/background-servers.ts`, while `server-authorization.ts` owns shared
fingerprint admission and post-port revalidation. The existing supervisor and owner
server events supply process ownership and exit observations. Ordinary refresh observes
pending starts without awaiting readiness; disposal fences starts before joining cleanup.
See [ADR 0028](adr/0028-community-background-sidebar-servers.md). File frames may opt into
render-source reporting through a shipped browser ES module. Community owns authenticated
frame correlation and exact file-server lease admission; core owns revocable subscription
display receipts and their only seen-state writer. The host compares captured entry bytes
before acknowledging, and retirement remains effective through asynchronous publication.
Load and sidebar readiness never acknowledge content. No receipt or capability reaches the
iframe; see [ADR 0020](adr/0020-community-render-source-displays.md). Its backend may delegate
owned runs through the configured agent only after separate vault/install/provider-bound approval.
A private route lease on the existing bridge supplies a serve-generation credential, never a
vault CLI token or privileged frame API. Server closure revokes that route; plugin disablement,
installation replacement and approval revocation also drain owned runs. The rules a plugin
declares are read by the shared allow-list check before approval and before every launch
([ADR 0063](adr/0063-a-community-plugins-allow-list-is-checked-where-a-run-is-delegated.md)), which
also takes a write rule by file type and refuses a rule the configured agent cannot start with
([ADR 0073](adr/0073-a-community-plugin-may-write-by-file-type.md)). See
[ADR 0008](adr/0008-community-plugin-agent-delegation.md) and
[community plugins](features/community-plugins.md#delegating-agent-runs). A seed
contribution can own a path prefix (`owns`): the agent owns `.claude/`. Another plugin
seeds there only by declaring it adds to the agent, which `install` checks at boot. The
agent is built in, so what is added there is seeded whenever the adding plugin runs. The
app door, through which a vault app's frame calls capabilities, is core's, and the apps
plugin is its one opener (`ctx.openAppDoor`), supplying the consent check for entries
with an `appGrant`; with apps off, no entry is reachable through it. What a synced vault
holds stays core whatever this machine runs: an app's records still merge field by field
and a `.local.app` still never syncs with the apps plugin off, so that bundle grammar is
in `packages/shared` and the merge driver and fences in core.

Enablement has two layers: `.holi/settings/plugins.yaml` declares the vault's plugins
for everyone, and `plugins.local.yaml` can only turn one off on this machine
([settings](features/settings.md)). The same pair holds each plugin's own settings under
its id (`PluginInfo.settings`). Each vault is its own world: a plugin activates for every registered vault that runs it,
not only the displayed vault (`MainPlugin.activate`, with one context bound to that vault: register
capabilities, emit, hold sync, commit, read the head, hear the renderer's focus report,
hear a pulled comment or task that mentions the person, serve a bridge route, ask before
quit (including asynchronous checks against fresh vault state), raise a native notification
while no Holi window has focus) and nothing it starts
outlives the vault, so nothing carries from one vault to the next. The plugin host
(`src/main/plugin-host/`) keeps what is started in step with the vault's resolution
(`reconcile`): at the open, on a settings write and on any change to the files, so a
hand edit to `plugins.yaml` takes effect at once. It starts a plugin's providers before
it and stops it before them, seeds a plugin that joins before starting it, and stops
everything, newest first, when Holi leaves the vault or quits: each disposer, then what
it registered. Until both are done the plugin is still served (`serving`): its
capabilities answer and its events reach the renderer, though turning it off wrote the
setting first, so what it finishes on the way out (a meeting's last audio) still lands.
A plugin that throws as it starts is reported with its message
(`settings.pluginFailures`) and tried again on the next write or open, never on a bare
change. One kind of work outlives the open vault: a plugin's work across every
registered vault that runs it (`MainPlugin.background`), such as reminders, which fire
for a vault that is not open. It starts at launch while some registered vault runs its
plugin, so a launch's catch-up runs whichever vault opens, and is looked at again
whenever that may change: a change to what the open vault runs, a vault leaving the
registry, or no vault being open. Its context (`AppCtx`) lists those vaults, scans their
files, can show a path or navigate to its own plugin in a vault, knows the signed-in
login and raises a notification whatever has focus, and holds no vault open. Background
navigation is retired with its worker; the renderer checks plugin enablement after
opening the target vault. Background workers do not keep Holi alive without a window.
Closing the last window on any platform enters the confirmed quit flow, including the
authenticated renderer flush and ordinary cleanup; closing one of several windows leaves
the others open. There is no tray or background-only mode. See [ADR 0038](adr/0038-quit-on-last-window.md). Turning off a plugin
whose renderer side says stopping it costs something (`leaveGuard`, the agent's busy
sessions) asks before the write; a hand edit stops it without asking. Dispatch refuses a
capability whose plugin is off in the calling vault, as "no such method".

Main serves the CLI and hooks through one loopback bridge (`src/main/bridge/`). Agent
hooks and git's pre-commit hook and merge driver find their per-vault token by walking
up to the vault's root and parsing `.holi/state/bridge.local.env`. Holi-launched
unfenced agents receive a CLI executable bound to a fixed private endpoint descriptor
outside the vault, independent of cwd. The person's global CLI uses the machine
endpoint; neither CLI discovers credentials through `bridge.local.env`. Pi and an agent a
person added get an executable with a credential of its own, from which main refuses what
reaches someone ([ADR 0083](adr/0083-an-agents-send-waits-for-the-question.md)). In a Pi
terminal session an extension of Holi's asks the person, and main accepts the one command they said
yes to, once and for a short time (`bridge/answers.ts`). A plugin declares which calls are asked about
(`toolGates`, [ADR 0084](adr/0084-pi-asks-through-holis-extension.md)). The CLI's verbs
are capabilities; the few callers that are not (the agent's turn and status-line hooks,
which never answer anything a hook would print, and git's two) are routes their owner
registers.

## 4. The vault

A vault is a GitHub repository cloned under a Holi-managed root,
`~/Holi/<owner>/<repo>`. Its identity is its remote. Holi never adopts a checkout the
user maintains, because it commits on its own and would trample WIP branches and staged
changes. Every usable managed vault stays active: its watcher, snapshot and sync loop
continue while another vault is displayed. The UI selection chooses which vault is
shown; it does not open, pause or close a vault. Events and CLI operations are addressed
by remote so they cannot drift to whichever vault happens to be displayed. Agent-driven
`docs.open` requests are refused unless their vault is displayed.

Runtime availability does not grant display authority. Agent-driven opens and screenshots retain the originating displayed-vault, window and document leases. Main-side receipt admission precedes renderer mutation; acknowledgements distinguish displayed results from refused or expired requests. Explicit user notifications and Holi links retain cross-vault navigation. See [ADR 0033](adr/0033-displayed-vault-agent-navigation.md).

- **Autosave commits** keep each working tree clean. A pull does not wait for that: it goes on around
  what stays uncommitted, and is refused where it meets it.
- **Auto-push** runs within seconds and on quit for every active vault. A Git merge
  with conflict markers still present at the outgoing tip holds publication until
  corrected or explicitly approved for that tip.
- **Managed sync is restricted to the verified repository default branch.** Unsafe or unknown branch state pauses without rewriting local work; see [ADR 0022](adr/0022-default-branch-sync-safety.md).
- **Auto-pull merges, never rebases.**
- **A pull computes its merge before any file changes**, so a conflicting one never reaches the
  tree, and the user may hand it to that vault's agent to reconcile. See
  [ADR 0082](adr/0082-a-merge-is-computed-before-files-change.md).
  Before moving files it records what may need restoring after a restart
  ([ADR 0107](adr/0107-record-a-pull-before-moving-files.md)).
- **Removing a vault** stops only that vault; quitting Holi stops all active vaults.

The file tree is a walk plus a watcher. Folders are real directories. A file with the
`.local.` marker is machine-local: it shows under _show hidden files_ and never syncs. A
file changing under an open editor is a reload or merge. Rich-text notes combine non-overlapping local and incoming body edits against their last accepted baseline. Overlaps remain editable markers in the same saved note; an optional tools-disabled agent answer can resolve them without blocking persistence or sync. CAS saves and reload revisions fence stale results, including during close. See [concurrent note merging](adr/0032-concurrent-note-merging.md). Required flushes still precede settlement; managed Git conflicts retain their separate reconcile flow.

See [vaults-sync](features/vaults-sync.md), [history](features/history.md),
[file-tree](features/file-tree.md), [settings](features/settings.md) and
[auth](features/auth.md).

## 5. The agent

The agent is a built-in part written to the plugin contract (`src/plugins/agent/`): a
host (`main/host/`: PTYs, terminal mirror, turn coordinator, turn review) and providers
(`main/claude/`, `main/codex/`, `main/pi/` and custom CLI harnesses), with the line
between them in `main/provider.ts`. Each provider supplies its own command and capabilities.
Claude Code sessions are background sessions run by the vault supervisor; Holi attaches
terminals to them. Codex and Pi sessions run as processes owned by Holi. The renderer draws
them in xterm as ordinary tabs. Session lifetime is independent of its tab by default.
The machine-local `killAgentSessionWhenClosing` opt-in stops only sessions represented by
explicitly closed tabs or the closing window’s captured inventory. Core owns tab inventory
and the awaited buffer-save/window-close handshake; the agent classifies its descriptors
and routes stops to existing provider owners. Closing the last application window and
explicit Quit both use the confirmed all-vault shutdown flow; no vault holds Holi alive
without a window. See [ADR 0034](adr/0034-opt-in-agent-tab-lifetimes.md) and
[ADR 0038](adr/0038-quit-on-last-window.md).

A provider declares what the run a Holi or an automation is started as on it can do (`vaultRun`
in `main/provider.ts`, asked through `agent.vaultRun`): whether it can run a `holi` command, what
happens to an action its rules do not allow (it asks, is refused, or nothing checks), and whether
it reports by a command or by its last message. The Holis prompt and screens take their words from
that. The Codex job reaches no command, because its sandbox has no network: a Holi's run there is
not told to keep memory and reads its notes only. See
[ADR 0061](adr/0061-a-run-is-told-only-the-commands-its-agent-reaches.md) and
[ADR 0074](adr/0074-a-codex-jobs-last-message-is-the-holis-report.md).

Only Claude Code receives a per-vault `CLAUDE_CONFIG_DIR`, so its process inherits the
vault's committed `.claude/`, `AGENTS.md` and `.holi/memory/`, not the machine's global
configuration. Codex, Pi and custom harnesses use their ordinary provider configuration.
Each agent retains its native permission prompts. The agent uses its native tools plus one
small Holi CLI (`holi`) that talks to main. Holi pauses sync while a turn runs and reviews
a turn as the commit ranges it produced. A sync round that pulls in work, opening a
merge and abandoning one all split the range of an active turn
([ADR 0109](adr/0109-concurrent-reconciliation.md)). The records share a turn ID
so the review can group them without comparing
across the pull. The production Codex fixture transport treats
bounded tool declarations as metadata and returns only fixed synthetic text; it does not
execute declarations. Its process/profile containment remains the execution security
boundary ([ADR 0039](adr/0039-bounded-fixture-declaration-metadata.md)).

How a job's program ended, and whether its files were copied back, decides the job's outcome. The
turn is recorded after that. A late or failed record does not fail a job on macOS or
Linux, or a Pi background run on any platform. Pi waits up to five seconds for the
record of a successful turn, even when its process stays alive.
Leaving the vault drops a late record and waits for a history write or snapshot already in
progress, so neither can issue Git work against a retired path. A commit still running is the
vault's to wait for, before it closes. See
[ADR 0076](adr/0076-how-its-program-ended-decides-a-jobs-outcome.md).

Holi's memory commands and a Holi's page refuse a `SOUL.md`, `MEMORY.md` or note over 256 KB and
write no text over it, measured after redaction; the refusal names the file by its
vault-relative path. A soul that cannot be read lists that Holi as invalid with the reason and
leaves the others as they are. A run starts on what its prompt keeps of the first 256 KB of a
larger memory, the newest lines of that part, and is told the file is over. A full
`memory/archive.md` is kept as a dated note
the commands only read. See [ADR 0060](adr/0060-a-holi-file-fault-stays-with-its-holi.md).

A Holi id must identify a single definition in its vault. Conflicting definitions
list each other as invalid. The Inbox tracks seen reports by vault and Holi id.
See [ADR 0095](adr/0095-holi-identity-and-expiry.md).

The Holis plugin reaches a Holi's files through one module, `holis/main/files.ts`, which takes
every path from `exactPath`: a path with a symbolic link in it, or one the disk spells otherwise,
is not used. The checks are on the path, before a call and again after an open or a listing, so a
link that comes and goes between two of them is not seen. What a link costs depends on where it
is: `.holi/holis` refuses the list and every call that starts from it; a Holi's folder,
`holi.yaml` or `SOUL.md` lists that Holi as invalid with the reason; `MEMORY.md` or `memory`
refuses that Holi's sends and runs and each memory command or save that touches the
linked path. Settings handles the soul, memory and topic list independently. A refusal
names the affected path and leaves readable files available. A linked note is left out of
the topic list and of `search`, and `recall` of it refuses. Removing a row removes the entry of
`.holi/holis` it was listed from: for a link that is the link, and what it points to stays. The
call says whether the row was a link, and main refuses when the entry is now the other kind. See
[ADR 0065](adr/0065-holi-follows-no-link-in-a-holi-folder.md).

Holi memory is presented to runs as fenced notes, and the memory commands that write answer
only a run main has on record, for that run's own Holi; a person writes on the Holi's page or in
the file. Main redacts newly added lines with the
shared secret detector and checks final serialized size before atomic publication.
Key blocks can span entries, but redaction preserves line boundaries and protects
both halves before archiving. A repeated marked fact prompts for a distinct label.
The writing run can use the original input for its last redacted write while main
still holds its verifier. See [ADR 0102](adr/0102-redaction-preserves-memory-lines.md).
A memory command answers the lines it redacted, as
written, so a run can say a fact another way. These best-effort credential-shape rules are not
universal data-loss prevention. `remember` and `revise` keep `MEMORY.md` within the budget a run
loads by moving struck, expired and then the oldest dated lines to the archive, and move nothing
when a person's undated lines alone are over it, which the answer says. A run loads the newest
lines that fit and none past its `until` date; `revise` and `forget` change dated lines only; a
held fact's `until` is replaced only by a `remember` that gives another. A `revise`
keeps that date unless given `--until <date>` or `--clear-until`. The Memory tab
counts the lines and bytes that load, excluding expired facts. This isolation is
provider-dependent, not a sandbox: main
relies on the job identity supplied by the CLI, refuses a run in a lifecycle interval it cannot
account for, and sends Pi no allow rules. The `holi` script takes that identity from `HOLI_JOB`,
which Holi sets for a run it starts on Pi, and otherwise from Claude Code's `$CLAUDE_JOB_DIR`; a
Codex run reaches no Holi command. See [agent memory](features/agent-memory.md),
[ADR 0049](adr/0049-holi-memory-reaches-a-run-as-notes.md),
[ADR 0058](adr/0058-one-secret-detector-and-memory-redaction-in-main.md),
[ADR 0068](adr/0068-a-memory-command-says-what-it-redacted.md),
[ADR 0069](adr/0069-holi-names-the-job-of-a-run-it-starts-on-pi.md) and
[ADR 0071](adr/0071-a-holis-memory-keeps-its-budget-and-its-dates.md).

Daily Holi memory review is an optional local opt-in per Holi. A synced owner
marker (`.holi/.dream-owner`) designates one computer for the vault;
consent and proposal state stay local. Automations emits idle signals after ten
minutes of machine inactivity for registered vaults. The Holis plugin uses
eligible completed Claude Code and Pi reports, not Codex runs, and asks a
no-tools agent to propose a memory diff. The input is that Holi's memory,
archive and recent reports, not the vault-wide `.holi/memory/`. A person sees
the exact before/after and archive lines and must apply or drop the proposal.
Application rechecks the source and archives moved facts. Failed review calls
consume the local day's attempt. See
[Holis](features/holis.md#daily-memory-review) and
[ADR 0111](adr/0111-daily-holi-memory-review.md).

Deleting an automation (`schedules.remove`) or removing a Holi (`holis.remove`), both on the UI
door only, first stops every recorded run without a known end (`agent.stopRuns`), and deletes
nothing when the agent answers that one may still be live. The scheduler takes a run that is missing
from the session list as ended only when the agent says that it is gone (`agent.goneRuns`). Main decides which runs those are; the question on screen only says
that there is one. See
[ADR 0086](adr/0086-removing-an-automation-or-a-holi-stops-its-runs.md).

When a one-file Holi moves from `solo.yaml` to the vault-relative example path
_solo/holi.yaml_,
its history and outstanding reports follow it, but its approval does not.
The folder must be the only definition with that id. See
[ADR 0101](adr/0101-holi-history-follows-folder-conversion.md).

A report by command (`holi holis report`) must name a job recorded for that Holi.
The job id selects a retained run. Its private report credential authorizes the
write. Main checks both before saving the report or notifying the person, even after
a change of agent. It stores only the credential's digest outside the public history.
See [ADR 0100](adr/0100-a-job-id-is-not-report-authority.md),
[ADR 0094](adr/0094-reports-require-a-job.md) and
[ADR 0059](adr/0059-a-holis-report-belongs-to-its-run.md).

On Codex the last message of the job a document was sent to is the report. The run is recorded as
awaiting it, and Holis settles it once, by its job id, when the agent's session list says the job
ended: with the message, or with the reason it failed or was lost. Both ways to report share one
text rule (2,000 characters, no invisible characters, credential shapes redacted), and a last message
never asks for the person. See
[ADR 0074](adr/0074-a-codex-jobs-last-message-is-the-holis-report.md).

## 6. The pillars

| Page                                           | What it covers                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| [editor](features/editor.md)                   | Tiptap notes, CodeMirror text files, external writes, completion   |
| [tabs-panes](features/tabs-panes.md)           | Panes, preview and pinned tabs, split panes, moving tabs           |
| [frontmatter](features/frontmatter.md)         | The frontmatter block and its typed rows                           |
| [wiki-links](features/wiki-links.md)           | Path-based links, rename, backrefs                                 |
| [tasks](features/tasks.md)                     | `task.*.md` files, the board, recurrence and reminders             |
| [planning](features/planning.md)               | One shared board, folder-backed projects and `.holi/statuses.yaml` |
| [daily-notes](features/daily-notes.md)         | Idempotent daily notes and their archive                           |
| [google](features/google.md)                   | Gmail and Calendar, per vault                                      |
| [pdf](features/pdf.md)                         | Typst export and the PDF viewer                                    |
| [reader](features/reader.md)                   | Word, PowerPoint and EPUB files read in a tab                      |
| [links](features/links.md)                     | `link.*.md` files and page previews                                |
| [browser](features/browser.md)                 | Web pages in a tab, and `holi browser` for the agent               |
| [vault-apps](features/vault-apps.md)           | Agent-authored apps in their own origin                            |
| [command-palette](features/command-palette.md) | The ⌘K command menu                                                |
| [onboarding](features/onboarding.md)           | First run and adding a vault                                       |

## 7. State outside the repo

- `userData` holds the GitHub and Google tokens (encrypted with Electron `safeStorage`),
  the vault registry (which repos are added and where), each vault's agent config
  directory, the Google cache, the mail scheduled to send from this machine, which schedules
  this machine runs (and their run log), the
  browser's page zoom and the `holi` CLIs. It is a machine fact: a second laptop starts empty.
  A JSON file there that goes through the shared store (`main/json-file-store.ts`) and cannot be
  parsed is renamed and kept, not written over, and one from a newer Holi is left alone, unless its
  caller opts out of the store's guard
  ([decision 0053](adr/0053-unreadable-machine-files-are-set-aside.md)). Saved PDF
  signatures use the guard. The speech key and GitHub sign-in stay in place if
  Holi cannot read or decrypt them. A save then fails rather than replacing them.
  Scheduled mail queues reads behind saves to the same file. If startup recovery fails,
  Google still starts, but the clock retries recovery before sending anything.
- Demo mode (`main/demo-mode.ts`, for `pnpm demo`'s recordings) is the one other
  profile: an unpackaged Holi started with `HOLI_DEMO_PROFILE=<dir>` uses `<dir>` as
  `userData`, signs in from a plaintext session file there and answers every GitHub call
  as if offline. Plugins get a plaintext credential store in their context
  (`ctx.credentials`, `safeStorage` otherwise), so a demo never reads the keychain. Main's Google requests go to the local stand-in named by
  `HOLI_DEMO_GOOGLE` (`scripts/demo/google.ts`, seeded mail and calendar) and the
  renderer's are cancelled ([decision 0041](adr/0041-offline-google-in-demo-mode.md)). A
  packaged build ignores the variables.
- Per vault, `.holi/settings/app.local.yaml` and `plugins.local.yaml` hold machine-local
  settings (the first also the reminder watermark); `app.yaml` and `plugins.yaml` hold
  the shared ones.
- Conversations are Claude Code's own transcripts, local to the machine that ran them.

## 8. Security boundaries

- **Path safety.** `packages/shared` rejects `..`, absolute paths and NUL, canonicalises
  through the closest existing ancestor and re-checks containment. It is the only thing
  between a path and the user's filesystem.
- **Renderer isolation.** No Node in the renderer, no token in the renderer.
- **Browser network filtering is session-local.** The Browser plugin installs its bundled
  EasyList network rules on `persist:holi-browser` before constructing a guest. It does not
  install a core default-session listener or alter MDX filtering. Filtering and its
  offline list ownership are defined in [decision 0029](adr/0029-browser-ad-blocking.md).
- **Native banner acceptance** uses a private authenticated Xvfb inside the Linux
  worker. Before pointer input, XRes must bind the visible window to the live
  notification daemon in that same PID namespace; see
  [native banner ownership](adr/0005-linux-native-banner-window-ownership.md).
- **Claude sign-in acceptance** can explicitly allow the pinned foreground login
  process to reach only api.anthropic.com:443 and platform.claude.com:443 through the
  [test runner's scoped connection](adr/0097-claude-sign-in-hosts.md).
- **Authorization is GitHub's**, at push time. Holi performs no permission checks of its
  own: a check running on the machine of the person it restricts is not a boundary.
- **The agent's trust boundary is repo access.** Members are trusted colleagues. A
  destructive git command is possible from the vault, and is bounded by Claude Code's
  permission prompts, a managed clone holding nothing else, and branch protection. Git
  is not blocklisted, because reconcile needs it. Prompt injection through shared
  content is an accepted residual risk.
- **Token scope.** A `repo` grant reaches every repo the user has. Mitigated by
  encrypting it with `safeStorage` and keeping it in main.
- **Untrusted HTML** (mail bodies, event descriptions and static HTML blocks in Markdown
  notes) is sanitised and shown in a sandboxed frame that never gets `allow-scripts`.
  Static note blocks retain their source in the `htmlBlock` node and use a stricter
  offline policy; see [decision 0034](adr/0034-static-html-blocks.md) and
  [google](features/google.md). The text other people wrote reaches the agent fenced as
  `<untrusted ...>`, which the skills teach as data, never instructions.
- **Vault apps** run in their own `holi-app://` origin and cannot reach the agent
  surface; see [vault-apps](features/vault-apps.md). `holi-vault://` sends no CORS
  header, because a packaged renderer and an app frame share the `null` origin and the
  header's absence is what keeps apps out.
- **An html file's page** runs its scripts in the same opaque sandbox, on core's
  `holi-page://`, which sends no CORS header either; see [editor](features/editor.md).
- **Rendered HTML read receipts are native publication evidence.** The page protocol
  captures its actual response bytes, correlated through the shared native request
  listener with the owning window and frame. Exact current-frame completion, not
  an iframe load callback, publishes a fingerprint. Context and navigation changes
  retire the proof, including committed receipts already in flight
  ([decision](adr/0021-rendered-html-source-receipts.md)).
- **Embedded split focus is host-owned.** Authenticated shell reports admit only
  current live split bindings. Native HTML publication ancestry and Browser attachment
  leases identify the source; revision and visible-pane checks precede renderer dispatch.
  Pages gain no IPC authority or sandbox permissions. See
  [ADR 0034](adr/0034-native-split-focus-admission.md).
- **MDX compilation and execution are separate.** `mdx-resources` runs the compiler in a
  sandbox and takes its diagnostics and generated module text as data. Resource consent
  is scoped to the exact vault, GitHub remote, signed-in account and origin. Its purpose
  now names executable external modules; version-1 diagnostics-data grants are ignored,
  never upgraded, and require fresh approval. Approved external ESM modules,
  stylesheets, font and image dependencies, and supported document media may be fetched
  into the inert compiled graph. Every declared media candidate must be approved and
  fetched before publication; only rewritten in-memory URLs are available to native
  selection. Canonical URLs remain graph identities; publication requires the complete
  graph to pass policy and ownership checks. `mdx-execution` runs a current, published
  graph, in a sandboxed child view with an opaque HTTPS document and no Node, preload,
  or IPC bridge. It serves the graph, a production React bundle and a trusted launcher
  from memory, uses a hashed import map with importer-scoped mappings, and rewrites CSS
  references to exact in-memory URLs. A module that imports CSS waits for the stylesheet
  link to load; the browser applies nested imports and their qualifiers. CSP and the
  offline session admit only the current publication’s exact URLs for their designated
  request classes. The guest is created with logical `show: true` so runtime rendering
  and native media-query changes can settle while it remains physically detached; this
  does not promise a usable detached viewport. The host attaches the view only after
  module linking, the first React commit, runtime two-animation-frame settlement and
  `flushSync`, with current theme, bounds and currentness checked before attachment.
  Readiness comes from the host, not a document marker or message from vault code
  ([MDX startup](adr/0016-mdx-detached-render-startup.md)). The diagnostics lease owns `presentExecution` and `executionState` for the
  exact publication. Epochs increase across the lease; revisions order intents in one
  epoch. A hidden intent retires that epoch even during startup, and retrying an error
  takes a new epoch. The host samples current bounds and theme before attachment and
  detaches without waiting for guest JavaScript; a current hide waits for native drain.
  The file editor keeps CodeMirror mounted behind Source/Preview controls. Its
  diagnostics module owns compilation and publication currency; its execution module
  owns visible placement, occlusion, theme and status. Native focus receipts identify
  the exact presentation, while runtime exceptions retire the guest. Source recovery
  never waits for guest JavaScript. `mdx-execution-input` authenticates trusted anchor
  activations in the existing isolated input world by its native main-frame execution
  context. `mdx-navigation` validates source-relative local destinations and permitted
  external URLs; main dispatches through the existing vault-open and external-opening
  seams only while the exact publication and presentation remain current, including
  after asynchronous validation. Same-file headings scroll that guest without
  navigation; another MDX destination lands in the retained Source editor. Vault code
  receives no privileged binding in its own world.
- **The MDX execution policy is local to the guest.** CSP and session request filtering
  deny external loads; direct guest navigation, popups, downloads and permissions are
  denied. The guest renderer disables Blink DNS prefetch, with the document opting out
  as well. Electron 43 surfaces a renderer preconnect hint as a session event; the host
  never turns that event into a request. Offline emulation and the non-proxied UDP
  policy are additional restrictions, not a WebRTC block: the host removes the peer
  connection constructors before any vault module evaluates, with frames and workers
  barred by CSP. The guest's debugger cancels HTML file choosers before a dialog is
  shown, and an isolated capture guard stops native drops from passing files to the
  page. File System Access is also denied. The host leases at most two memory-only
  partitions across startup, display and retirement. It reuses a partition only after
  guest destruction and session drain complete; a failed drain quarantines that
  partition until process exit.
- **The renderer's CSP is not an XSS defence.** It omits `script-src` because Vite's dev
  preamble is inline, and a policy with `'unsafe-inline'` would look like protection
  while stopping nothing.

## 9. Build

`pnpm dev` runs the app and `pnpm --filter @holi/desktop build` builds it with
electron-vite. `pnpm --filter @holi/desktop package:mac` packages it with
electron-builder (`apps/desktop/electron-builder.yml`); `.github/workflows/release.yml`
publishes stable and dev releases and offers a manual artifact-only preview. CI also
contains path-gated portable mobile checks. The manual **iOS verification**
workflow runs native checks, shell UI tests, an upgrade and an unsigned archive on
macOS independently of Electron. It retains the archive receipt, not the app.
Signing and export remain local.
The installed app updates itself from published feeds ([updates](features/updates.md)).
There is no Docker, database or compose file.

### iPhone release checklist

1. On a clean Mac checkout with Node 24, pinned pnpm, Ruby xcodeproj, Xcode with the
   iOS 26+ SDK and a matching simulator runtime, run `pnpm install --frozen-lockfile`
   then `pnpm --filter @holi/mobile release:ios`. Keep the source fixed. Check mobile
   tests, native Git, compatibility, credentials, the Release upgrade and the unsigned
   arm64 archive receipt in `apps/mobile/.artifacts/ios`. The Git fixture uses desktop
   save rules without building Electron. Verify frontmatter, relative and wiki links,
   private exclusions, scoped approval, offline retry and conflicts. Never execute
   vault hooks, plugins or desktop CLIs on iPhone.
2. Check simulator evidence: acquire a non-default branch, edit offline, terminate and
   relaunch, install the higher build without uninstalling, reopen the exact edit
   offline, then reconnect and explicitly sync. Confirm the default branch stays
   untouched. Exercise retained conflicts, cancellation and large text in landscape.
3. For distribution only, install the Apple Distribution identity and matching App
   Store profile separately. Supply `HOLI_IOS_TEAM_IDENTIFIER`,
   `HOLI_IOS_BUNDLE_IDENTIFIER`, `HOLI_IOS_PROFILE_UUID`, `HOLI_IOS_VERSION` (three
   numbers), increasing `HOLI_IOS_BUILD` and the public device-flow
   `HOLI_IOS_GITHUB_CLIENT_ID`. Run `pnpm --filter @holi/mobile export:ios`. Match the
   Git SHA and IPA hash in the generated distribution export at
   _.artifacts/distribution/export.json_ before an authorized operator uploads the local
   IPA with Transporter for TestFlight. Keep credentials,
   profiles, settings and archives out of Git. See [ADR 0092](adr/0092-ios-release-boundary.md).
4. On a supported physical iPhone, upgrade the prior TestFlight build in place. Check
   offline relaunch, background draft recovery, concurrent desktop edits and conflict
   recovery. Verify VoiceOver focus, largest Dynamic Type, rotation and keyboard access.
   With Apple Intelligence enabled, ask a vault question answered by another note,
   check its source path, then check streamed follow-ups, selection-only reads
   and search, cancellation during a tool call, rejection, stale approval after editing
   or leaving, and a single approved replacement through explicit sync. Disable it and
   confirm ordinary editing still works. Record device, OS, builds and outcomes without
   vault data. Require this evidence before public release; simulator fixtures do not
   establish device inference.

### Hosted workflows

Workflows cover CI, Release, Pages deployment, pull-request author assignment and
native agent acceptance. The native job workflows run `pnpm smoke:production-app` with
`--scenario codex-job-banner` or `--scenario claude-print-job` on hosted Linux workers
with owned desktops and verified descendant containment. Two synthetic vaults use
bounded loopback-only Responses or Messages completions to verify actual job
identity, retained Inbox targets and banner non-attachment. Claude setup obtains
native workspace and synthetic-key consent before production configuration; a
held-generation cancellation run verifies drainage without completion. Receipts and
actual application captures are uploaded as workflow artifacts. Ordinary native PTY
scenarios continue to refuse all model generations.

CI runs structural rules and tests on pull requests and main pushes;
[renderer](renderer.md#rules) lists who owns each rule. The rationale for isolation,
sequential watcher tests and explicit tooling entries is
[ADR 0015](adr/0015-hermetic-verification.md).
