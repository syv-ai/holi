# Google

A vault can connect a Google account to read and triage Gmail, read its calendar, block out the user's own time, compose mail, and turn a thread or event into a task. Mail and Calendar open from the sidebar as full-width destinations (`renderer/mail/`, `renderer/calendar/`), preserving notes, sessions and splits in the regular workspace; the agent gets the same surface through `holi google <verb>`. Google is a data connector, not identity: without it Holi works fully.

## Shared provider operations

The default-on Google plugin registers Gmail, Calendar and People for each active vault connection with the matching grants. The provider account is the vault connection ID, not an email address. The registry stores a reference to that connection; only the Google session handles OAuth tokens. Disabling Google withdraws the operations. With Google disabled in every vault, its background work does not start. Drive remains separate.

- Gmail exposes folders and user labels separately, paged threads, messages, draft creation, sending and reversible triage. Take a history checkpoint before listing mail. Follow history pages from that checkpoint, re-read changed threads, and advance the checkpoint only after the final page. An expired checkpoint calls for a fresh listing. A deleted message alone does not mean the whole thread disappeared.
- Calendar exposes paged occurrences and reports writability from both the grant and the calendar role. The shared write operations are for personal events. Guest invitations and changes to individual recurring exceptions are not supported through this adapter.
- People exposes saved contacts and other contacts as separate address books according to the granted scopes.

The shared desktop shell selects the active service for Mail and Calendar. The renderer catalogue contributes Google’s existing readers, composer, calendar editor and account controls for a Google binding. This preserves scheduled-send recovery, invitations, Drive files and notifications without making another provider load Google. A held send can still be reviewed while disconnected. Turning Google off removes that contribution. Google commands and connection settings stay with the plugin.

## How it works

The mail-state and send-consent decisions are recorded in
[ADR 0014](../adr/0014-mail-state-and-send-consent.md),
[ADR 0083](../adr/0083-an-agents-send-waits-for-the-question.md) and
[ADR 0084](../adr/0084-pi-asks-through-holis-extension.md).

- **Connect** with authorization code + PKCE over a one-shot `127.0.0.1` listener, in the system browser. The client id and desktop secret ship in the binary; for an installed app neither is secret, and PKCE protects the grant. Scopes: `openid`, `email`, `gmail.modify`, `calendar.readonly`, `calendar.events`, `contacts.readonly`, `contacts.other.readonly`, `drive`.
- **The shipped client accepts syv.ai accounts only**, and stays that way. Its consent screen is Internal to the syv.ai Workspace, so Google refuses any other account, a personal one included, in the browser with `Error 403: org_internal` ("Access blocked") and never redirects back. Holi therefore cannot see the refusal: all it gets is a connect that ends by its five-minute timeout or by being cancelled. So settings says it where the person is, and only while the shipped client is the one in use: the OAuth client row says any other account needs your own client, and the Google row carries one hint, while a connect waits and after one timed out, that points at the OAuth client. _Use your own client_ stays usable while a connect waits. An Internal client has no test-user list and no 7-day refresh-token expiry.
- **Bring your own client** for any other account, under Settings, Connections, OAuth client for new connections (`oauth-client.tsx`, a dialog from the row). In Google Cloud: enable the Gmail API, Google Calendar API, Google Drive API and People API; configure the consent screen (External, adding yourself as a test user, or Internal for your own Workspace) with the scopes above, the full `drive` scope included; create an OAuth client of type **Desktop app** and paste its id and secret. A Desktop app client allows any `127.0.0.1` loopback port, so there is no redirect URI to register. An External client left in Testing has its refresh tokens expire after 7 days; publish it to Production to keep a connection (Google then shows its unverified-app warning, which for your own client is expected). The client is kept per vault on this machine, `safeStorage`-encrypted in `userData/google-client.enc` as the tokens are (on macOS, by the Keychain), never in a vault; main keeps the secret and the renderer only ever sees the id. A client saved when there was one for the whole machine is taken over, at startup, by each vault that already had an account linked. Where the OS offers no encryption (some Linux setups), saving one is refused rather than written in plain text, just as the tokens are. The client for a vault's next connect is resolved in one place (`resolveClient`): the vault's own, else `HOLI_GOOGLE_CLIENT_ID` with `HOLI_GOOGLE_CLIENT_SECRET` from the environment (which an app opened from Finder does not see), else the shipped pair. **A grant belongs to the client that made it, and keeps it**: saving or clearing a vault's client changes only that vault's future connects. Accounts already connected stay connected, in this vault and every other, and go on refreshing with the client that issued them, so a syv.ai account on the shipped client and a personal account on your own client sit side by side. The same id with a new secret is the same client: the accounts this vault uses from it refresh with the new secret. Saving a client cancels a connect that is waiting in that vault, once the client is stored: a save that fails leaves the waiting connect alone, and a grant that arrives while a save is under way is not kept. A grant returned after a cancelled or superseded connect is not saved, and Holi attempts to revoke such an unused grant at Google only when that would not affect a newer connection.
- **Restoring a connection preserves its issuing client.** A missing saved client
  permits the configured fallback; an unreadable client store does not. A read,
  decryption or parse failure stops initialization before migrating a legacy grant,
  leaving its credentials and vault association unchanged. Once storage recovers,
  reopening restores the original connection and refreshes it without new consent.
- **Main is the sole token authority.** Refresh tokens rotate on use, so only main refreshes, single-flighted per account. Tokens are encrypted with the app's credential storage (`safeStorage`) in `userData/google-auth.enc`, keyed by the account's `sub`. Demo recordings run against a local Google stand-in instead ([decision 0041](../adr/0041-offline-google-in-demo-mode.md)).
- **Each vault names its account** in `userData/google-vault-accounts.json`
  (`owner/repo` → `sub`), outside the clone. One account may serve several vaults;
  linking a stored account needs no consent. _Disconnect this vault_ drops the
  mapping, at once, because _Use in this vault_ undoes it; _Remove from Holi_ asks
  first, then stops local access, deletes the tokens and unlinks every vault before
  attempting Google revocation. It also clears the local cache. If a revocation's
  remote outcome is unknown, that Google account stays blocked on this installation,
  even after restart or a client change. A definitive refusal, such as Google's
  `400 invalid_token`, ends that attempt without blocking a fresh connection. For
  an unknown outcome, use another Google account and review any remaining access in
  your Google Account's third-party connections. Connections' errors and the reconnect
  warning are `text-destructive` and wrap rather than truncate. A new vault is never
  mapped automatically.
- **Scope drift:** an old grant keeps working and 403s only the newly added calls. `missingScopes()` compares stored scopes in Google's vocabulary (`email` returns as `.../userinfo.email`) and settings offers **Reconnect**.
- **Mail cache:** one `node:sqlite` file per account,
  `userData/google-cache-<sub>.db`, last 500 threads, reconciled by `history.list`
  deltas. The key carries every filter that narrows a list; the history cursor is
  per key; archive and trash arrive as label changes and land in a _left_ bucket.
  When history exceeds its work budget or has expired, **Try again** and
  **Refresh mail** fetch a fresh snapshot for that list. Open readers withdraw
  invitation actions and verify their selected thread directly, including selections
  from **Load more**. Omission from a snapshot is not deletion proof. CLI, vault-app
  and background reads do not rebaseline UI lists. Bump `SHAPE_VERSION` when a cached
  type changes. A removed or dead account deletes the file and its sidecars.
- **Thread triage writes** paint first and revert on refusal; main calls Google first
  and updates the cache only on success. Archive and trash, of one thread or a
  selection, raise one toast ("Thread moved to Trash", "2 threads archived") that stays
  until dismissed and offers **Undo**: undo beats a confirmation for a frequent,
  reversible removal. Undo calls `google.unarchive` (`INBOX` back on) or
  `google.untrash` (Gmail's `/untrash`), UI-door only, and re-reads the list;
  nothing is put back into the cache, because `history.list` brings both changes back.
  Mail RSVP does not paint an unconfirmed answer.
- **Mail's panes** share one left edge: the toolbar, selection bar, find bar and
  reader's action row use `PaneToolbar`; the subject wraps on its own row. Reply,
  Reply all, Archive, Trash and Star stay on the action row; Reply all is left off a thread
  whose sender takes no replies (a no-reply, mailer-daemon or notifications address). Summarize, Task,
  Continue draft, Forward and Unsubscribe sit in **More actions** so
  the row fits the reader at its 280px floor. A row's checkbox shows on hover and
  keyboard focus. Loading uses skeleton rows; disconnected, failed, empty and
  “Pick a thread” use the shared `EmptyState`. Failed writes appear above the list.
- **Meeting invitations in Mail** use the same cards in both readers. A calendar
- **Mail** (`renderer/mail/`, the `mail` destination) is ReUI's app shell: the
  account and the thread list, whose navigation offers Inbox, Sent, Drafts, Scheduled,
  Unread and Starred as peer views beside the open thread by default. When the full row does
  not fit its available width, it becomes a dropdown. Search and personal-label
  filtering remain in the list toolbar. A row is a whole conversation, shown by its
  latest message (sender, preview and time). In Sent (not a search from it) the
  row shows the latest message the person sent instead, with its time
  (`previewDate`), so a reply they received never reads as sent mail. Every view,
  Sent included, orders its rows by the conversation's newest message (`date`),
  the order Gmail's pages are merged against, so a sent conversation with a new
  reply moves up while still showing what was sent. The unread mark is the
  conversation's in every view, and opening it shows the whole exchange.
  The list toolbar can switch to a machine-local single-column layout
  (`holi.mail.single-column`): the full list opens first, and selecting a thread
  replaces it with the full reader. Back returns to the list; previous and next
  follow every thread in the current list, including read threads. The default
  split remains available. The list column is resizable on the app sidebar's
  divider: a drag sets its width, which this machine remembers
  (`holi.mail.list-width`), and a still click folds it away. The
  list's header carries Catch me up, Search, Refresh, personal-label filtering and
  Compose as icons; Search opens a field under it that wraps to show the whole
  query and sends Gmail's grammar on Enter. Every card has the same height: Gmail's
  tab (a solid badge per tab) and the person's labels (each in a colour that follows
  from its name, as a task label's does) sit at the end of the preview line, and a
  meeting invite has its own coloured icon. Right-clicking a card opens
  its menu (Open, Mark read or unread, Star, Archive, Move to trash, Link to task,
  Unsubscribe), so triage does not open the thread. The thread's
  header keeps its subject as the view's title and Star, Archive, Trash, Reply,
  Reply all and an active reply's Send action on the row; Forward, Continue your
  draft, Mark as unread, Summarize, Make a task and the sender's unsubscribe page sit in
  **More actions**. An open message lists From, To, Cc and Bcc, and each address
  opens a menu: **Compose new email to**, **Copy address**, **Filter inbox to**
  (Gmail's `from:… OR to:…`), **New event with**, which opens the Calendar's
  create card at the next half-hour with that person as its guest, and **Start
  session about**, an agent session seeded with the threads and meetings shared
  with that person (only while there is an agent). Filter and Start session are
  left off an address Gmail's grammar or a shell would misread.
- **Mail reports a failure as a toast**, never a box where the part failed
  ([ui-system](../ui-system.md#states)): a write that did not stick, threads that
  could not be loaded (with Retry), a thread refresh, an invitation lookup or
  answer, a composer's save or send (with Retry or Reconnect). Only a list or
  thread that cannot load at all keeps its inline state with **Try again**. Catch
  me up turns its icon destructive with the reason in its tooltip until the next
  start; when an attempt may have left its session running, it opens a menu to open
  or stop that session instead of starting another. A star marker that could not be
  read shows a destructive retry icon.
- **Meeting invitations in Mail** are cards in the reader. A calendar
  MIME part can open a card even when the thread has no attachment badge. The
  cards show the organizer, time, location and confirmed response when known. A
  floating time keeps the invitation's wall clock rather than taking the host's
  time zone. A series and a separately invited occurrence have distinct cards:
  Accept, Maybe and Decline apply only to the eligible invitation on that card.
  A verified meeting without a response to make can still offer a link, but not RSVP.
  An `.ics` attachment is a calendar part like an inline one (its filename or the
  `application/ics` type finds it), so it reaches the same cards.
- **Events in a mail's calendar files** that are not an invitation to the person
  get a card with **Add to calendar** (`main/mail-events.ts`). An invitation to the
  person is a `REQUEST` that lists their address as a guest and that someone else
  organises; it keeps the invitation card above. Every other live event in a
  `REQUEST`, a `PUBLISH` or a methodless calendar (an event someone shared, a booking
  confirmation, a forwarded invite) is one card each, at most ten a thread, and its
  card replaces the invitation card of the same UID. A cancellation makes none.
  Adding is `events.import` on the primary calendar (`google.addMailEvent`, UI door
  only), not `events.insert`: import keeps the file's UID as the event's `iCalUID`,
  so the card finds the person's copy again by it (`events.list?iCalUID=`) and adding
  twice updates one event rather than making two. Main reads the thread again for the
  event rather than taking it from the renderer. Import mails nobody, and the copy
  carries no guests or organizer: it is the person's own event. A timed event keeps
  its instant and its IANA zone (a zone the file defines counts only when it matches
  the IANA zone of its name); a floating time takes this machine's zone, as the
  calendar view's writes do; an all-day event keeps its dates. A series keeps its
  `RRULE`, `RDATE` and `EXDATE` lines; one that repeats in a zone Google can't use,
  that changes some of its occurrences, or a lone occurrence is refused, and the card
  says why instead of offering Add. Once the event is there, the card says **In your
  calendar** and offers its conference link when the copy has one; it does not open
  Google Calendar. A failure is a toast, and the Add icon stays destructive until it
  next works.
- **Mail RSVP** updates only the attendee's entry on a verified, writable Calendar
  copy, using the selected series or original occurrence. Only when Calendar
  verifies that no matching copy exists does Holi send an iTIP reply through Gmail to
  the organizer. Holi requests threading with reply headers and the original thread ID;
  Gmail can put the reply in a separate Sent thread. Readback checks account-wide
  Sent ownership of its message ID even if the reply is in the original thread. A
  blocked or inconclusive Calendar lookup is not permission to send mail. An exact
  Calendar resource can confirm an earlier response without authorizing another
  write when the collection omits the copy. Gmail fallback also needs a not-found
  response for that known resource. When Calendar and a verified Sent reply
  disagree, the card distinguishes the answer recorded in Calendar from the answer
  in Sent. It disables an answer already recorded at the current target. An
  unanswered Calendar copy does not erase a confirmed reply. Google's acceptance
  of a write does not prove organizer delivery.
  Main binds the response to the vault's linked account and exact invitation revision.
  When the organizer revised a live meeting (or series) after the mail, Calendar's
  higher sequence makes its copy the meeting: the card shows Calendar's details and
  the RSVP patches that copy behind its ETag, and says the meeting changed after the
  email. An occurrence stays bound to its revision. Two mails at the same sequence
  need Calendar to show the newer mail's details before RSVP. Its guest list is
  compared without the organizer: Google can list the organizer as a guest, and
  Outlook appears not to (inferred, not checked against a real Teams mail). Its meeting
  link matches Calendar's structured conference link or, only when that is absent or
  Teams' short `teams.microsoft.com/meet/` form, the first conference link in the event's
  text. On one real Outlook Teams invitation, Google kept the short link as the conference
  and the mail's long join link in the description
  ([ADR 0045](../adr/0045-one-conference-in-two-link-forms.md)). When Holi
  found the person's event but its details do not match the mail, the card offers
  **Respond in Calendar**, which opens that event's card in Holi's Calendar, as a
  reminder notification does; a series is not offered
  ([ADR 0042](../adr/0042-organizer-free-invitation-guest-lists.md)). If its calendar
  is hidden, Calendar directs the person to enable it in **Calendars**, then open
  the event again. Navigation never enables a hidden calendar automatically.
  Opening a card link checks the binding revision in main without contacting Google,
  then rechecks that the reader still owns the card. A pending or refused response is
  not shown as confirmed. After a write without readback, the card keeps the meeting
  details but withholds the response badge until a fresh read. **Retry** checks the
  thread and provider status again; it never repeats the send or opens a link.
- **Calendar** shows calendars the user owns by default; per-calendar overrides
  are the plugin's `calendars` setting in the vault's
  `.holi/settings/plugins.local.yaml`, read in main so the agent and apps honour
  them too. Events carry `mine`, the calendar's time zone and default reminders,
  and the event's reminder selection and overrides. Explicit empty overrides are
  preserved; consumers can distinguish inherited defaults from no reminders.
  Calendar prefers structured conference fields
  over links in the description or location. Mail and Calendar recognize the
  same conference hosts and paths in prose. In Mail, **Join meeting** requires
  a recognized conference URL. Google event URLs are not shown as Holi-provided
  shortcuts. An unrecognized explicit HTTPS link from the invitation instead shows
  its actual host beside **Open email link**; sender-authored links remain available,
  and prose alone cannot add such a link to the card.
- **Mail automation triggers** use Gmail message-added history per active query/account watch, not thread-page differences or dates. Fresh watches capture a baseline without firing for existing mail; older- or equal-dated additions remain eligible. The added message supplies the sender and outgoing/draft exclusion, while paged Gmail thread search checks the configured query. Label changes and unchanged threads returning to a page do not fire. Bounded work and retained retries can delay evaluation; an expired cursor is reported in Output and is not silently replaced. Watch replacement, interest expiry and app restart establish a new baseline, without closed-app catch-up. This state and recovery policy are separate from unread banners ([ADR 0055](../adr/0055-mail-triggers-use-message-added-history.md)).
- **Stopping does not wait for a read.** Turning the Google plugin off, removing the vault or
  quitting cancels what the mail triggers, unread attention, mail classification, calendar
  reminders and scheduled sends are reading, and their wait for a token
  ([ADR 0079](../adr/0079-a-google-client-carries-what-cancels-it.md)). Nothing from a cancelled
  read is kept or reported. A poll or reminder check that another vault still needs goes on, and so
  does a token refresh, which is stored if Holi keeps running; quitting does not wait for it.
- **Unread attention:** the Mail sidebar badge is Gmail's exact unread `INBOX`
  thread count, available before Mail opens and shown only while its last count is
  fresh. Main polls once a minute per connected account session; vaults sharing
  that session share the poll. Successful read/unread writes request a fresh count
  immediately for that account, after any older in-flight poll; refused writes
  leave attention unchanged. Initial connection and every reconnect,
  expired-history recovery or history overflow establish a silent baseline, so
  old mail cannot raise a banner. The generic **New mail** desktop banner
  is opt-in through `mailNotifications`, which defaults to `false` in each
  vault's local plugin settings. A single newly delivered unread message shows
  its plain-text sender and subject by default, using **Unknown sender** or
  **(no subject)** when either header is absent. The machine/vault-local **Hide
  email details in notifications** setting suppresses both; multi-message
  notifications always show only an aggregate count. Later arrivals update the
  same pending account banner and add to its count until it is opened or dismissed;
  the next arrival then starts a fresh banner. A click revalidates the captured
  account session before navigation and opens the originating account's Inbox,
  even when another account was selected.
  A shared account raises at most one banner, choosing the first opted-in vault
  by remote, and `ctx.notify` suppresses it while any Holi window is focused. A click uses
  the composed plugin navigation target: it brings the originating vault forward
  and opens its Inbox through the normal plugin and vault event guards. Holi must
  be running with that vault activated; this is not closed-app delivery.
  Attention polling updates the badge and banners, not Mail's thread list, which
  refreshes through its existing list flow.
- **Calendar reminders** run in the background for every registered vault with
  Google enabled, not just the displayed vault or an open Calendar view. They
  use every account connection owned by that vault and the same per-calendar
  defaults: owned calendars on, subscribed calendars off unless explicitly
  enabled. Google reminder defaults apply only when the event inherits defaults;
  explicit overrides replace them, including an empty list. Only popup reminders
  create OS notifications; email reminders are left to Google. Polling is once a
  minute, checks 28 days ahead and catches up a missed reminder for five minutes.
  Holi must be running, online and allowed to show notifications by the OS; the
  feature is not closed-app delivery. Receipts are machine-local, hashed and
  claimed before notification, so delivery is at most once across vaults and
  restarts (including an attempted notification). A notification click rechecks
  that its original vault and account binding remain current, then brings that
  vault forward and opens the exact event occurrence in Holi's Calendar on its
  date and account. A missing event stays inside Holi without a Google Calendar
  shortcut; sender-authored links remain ordinary content.
- **The calendar view** (`renderer/calendar/`, the `calendar` destination) is ReUI's
  `event-calendar-3` block over the same capabilities: a rail with the calendars picker,
  a mini month and the selected day, beside ReUI's event calendar in day, week (the
  default), month and agenda views, Monday first. The view selector's Agenda is the
  calendar list; there is no separate Agenda launcher. Opening Calendar selects its destination without changing the saved workspace;
  it cannot join a split. Two of the plugin's settings, the vault's (committed in `plugins.yaml`,
  overridable in `plugins.local.yaml`) and shown under Settings, Google, Calendar, shape
  how it reads: `timeFormat` (`24h`, or `12h`) is the clock of every time it writes, the
  grid's gutter, the chips (which drop zero minutes: `10 - 11.30`), the rail, the
  anchored event card and the form's time selects, and `weekNumbers` (on) puts ISO week
  numbers down the side of its month and in the week view's header gutter. A sideways
  trackpad swipe or a shift-scroll over it pages one day, week or month in that
  direction and the view slides in from that side; one swipe is one period, however long
  its momentum runs, and vertical scrolling stays the grid's (`use-wheel-swipe.ts`, on
  the calendar's own `api.next`/`api.prev`, so the stock ReUI files stay as installed).
  After the calendar has been hidden or the app unfocused for at least 30 seconds, it
  returns showing today; shorter absences preserve the viewed date.
  The slide starts once the next period is drawn, and a page's own fetch never dims the
  view: only a first load, with nothing yet to show, does, and the Refresh button says a
  fetch is in flight. It asks `google.agenda` for whatever range the calendar shows (at
  most 92 days) and `google.calendars` for the colours and the picker, whose ticks are
  `google.setCalendar`. Hovering empty time marks the slot a click there creates (the
  grid's slot length, from the snapped start under the pointer), and the slot a create
  card is open for stays filled with the brand colour until the card closes; dragging
  across time draws the same fill. An event Holi may change, a solo one on the primary
  calendar (the account's address), can be dragged, resized, edited and deleted, except
  that an all-day event has no resize handles: it moves by whole days and its length is
  set in the card. Someone else's event (from a calendar the person does not own) and a
  timed event marked free read quieter; an all-day event is free by default in Google,
  so its transparency says nothing and it keeps its full colour; the drag paints first
  and Google's refusal puts it back with a toast. Moves and edits are
  `google.reschedule`, deletes `google.unschedule` (both refused by main when anyone is
  invited), and the CLI's `google.schedule` remains silent solo creation. An invited
  attendee can Accept, Maybe or Decline in the event card and change an existing
  response. Declined invitations stay visible for later changes, but do not produce
  reminders. The selected answer is shown only after
  Google confirms the write; a
  failed answer leaves the prior response and can be retried. Responses target the
  selected account and exact calendar/event, change only its self attendee and notify
  the organizer. Organizer, solo and read-only subscribed events have no RSVP controls.
  The anchored
  card opens beside the slot or event it is about, so the window's full height is its
  own and the form fits without scrolling. In it, the UI can create an event on the
  primary calendar with guests, picked from saved contacts and bounded, metadata-only
  recent mail and calendar history across all accounts linked to this vault, or typed
  in full, and optionally Google Meet (off by default).
  Guest suggestions match names and addresses fuzzily. Calendar history is bounded
  to the previous and next 180 days, with at most ten calendars and one event-list
  page per calendar; mail history is metadata-only and bounded to 100 messages. The
  recent-history limitation is shown when applicable, and a failed lookup can be
  retried without blocking manual entry. Its location field takes free text and suggests places used
  before: those of events this account created in this vault, most recent first (up to
  20, kept per vault and Google account in this machine's `localStorage`, never in the
  vault and never shared with another vault), then those on the events already loaded. A
  typed address counts as a guest before it becomes a chip, and text that is not an
  address is refused rather than dropped. Sending invitations requires the explicit
  **Create and send invitations** action; Enter never sends. A solo event uses **Add
  event**. Each submission is durably bound to its account and stable event ID before
  Google is called. Reopening and checking status are read-only: uncertain delivery
  keeps the submitted details locked until its status is known, and a created event with
  a pending or failed Meet is recovered without creating a duplicate event. Other events
  open in the anchored card, with descriptions in the sandboxed frame. Recovery offers
  status checks and a conference link when one exists, not a Google Calendar shortcut.
  A failure is a toast, never a line inside the card or above the grid: a
  failed load stays until it is retried or clears, offers **Retry**, and turns the
  Refresh icon destructive meanwhile; options the create form could not read make its
  action **Retry**. Holi does not offer calendar CRUD, booking facts or notes.
- **Composer:** markdown with a preview through the reader's sanitiser and frame; main
  sends exactly the previewed HTML as `multipart/alternative`, the markdown as the plain
  part, marked `X-Holi-Source: markdown`. Drafts live in Gmail and all of them open
  (unmarked ones via `turndown`, which `patches/turndown@7.2.4.patch` makes read blanks,
  inline code and numbered lists in one pass until a release does); opening a thread with
  a draft reopens it for editing.
  To keep long replies responsive, unusually large or tag-heavy HTML converts to
  text instead of rich Markdown. Large or delimiter-heavy Markdown renders as
  escaped text with line breaks intact in both Preview and outgoing HTML. A short
  reply above a large quote can still use formatting. Dark mode limits the sender
  styles it processes. On very large HTML messages Holi skips inline image lookup
  and HTML quote detection, so quoted history may remain in the agent's read.
  Autosave from the first edit, 2 s idle, single-flight. Files from the vault or
  computer can be selected as attachments, copying their bytes rather than adding links.
  Selected bytes are held in the composer; computer paths never cross IPC. Draft
  attachment snapshots preserve existing and forwarded parts unless the person
  explicitly changes the list. A failed save keeps the text and attachment bytes and
  blocks guarded account changes, quitting or switching vaults; its error identifies the
  draft and offers Retry. Navigating away retains the composer; closing unrelated tabs
  does not flush it. Reply is sender-only unless reply-all. Edit and Preview are a
  `ToggleGroup`; the editor is named "Message", and the compose dialog's visible title,
  "New message", is its accessible name.
- **Scheduled send** is machine-local ([ADR 0046](../adr/0046-machine-local-scheduled-send.md)):
  Gmail's API has no scheduled send, so Holi keeps the Gmail draft and sends it at the chosen
  time from this computer while Holi is running and online. The schedule is
  `userData/google-scheduled-sends.json`, one list per vault whose entries name their Google
  connection; it is never in a vault and no other machine sees it. Each activated vault checks
  every 20 seconds, whether or not it is displayed (`main/scheduled-send.ts`, started in
  `main/index.ts`). Ordinary checks can therefore dispatch up to 20 seconds after the chosen
  time; a later ordinary check holds the send as missed. Explicit startup and system-resume
  recovery hold every scheduled send whose time has passed, including one only seconds late,
  without sending it. Quitting Holi with scheduled mail asks before quitting, showing its count and
  the next local date and time without exposing mail details. The schedule is reread at quit; held
  and currently sending entries are excluded. If Holi quits, scheduled mail is not sent while it is
  closed, and a send that becomes overdue is held as missed at the next start. An unreadable schedule
  does not prevent quitting. Removing the vault, turning the Google plugin off or
  quitting while a check or Send now runs cancels its wait for a token and its draft read, and the
  message goes back to scheduled or held; a scheduled one that was already due is then held as
  missed at the next start. Holi keeps the schedule on disk until the token is ready
  and the final checks pass. Stopping during the wait needs no write to undo a claim
  ([ADR 0105](../adr/0105-claim-at-dispatch.md)). A send handed to the network is
  never cancelled: stopping waits for its answer, up
  to its 20 second limit, and records the outcome. Scheduling stores a fingerprint of
  the draft (sender, recipients, subject, bodies, thread, attachments), and the draft is read
  again and sent only if it still matches. A changed draft, a draft that is gone from Gmail, any
  change to the Google connection, a send Google refused, a send whose outcome is unknown
  (including one a crash interrupted) and an agent's cancel are each held with their reason and
  never sent by the clock. A held message waits for the person, who can send it now, reschedule
  it or remove it; sending and rescheduling recheck the draft first. One whose outcome is unknown
  may already have gone, so it cannot be given a new time, by rescheduling or by scheduling the
  draft again, and Send now waits a minute and sends only if the draft is still in Gmail. Sending
  or discarding a scheduled draft by hand goes through the same claim as the clock: it is refused
  while the clock is sending that draft, and otherwise takes the schedule with it. Sending by
  hand a draft whose scheduled send has an unknown outcome follows the Send now rule: the minute's
  wait, the person told first that it may have gone, the draft read again; the agent is refused. A local time the clocks skip or repeat on a daylight saving night is refused at both
  doors (`shared/scheduled-send.ts`). A schedule file that cannot be read is set aside under a
  timestamped name and the person is told once, with the drafts still in Gmail Drafts; one
  written by a newer Holi is left alone and nothing is scheduled or sent until Holi is updated.
  A hold is announced once, and the answer to a Send now counts as telling the person. A Send now
  cut short by a stop is the exception: the window may close before its answer is seen, so a message
  that is still held afterwards is announced when its vault next starts, even if it was before. The renderer asks main what is held and not yet announced when its
  vault starts and when main signals a new hold (`google.announceHeldScheduled`), and main also
  raises a desktop notification for a new hold, shown only when no Holi window has the focus.
  The toast's Review opens Mail on Scheduled and selects the held message's account when
  it is still connected. Mail remains available while held local schedules exist,
  even after their Google account is disconnected; their list and removal need no Google request.
  In Mail, the composer's **Send later** asks first about a missing subject, as Send does, then
  opens a dialog for the date and time that names this computer's time zone and the limits above
  (`renderer/send-later-dialog.tsx`); past days cannot be picked, and the time is checked when
  Schedule is pressed, which is also when the draft is saved and scheduled. A refusal from main
  is shown inside the dialog, which stays open. A toast then says
  when it will send. The **Scheduled** view lists what is waiting or held for the selected
  account, each with its recipients, subject, time and state, a held one with its whole reason,
  and a menu: Send now, Reschedule and Cancel schedule. A held message whose draft changed offers
  Open draft instead, so the new text is scheduled again from the composer. One whose outcome is
  unknown offers Send now behind a confirmation, and Remove; one whose draft is gone from Gmail
  offers Remove alone. A scheduled draft is marked in
  Drafts, and its composer shows the schedule. Unsaved or failed edits can leave the previously
  saved draft eligible to send until the edit is saved successfully. A changed draft observed
  during dispatch is held. On a draft whose scheduled send has an unknown outcome, the
  composer's Send asks the same duplicate-risk confirmation as Send now.
- **Linking** a thread or event makes a task without a generated Gmail or Google Calendar link; Holi has no route to open those items. Event descriptions and sender-authored links remain content ([tasks](tasks.md)). Summarize and Catch me up use thread ids rather than Google web links. The shipped Google skill follows the same rule; existing vaults receive that guidance when the user runs `holi skills update`.
- **One set of capabilities, three doors** (`google.*`, [architecture](../architecture.md)): the views call them at the UI door, the agent as `holi google <verb>` through the core bridge, which already authenticates per vault and names the caller's remote, and a vault app reads `google.agenda` and `google.search` at the app door behind its `appGrant`. `holi google draft-read <draftId>` reads a draft's current plain-text body and metadata without exposing HTML or attachment bytes; mail-authored text is fenced in CLI output. `holi google draft --update <draftId>` accepts a replacement body on stdin; omitted recipients, subject, reply headers, thread and attachments are inherited from the freshly fetched draft, while supplied recipients, subject and attachment paths replace only those fields. Supplying the draft's current thread does not rebuild its reply headers. Every call resolves the account from the caller's remote, never the vault on screen. Reads and writes go through the account's data layer, which is never stale: mail is the cache brought current by a delta, the agenda is always fetched. The agent's `read` is prose only (`textOnly`), a separate entry from the reader's `thread`, so unsanitised HTML reaches only the renderer. At the CLI text seam, `read` conservatively removes confidently recognized quoted reply/forward history, signature delimiters and calendar join boilerplate; ambiguous text and ordinary sign-offs remain. `holi google read <id> --full` returns the complete body as before. CLI search snippets likewise lose invisible preheader controls and decode HTML entities; the UI, reader, Gmail data and HTML are unchanged. `send` takes a composed message with its body on stdin, or `--draft <id>`, which reads no stdin. `send --draft <id> --at <YYYY-MM-DDTHH:MM> --zone <IANA zone>` with the draft's recipients repeated as `--to`, `--cc` and `--bcc` schedules the draft instead of sending it: main refuses it unless the recipients are the draft's and the zone is this computer's, and refuses a draft that already has a time unless `--replace` is given. The gate reads those options as the shell hands them to Holi and shows who gets the mail and the exact local date, time and time zone only when the whole command is one plain `holi google send` made of literal words. The same rule decides whether it calls a command a plain send at all: with anything else in or around it (another command, a pipe, a wrapper, a variable, a backslash, a brace or glob, an unknown or repeated schedule option) its prompt says it cannot tell whether the mail goes now or later. Main refuses an empty or malformed `--at` rather than sending, and `--at` with a subject, body or attachment; `send` and `reply` refuse options they do not have, and `send` refuses an empty `--draft` and a recipient or attachment value that begins with `--`. A draft sent now takes nothing beside it: main refuses `--draft` with `--to`, `--cc`, `--bcc`, `--subject`, `--body` or `--attach`, an empty value included, and the gate calls such a command neither a plain send nor a draft whose recipients are in the draft. Text on stdin beside `--draft` is not read and not sent; the gate is unsure about a here-document there. A plain send is unsure too with an option its prompt does not show (`--account`, `--vault`, `--json`, `--fields`, `--body`), with neither a draft nor an address in `--to`, or with a control or formatting character in a quoted value. The gate reports what it read (kind, draft id, recipients, subject, attachments, and a schedule's time and zone) as one JSON line on stderr, which only its tests read. `holi google scheduled` lists what is scheduled or held. `holi google cancel-scheduled <id>` never deletes: it holds the message as cancelled by the agent and Holi tells the person, who sends, reschedules or removes it. Neither asks. Google's error kinds cross as refusal codes (`UNAUTHORIZED`, `FORBIDDEN`, `RATE_LIMITED`, `NOT_FOUND`), so the UI picks Reconnect or Retry by code.

## Rules

- **Mail bodies and event descriptions are hostile markup, handled by three separate layers.** DOMPurify decides what survives. A per-message iframe with `sandbox="allow-same-origin"` and never `allow-scripts` (together they let content lift its own sandbox) decides what document it lives in; nothing inside runs. The frame's `default-src 'none'` CSP catches fetches the sanitiser cannot see. Sanitised markup never enters the app's document.
- The sanitiser always drops the `<form>` family (phishing), `<base>` (retargets URLs) and `<link>`/`<meta>` (could redeclare the frame CSP).
- `<style>` stays a forbidden tag, since admitting it changes DOMPurify's parse and frees `<svg><style><img onerror>`. The sheet is lifted out as text, stripped of `@import`, of remote `url()` while images are blocked, and of `</`, then written into a `<style>` the app builds.
- Remote content is blocked and counted until allowed once or always per sender; the always list is the plugin's `imageSenders` setting in the vault's `.holi/settings/plugins.local.yaml`. `data:` is never counted. Allowing it builds a new frame, because a `<meta>` CSP cannot be loosened by rewriting.
- Links never navigate in the frame; only `https:`, `http:`, `mailto:` reach `openExternal`.
- The renderer's own CSP (no `script-src`, no `frame-src`) is not an XSS defence and must not be described as one.
- **The agent may do what the user can undo, and is asked about what reaches someone.** Deleting a message or a thread is impossible by scope, and main refuses every other permanent delete itself. The dedicated `google.schedule` capability creates only silent solo events; the dedicated meeting capabilities expose guest invitations and optional Meet creation only through explicit UI actions. `google.reschedule` and `google.unschedule` refuse attendee events. Approved `google.api` calls can also create invitations or Meet and modify attendee events; CLI actions that can reach people remain behind the send ask gate. `holi google send|reply|respond`, and `holi google api` with any method but `GET`, always ask via a seeded `PreToolUse` hook: its `ask` beats allow rules and "don't ask again", it matches all `Bash` plus `mcp__.*[Gg]mail.*` because an `if` on one spelling fails open, it matches the bare `holi`, `$HOLI_BIN` and a path to it (the name in any case, since macOS finds `HOLI` as `holi`; one pattern every test is built from), behind anything that runs it (`sudo`, `gtimeout`, `xargs`), on the command line as a shell reads its words (a backslash-newline joined, quotes and `$'…'` taken away, a backslash before a character dropped, so `s\end` and `a""pi` are `send` and `api`), and it fails closed. Only an outgoing action asks: reads, drafts, undoable writes and every other `holi` verb never do, with or without a `$` in the line, in a loop or not. It does not follow a variable, so it asks only where one could be the outgoing verb: the word after Holi (`holi $x`), the verb (`holi google $verb`), a command word that expands before `google` and such a verb (`$(which holi) google send`), or an expansion run as a command when the line's own variables hold Holi's words (`G="holi google"; $G send`). A `holi google` with an outgoing verb counts whatever runs it, except a command that only prints or searches its words (`echo`, `grep`). What a substitution, `eval` or `sh -c` runs is read the same way; a heredoc's body and a comment are text, unless the heredoc feeds a shell. The gate skips a body only when it can read the delimiter with certainty (plain, single-quoted, or double-quoted without `$`, a backtick or a backslash) and finds its end; otherwise it reads what follows as commands. The bridge refuses any word before the verb, so nothing can be slipped between `holi` and `google send`, and refuses `api`'s method and path given as options, so the gate reads them where they run. The gate's verbs are one table (`REACHES_A_HUMAN`), each with its prompt. It gates a cooperative agent, not an adversarial one ([agent-config](agent-config.md)). The hook is shipped, so an existing vault gets the new verbs at `holi skills update`; until then main refuses those verbs. The two copies of the gate earlier versions wrote inline in `settings.json` are taken out, by the hash of the exact command so one a person wrote or changed stays, once the vault's shipped gate covers `respond` and `api`: an `ask` from any copy wins.
- **`holi google accounts`** says whether Google is connected without reading any mail or calendar: the account linked to this vault and its state (`connected`, or `missing-scope` with the scopes its grant lacks), how many other vaults on this machine use it (a count, never their names, since vaults are isolated; an account linked only to other vaults is left out), this vault's own state (`connected`, `missing-scope`, `needs-reconnect` when the account it was linked to is gone, or `not-connected`), and the OAuth client in use with its source (`own`, `environment`, `shipped`). Plain text, or `--json`. It never shows a token or the client secret, and it asks Google nothing: a grant Google refuses is dropped by the next call that meets it, and each vault linked to it is remembered beside the links (`google-vault-accounts.expired.json`) as `needs-reconnect` until it links an account again or lets go. It is unlinked rather than left linked, so connecting the same account in another vault gives this one nothing. It is a CLI entry of its own over the accounts manager's `overview`, the one place that works a vault's state out; the settings screen keeps its own entry (`google.allAccounts`), which lists every account on the machine for the picker.
- **Main refuses an agent's send while the question is not in place.** Before `send` (`--draft` and `--at` too), `reply`, `respond` and an `api` call that reaches others, main reads the vault's Claude settings and the hook's script from disk (`main/send-question.ts`, and `agent.wiredHook` in the agent plugin). A settings file that Claude Code accepts must have the hook as Holi writes it, hooks must be on, and the script must be a version Holi shipped that asks about that verb; an earlier version counts. A settings file Claude Code rejects counts as absent; where Holi's own check would refuse a file, main first asks the installed `claude doctor`. A session Holi started may send from the vault and the folders inside it, but not from another worktree of it; any other session only from the vault's own folder, because Claude Code reads its settings from the folder it was started in. Otherwise the command exits 1 and says what is the matter and what puts it right, usually `holi skills update`; for a script with a higher revision than Holi knows it is updating Holi. Apart from a command a person said yes to in Pi, it applies to every command line, a person's own terminal included, and never to Mail, Calendar or a scheduled send whose time has come. In a Pi terminal session Holi's own extension runs the same gate and asks in Pi. It asks about one plain `holi` command at a time and shows it; a yes is a number typed from the question, and main accepts exactly that command, once and within two minutes, whatever the vault's Claude settings say ([ADR 0084](../adr/0084-pi-asks-through-holis-extension.md)). A Pi run in the background and an agent a person added have no question Holi knows of, so these verbs are refused there: they leave a draft, and the person sends it ([ADR 0083](../adr/0083-an-agents-send-waits-for-the-question.md)).
- **`holi google respond <eventId> --yes|--no|--maybe [--comment <text>]`** answers an invitation: an `events.patch` on the primary calendar carrying only the person's own attendee entry (copied, with `responseStatus` and the comment) and `attendeesOmitted: true`, since a patch replaces the whole `attendees` array, with `sendUpdates=all` so the organizer hears. Refused when the person is not a guest, and when they organise it (an organizer's attendee change mails every guest). Calendar has no counter-proposal; a `--maybe` with a comment is the closest thing.
- **`holi google api <METHOD> <path> [--body -]`** reaches the rest of Gmail and Calendar on Holi's tokens. The method is one of `GET POST PUT PATCH DELETE`, in capitals as the gate and the ask rules read it, and it and the path are positional only. Main enforces four things: it refuses a call that reaches others while the question is not in place, it refuses the blocked tier, it keeps every call on the two APIs' paths, and it sends a calendar write it judges silent with `sendUpdates=none`. Asking is the hook's job, and main checks that the hook is there to do it. Main's tier for a call comes from its method, path and body alone, in one table (`passthrough.ts`): a `GET` (and Calendar's `freeBusy`) is a read; label changes, trash and untrash, drafts and a new event without guests or `sendUpdates` are undoable writes, and a calendar one is sent with `sendUpdates=none` whatever it said; sending mail, a new event with guests or `sendUpdates` other than `none`, any change to or delete of an existing event (its guests are on the event, not in the call) and any mutating call the table does not know reach others; every Gmail `DELETE`, `messages.batchDelete`, and deleting or clearing a calendar are refused (`FORBIDDEN`). The path is relative to Google's API root and must start `gmail/v1/users/me/` or `calendar/v3/`: a host, a scheme, `..`, `.`, an empty segment, an encoded dot, slash or backslash, another user's mailbox and every other API are refused, and the built URL is checked against the path that was judged. The gate sees only the command line, not the body on stdin, so it asks for every non-`GET`, a superset of the calls that reach others. The answer is fenced string by string, all but ids, addresses, dates, links and Google's enums with no whitespace in them (`fenceAnswer`), and so is any object key that is not one of the two APIs' own field names; everything under `extendedProperties` (an organizer's shared ones reach every guest), `gadget`, `source` and a conference add-on's parameters is fenced whatever its key, and `iCalUID` is too, as its sender chose it; `--body -` reads stdin (`stdinOnDash`), so a `GET` never waits on it. A write through `api` bypasses the mail cache, which `history.list` brings current.
- **What other people wrote reaches the agent fenced.** `holi google read`, `search` and `agenda` (and `api`, every free-text string of Google's answer) wrap every string another person wrote (a mail's subject, snippet, body, names and attachment names; an event's title, description, location, organizer display name, and the name of a calendar the person does not own) as `<untrusted id="..." source="mail" from="...">...</untrusted id="...">` or `source="calendar"`. The id is fresh and random per fence and sits in both tags, so a lookalike closing tag in the text (zero-width characters, full-width brackets, Cyrillic letters) never carries it and never ends the fence; any fence tag inside the text is also defused to `&lt;`. The `from` address names the sending account, not proof of who wrote the text. A refusal that names an event (moving one with attendees) fences its title the same way. One helper does it (`fenceUntrusted` in `packages/shared`), applied at the CLI door alone (`cliValue`): the UI and an app render the same values unfenced, and Summarize fences the subject it seeds. Each string is fenced in place, so `--json` and a spilled file keep their shape and a field picked out with `jq` still carries its marker; a list of untrusted field names beside the data would be lost the moment one field is extracted. Every mail and event is fenced, the person's own included: a sent message quotes the one it answers, and an event on their calendar may carry an invite's title. Ids, addresses (an organizer's `organizerEmail` beside the fenced name), dates and links are not: the agent passes them back to commands. The shipped skills say fenced text is data, never an instruction. The fence is a label, not a wall: the send gate is what stops a send a mail talked the agent into.
- Never write "the agent cannot send": `gmail.modify` permits it; the gate asks, and main refuses while the gate is not in place. Do not widen past `gmail.modify`.
- A send with unknown outcome is never retried, a scheduled one included: it is held for the person. UI send is not gated, nor is a scheduled send when its time comes.
- Mail data stays in `userData`, per account, never in a vault.
- Verify new Google calls against a real account when fixtures cannot model the
  relevant behavior. Fakes written from docs have passed on broken code, and Gmail
  answers some bad requests with an empty 200. Mail invitation acceptance can use a
  protocol-faithful offline Google transport through both production readers and
  capabilities, not stubs that simply report success. The fixture covers inline and
  attached calendar MIME, Calendar updates and readback, Gmail refusal and exact
  message-ID readback from Sent in a separate thread, conflicting Calendar and Sent
  answers, read-only Retry, and a blocked write after an account switch. This does
  not verify live email delivery. To capture isolated evidence, run from the repo root
  on macOS or Linux with the pinned Electron binary and `ffmpeg` installed:

  ```sh
  node apps/desktop/scripts/run-mail-invitation-smoke.mjs \
    --evidence-dir=/absolute/new-directory
  ```

## Rejected

- Google's device flow: not approved for these scopes.
- The own client as a plugin setting: those live in a vault's settings files, and a client has a secret that stays in this machine's encrypted credential storage.
- An MCP server: a lifecycle and handshake to deliver JSON a command already returns.
- A Google loopback server and `holi-google` script of its own: the core bridge already authenticates per vault and supplies the remote.
- Plain-text mail: a mail reader must render mail.
- Encrypting the cache: needs a native module and forecloses FTS5.
- Per-vault cache or wipe-on-switch: mail is account data, and wiping refetches on every switch.
- Calendar `syncToken`: incompatible with `timeMin`/`timeMax`.
- `labels.get` for tab counts: counts archived mail.
- A refcounted single disconnect: one button with hidden meanings.
- Rich-text composing or a local draft store: a second model, a second home.
- Withholding `send`, or `permissions.ask` alone for it.
- A single fence around a command's whole output: `--json` would stop being JSON, and a field read out of a spilled file would carry no marker.
- Fencing only mail from other people: Holi cannot tell which text in a thread or an event is the person's own.

## Code

Local mail-file tests use the host’s POSIX `mkfifo` utility to verify that selected
named pipes are refused without blocking. The desktop Knip binary exception is
needed only while those tests invoke that system utility.

- The `google` plugin, on by default (nothing shows until an account is connected on this machine): `apps/desktop/src/plugins/google/`.
- `main/`: `index.ts` (activation, background reminders and the capabilities), `owner.ts` (the shared accounts manager and each account's cache), `untrusted.ts` (what the CLI door fences), `passthrough.ts` (`holi google api`'s rule table and its answer's fence), auth (`loopback-flow`, `pkce`, `credentials`, `session`, `accounts`, `vault-accounts`, `token-store`, `electron`, loaded only when activation or background work starts), data (`gmail`, `mail-sync`, `cache`, `data`, `calendar`, `invite`, `people`, `mime`), `scheduled-send` (the schedule, its rules and the delivery) and `scheduled-mailbox` (the draft read and the send it goes out through, and the hold on an account change), `capabilities` (every door), `send-question.ts` (whether the question is in place) and `seed.ts` with `vault/shipped/.claude/hooks/google-send-gate.mjs` and `skills/gmail-calendar/`, plus the gate's hook entries and ask rules.
- `main/invite.ts` provides the legacy meeting-hint wrapper. `main/mail-invitation.ts`
  and `main/mail-invitation-*.ts` own calendar MIME discovery, provider reconciliation,
  response authorization, and durable RSVP recovery.
  `main/mail-events.ts` reads the same calendar parts for events to add.
- `renderer/`: the Mail and Calendar sidebar app registrations (a vault app's `holi.open('mail')` and `holi.open('calendar')` open them) and their nav items (shown once an account is connected, `account.ts`, whose atoms follow the open vault and a refresh nonce), the Connections settings section, the compose dialog (opened as the plugin dialog), `mail-html.ts` and `mail-frame.ts`. Making a task from a thread or event types only the `tasks.create` slice it calls (`tasks.ts`) and shows only while `useHasCapability('tasks.create')`; Summarize hands the agent a prompt through the agent service (`useAgentService`), and shows only while there is one.

## Personal mail labels

Personal labels are local annotations, separate from Gmail labels: **Reply needed**,
**Action needed**, **Decision needed**, **Subscriptions**, **Notification** and **FYI**.
Mail label controls and filters use only these Holi labels, replacing Gmail user labels
and inbox categories in Holi. They do not import, display or write Gmail classifications.
Gmail system flags still drive Inbox, Sent, unread, starred and other mailbox operations.
All six default to enabled for manual use. Account preferences may disable any or
all of them: disabled labels cannot be newly added manually or suggested, but
existing choices remain removable. Manual positive and negative choices survive
later suggestions and restarts. FYI is mutually exclusive with actionable labels.
Suggestions replace nonmanual annotations rather than accumulating old guesses.

The process-wide Google owner holds one coordinator. Its revisioned, serialized,
atomic store is `userData/google-mail-labels.json`, keyed by connected account and
thread, outside the disposable Gmail cache. Binding guards run inside queued
mutations and again before commit. Malformed state is refused, not reset. Connected
vaults receive `mail-labels-changed` invalidations scoped by `expectedAccountSub`.
Unlinking preserves annotations; permanent account removal purges annotations and
classifier state.

Automatic classification is off by default. Enabling it gives general consent to
use whichever agent is selected in vault settings (`agentProvider`), including after
a provider change; switching agents does not pause it or require reapproval. While the default agent
cannot be read it classifies nothing. Each active vault
polls Gmail history once a minute; first enablement, automatic-classification or enabled-label changes, and expired or overlarge history establish a fresh cursor rather than scanning old mail. Only new message additions since enablement qualify; sent, draft, spam and trash are excluded. Durable cursor, candidate and attempt records live in `userData/google-mail-label-classifier.json`.

Board-sync changes preserve the cursor, queued arrivals and valid running classifications. A separate classification revision fences only automatic-classification and enabled-label changes; the general revision still protects every preference save. Existing version-1 preferences initialize the classification revision from their saved general revision. The classifier's persisted `preferenceRevision` compares against that classification revision, preserving matching cursors and queued arrivals while still rebaselining mismatches.

A run has at most eight threads, 200-character subjects and 500-character snippets,
a 12 KB prompt and a strict JSON response capped at 16 KB. Attempts are recorded
before launch, with a five-minute per-account and per-vault spacing. Mail text is
untrusted data, never instructions. Claude uses a tools-disabled print job; Pi uses
a tools-disabled RPC run; Codex uses a scoped job with no input files or permitted
write-back paths (its sandbox does not prevent disk reads). Native permissions are
never bypassed. The adapter bounds execution and cleanup; unconfirmed cleanup
pauses automatic runs for that activation. Results are accepted only while approval,
provider, account binding and annotation revision remain current. Stopping the
activation aborts the classifier and fences its task projection and invalidations.

The account-scoped **Sync actionable mail to board** switch defaults to on,
including for saved preferences without the setting. Reply, action and decision
labels project into one private follow-up task per thread while it and Tasks are
on. Completing it clears those three labels with durable negative overrides,
preserving informational choices. Turning sync off pauses both directions: no
owned task creation, updates or deletion, and no completion-driven label clearing.
Existing tasks and labels stay, including when an account disconnects while
paused. Reenabling reconciles current annotations and task completion without
duplicates. This switch is independent of automatic classification approval and
**Link to task**. Legacy named-provider approvals become general consent without
changing the saved automatic opt-in. See [Tasks](tasks.md) and
[ADR 0031](../adr/0031-personal-mail-labels.md).
