# Radar

Radar is one ranked list of a person's work that keeps itself. It reads the places work already
leaves a trace (pull requests and reviews, Dash tasks, branches, calendar invites, task files,
open checkboxes, mail, Discord, meetings and the person's conversations with coding agents), makes them into items, ranks them, and drops each
item again when its source says it is done. Nobody keeps it by hand: the one thing it asks a
person to write is what someone asked them in person, which no source can see.

On top of the list sits a focus harness: a plan for the day, focus blocks with a check-in when
they end, who waits on whom, and where the week's time went per project. Radar suggests and
explains; the person decides. Nothing in it picks what to work on, starts a block or ends one by
itself.

It is a plugin (`src/plugins/radar/`), off by default, because it reads a person's GitHub, mail,
Discord and Dash. It requires the agent (triage and the connected-tools run are agent sessions)
and tasks (a new task and the tasks source are task files). Everything it keeps is the
person's own and stays on their machine, so a vault's members each run their own.

## Three rules

- **Derived, not maintained.** Each sweep of a source replaces everything that source said
  before, so an item goes when its source stops reporting it: a pull request merged, a mail
  answered, a Dash task no longer waiting. What the person says (done, snoozed, dropped,
  pinned) is a thin layer on top, keyed by the item and the version of it they saw, so something
  new happening there brings a done item back.
- **Visible health.** Every source says when it last read, and why not. A source that has missed
  three sweeps reads as stale; the status tray then shows a warning instead of the next thing, so a
  quiet Radar is never a broken one. A source that is not set up here (no Dash, Google not
  connected) is off, never stale. What triage read and found asking nothing is listed for a week
  under Set aside, so nothing it discards is invisible.
- **Small surface.** Now holds at most three, Next seven; Later and Set aside are counted and
  opened on demand.

## Sources

Each is a collector in `main/collectors/` with one shape: a sweep that says everything open now,
given what it said last time and where it left off (`types.ts`). Each runs on its own clock and on
vault open; a failed sweep keeps what the source said last and records why.

| Source        | How                                                                                                                                                                                                                                          | Goes when                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| GitHub        | One GraphQL request with the token Holi signed in with: my open pull requests with CI, review and merge state; reviews requested of me; issues assigned to me                                                                                | Merged, closed, reviewed                                 |
| Dash          | `dashctl tasks list` (JSON). Waiting, error and needs-trust are stopped work; working is waiting on an agent; idle is in flight. Off with no `dashctl`. Dash's own prompt asks once to let an outside caller in                              | Archived, or out of that state                           |
| Branches      | Claude Code writes each session's folder and branch into its transcript under `~/.claude/projects/`, whatever ran it (a terminal, the desktop app, Dash). A branch worked on in the last three days, with commits its remote's default lacks | A pull request or Dash task stands for it, or it is gone |
| Calendar      | `google.agenda`: invites not answered, the next meeting I am in, and the past week's meetings for the week's time                                                                                                                            | Answered, or past                                        |
| Mail          | `google.search` with the person's query: each thread whose last message is not mine, for triage; a thread where I wrote last two days ago or more is a follow-up on the person it went to                                                    | Answered, archived, or no longer matching                |
| Tasks         | The snapshot's task files: every open private task, a shared one that names me, or names nobody and is due within a week or marked high. One tagged `waiting` ("Waiting on Anna: the numbers") is a follow-up                                | Completed                                                |
| Notes         | Open checkboxes (`openCheckboxes`, `packages/shared`) in notes changed in the last month, meetings' folders left out                                                                                                                         | Ticked (Done ticks it)                                   |
| Meetings      | Each meeting of the last two weeks whose minutes are final, as one message for triage: its whole minutes (decisions, action points, open questions, discussion) and the mic's lines                                                          | Done                                                     |
| Discord       | A bot in the person's server: mentions of them, and the bot's direct messages (a coworker handing something over, or a message the person forwarded)                                                                                         | They wrote in that channel after a mention; else Done    |
| Connected     | A Claude Code run with the person's MCP config (AgentBase's server, say), once an hour                                                                                                                                                       | The run stops reporting it                               |
| Conversations | Claude Code transcripts under `~/.claude/projects/` (a terminal, the desktop app, Dash), read once quiet, live through a `Stop` hook (Conversations below)                                                                                   | Its next step is none, or it has not moved for two weeks |

Google is read through the Google plugin's own capabilities (`ctx.call`), so Radar holds no
Google token and reads only the calendars switched on there. Mail is swept every five minutes and
also as soon as the mailbox moves (`main/mail-watch.ts`): every minute Radar asks where its history
stands (`google.mailCursor`, one cheap read, since Gmail tells a desktop app nothing by itself) and
sweeps mail when it moved, so a mail received, or one sent from Holi, the Mail app or a phone,
shows on its item (answered, a new ask, a case's log) within a minute. Holi's own agent sessions keep their
transcripts in a config folder per vault, so notes work never shows as a branch.

### Discord

Discord lets no program read a person's own messages, so Radar reads through a bot the person
makes and adds to their server, with its token kept encrypted on this machine (Settings, Discord).
The bot needs the Message Content intent. While Holi runs it holds a gateway connection, so a
message arrives at once; after Holi was closed, a sweep reads back through the channels named in
settings and the bot's direct messages from where it left off. The bot always has a direct-message
channel with the person (it opens one), which is how forwards are read back. A direct message
between two people never reaches a bot: Forward is the way.

### Connected tools

Holi's agent sessions see neither `~/.claude` nor claude.ai's connectors, so a tool such as
AgentBase is named in settings: an MCP config file, as `claude --mcp-config` takes it, and the
permission rules that let the run use its tools unattended (`mcp__agentbase`). Once an hour a
background session reads them, answers with `holi radar report`, and is stopped
(`shared/report.ts`). A server that signs in with OAuth needs that sign-in done once in the
vault's own agent first.

### Conversations

Where work stands is mostly said in the person's own conversations with coding agents: the agent's
last answer says what is left and for whom ("it's up on :3005, test it", "the admin's access is what
you wait on"), and no other source sees that. A Dash task's state says only that it stopped.

Each transcript under `~/.claude/projects/` is read from where it was last read
(`main/conversations.ts`), once it has been still for a minute and a half, so a burst of turns is one
reading: the person's typed prompts, the agent's text and Claude Code's compaction summary, never a
tool's output, the newest 12,000 characters at most. A Claude Code background session
(`shared/progress.ts`), on the triage model, reads up to four conversations with what it said of
each before, and answers with `holi radar progress`, the one command it may run: what the work is, its
next step and whose it is (mine, somebody else's, or nobody's once finished), what I wait on others
for, and what got done and decided. The conversation is fenced as untrusted text and the run has no
other tools, as triage. A run that answers nothing shows as the source failing, and what was read
before stands.

The step and the waits are the conversation's own work only. A conversation that reads a meeting,
sums up what a customer owes or builds the tool that tracks such things talks about other work,
which its own source already lists: the reader takes none of it, so the same wait does not show
twice, once from where it came and once from the conversation that mentioned it.

A reading lands on the board as one piece of work on one branch is one item: on the item its branch
already is (a pull request first, then a Dash task, then the branch), whose reason becomes "Next:
<step>" and which, when the step is mine, is my work stopped (tier 4 of Ranking); its version
changes with each new step, so the case it is in is read again. A Dash task Radar started for an
item carries its conversation to that item. A conversation on no such branch, or on a default branch such as `main`, which many pieces of work share, is an item of its own;
what it says I wait on is a follow-up on that person, and each may say what it comes after: another
of them, or the next step (After).

One piece of work often runs over several conversations: a pull request closed in one is opened
again as a new one in the next, on another branch or in another worktree. So the run also gets,
beside each conversation, the other readings of the same repository (the same folder, with none)
from the last two weeks, at most six, and those read in the same run, and says which are this same
piece of work (`same`): the same pull request, feature or deliverable, never merely the same
repository. The older of two then went on in the newer (`Progress.into`): it makes no signal any
more, so its step stops feeding the item it was on, and its own card and follow-ups close at once
(`wentOnCloses`, through `Radar.overtaken`) into the item the newer one is on, with "Went on in a
later conversation" and its date and topic as the reason. They are under Closed this week, where
Restore brings them back, and the newer item's sheet lists them under Earlier in this work. When the
older conversation moves again, its new reading stands on its own until a run says otherwise.

A reading with no next step says the work is finished. When it is the newest reading on a Dash
task's branch and no agent is at work on the task or waiting for the person there (Dash says idle
or stopped), Radar suggests closing the task (`finishedCloses`), beside the curator's suggestions
and with the reading's date and what got done as its reason. It is made from the readings with no
agent run, so it shows as soon as the reading lands; yes archives the task in Dash as Done does,
and no is remembered by the task's version, as any suggestion's.

**Live**: Settings, Conversations installs one `Stop` hook into the person's own
`~/.claude/settings.json` (`main/heard-hook.ts`), keeping everything else in the file, and Remove
takes out only that entry. It fires after every turn of every session that reads those settings,
whatever started it, and only copies Claude Code's input (the session and its transcript path) into
a file in `userData/radar-heard/`: no network, no output, always exit 0. Radar watches that folder,
so a card changes about a minute and a half after a conversation goes quiet. The notes are a trigger,
not a record: every five minutes the source also reads any transcript that grew, so without the
hook, or with Holi closed, nothing is lost, only later. Holi's own agent sessions keep their
transcripts in a folder of their own and are not read.

## Triage

Mail, Discord messages and meetings are text a person wrote; triage reads them and says what each
asks of me, by when, who waits and roughly how long, or why it asks nothing. It is a Claude Code
background session (`main/triage.ts`) given up to eight messages, each fenced as untrusted text,
that answers with `holi radar verdict`, the one command it is allowed. The file tools, the web and
subagents are denied, so a hostile mail can at worst mis-sort itself, and the answer is checked
field by field (`shared/triage.ts`). `radar.verdict` answers only the session Radar started.

A meeting gives more than a mail: triage lists each change it asked of my work, the feedback
and bugs said in the discussion as well as the action points, one item each, up to twelve, and an
open question that holds the work up as an item to settle it.

Triage also lists what a message says somebody will do for me ("I'll send the numbers Friday"):
each is a follow-up on that person.

A mail is given as the end of its thread (`threadText`, `main/collectors/google.ts`): the person's
own last message, marked as sent, then each message since, every one in its own words without the
history it quotes (Outlook's rule and header block, "On … wrote:", "Den … skrev:", `>` lines), the
newest kept whole when the thread runs long. Triage lists only what was asked after the person
last wrote, so a reply that brings a new question does not bring back the ones already answered.
How a thread is read is a number on its signal (`read`): when that changes, each thread is read
again once, at the version it had, so what the person closed stays closed.

Triage fills in fields; it never decides the order. A message waits as unread until triage has
read its version; a message a run leaves unanswered while it reads others counts a try, and after
three, or two hours unread, the message shows as an item anyway ("Triage could not read it"), so a
triage that never runs hides nothing. A run that reads nothing at all (Claude Code signed out, most
often) charges no message: triage says so in the source strip and starts no run by itself for half
an hour. The strip's "N not read" badge, or `holi radar retriage`, gives every message it gave up
on fresh tries and reads now. A message's text
is kept only until triage has read it. Triage runs on Claude Code only (its answer comes back
through `holi`), with the model in settings (`haiku` by default); on another agent it says so in
the source strip.

## Ranking

`shared/rank.ts`, a rule a person can read, each item carrying its reason:

1. Pinned.
2. Overdue or due within a day, or urgent.
3. Somebody is held up until I act (a review, an invite, a question in a mail).
4. My own work has stopped and needs me (CI failing, changes requested, a Dash agent waiting,
   approved and ready to merge, a conversation whose next step is mine).
5. Work in flight with no next step yet (a branch with no pull request).
6. The rest.

Within a tier: earliest due, then priority, then whoever has waited longest; but in the rest
(tier 6) fresh asks come before stale leftovers, the newest first, and an item there with no due
date that nothing has touched for fourteen days is marked `stale`, so Radar can offer to tidy
it up. Now takes the first three from tiers 1 to 4, leaving for Next what is longer than the time
before the next meeting. What I wait on others for (CI running, a review requested of someone
else, a Dash agent working) is its own band, and each item in it says why and since when
(`waitingOn`). A follow-up (something somebody owes me) that has waited two days, or whose due
date has passed, moves to Follow up: mine to chase. One piece of work is one item: a branch goes
when a pull request or Dash task stands for it, and a Dash task with nothing to ask goes when a
pull request does.

A step that is mine only because one of the person's own agent chats says so (a conversation's
next step, on the conversation or on the pull request it hosts) would otherwise be tier 4 and
fill Now above work somebody else waits for. It is marked `agentAsk` and listed on its own
(`agentAsks`, a band of their own on the Overview), never in Now; something more pressing (a due
date, urgent, a pin) or the person's word on whose turn it is puts it back in the queue. A Dash
task that stopped for the person is not such a step: it ranks as before.

A task can say who waits on it: `holi radar add --who Simon` writes `who: Simon` into the task's
frontmatter (`main/add-task.ts`; `tasks.create` writes only the fields the tasks plugin knows), and
the tasks source reads it back (`collectors/vault.ts`), so the item ranks as "Simon is waiting".

Every item says where the fact it stands on came from and when (`origin`: "Mail · 2h ago", or
"your word · just now" for a correction), beside its reason.

**Corrections.** `radar.correct` (`holi radar correct <id> --ball me|<name> --next "<text>"`)
keeps the person's word on an item in the state (`corrections`): `--ball me` takes it out of
Waiting, `--ball <name>` puts it there with that person, `--next` is its next step. It holds for
the version of the item it was made on, so it outranks every derived fact until something new
happens there; a second word on the same version adds to the first. On a case, by its file,
`--ball` writes the case's ball as the keeper does (`why: Your word`), which holds until an item in
the case moves.

## After

Work comes in order, and a flat list hides that: "the admin connects the roles" cannot be chased
before "Lars confirms who the admin is" is answered, yet each would start its own two-day chase
clock and stand as open. So an item may come after others (`afterOf` in `shared/rank.ts`). While
any item it comes after is open, snoozed included, it is blocked: out of Now, Next, Waiting and
Follow up, out of the projects board and of who waits on whom, and never what makes a case the
person's turn. It stands in its own band (Blocked, folded under All items), under the item it waits
for (that item says Unlocks and how many, and its sheet lists them) and in its case. When what it
waited for closes, however that happens, it is back at once, says Unlocked for three days with
what closed, and its chase clock counts from that moment, not from when it was first seen. A link
names an item by its id, a message by its signal's, or a conversation or Dash task folded into
another item, which it then follows; a link that would close a circle is left out.

The links come from three places, and Radar's own apply at once, since they hide nothing for good:

- **A conversation's reading** (Conversations): each thing the person waits on may name the entry
  of the same list it comes after, or the next step; the next step may name an entry too.
- **The curator**, which strings items together across sources (The curator).
- **The person**: an item's menu has Waits for, the open items of its cases and project with a
  tick each, and "Nothing: it can move now" (`radar.after`, also `holi radar after <id> <other>`,
  `""` for nothing, `--auto` to take the word back). The person's word on an item replaces both
  other sources for it.

## Snooze

A snooze hides an item until a time (`shared/snooze.ts`: `3h`, `2d`, `tomorrow`, `monday`,
`next-week`, a date) and counts it as snoozed. Work often waits on something that has no date
("until we have a signed contract", "until I get the material"), so a snooze can wait on that
instead (`Override.waitFor`, `applyOverride` kinds `wait` and `wake` in `shared/merge.ts`):

- `--until-item <id>`: until that item closes, however it closes;
- `--until-person <name>`: until that person writes, that is a signal dated after the snooze whose
  sender's name or address holds every word of the name; a meeting with them (the calendar) and a
  mail I sent them that waits for an answer (`mail:sent:…`) name them too, and are not them
  writing;
- `--until "<what happens>"`: an event only the person can say happened. Words that name no time
  are read as an event; a single word that is no time is refused as a likely typo.

Such an item leaves Now, Next and Later and stands in Waiting, its reason the condition ("Until
“Get the contract signed” closes", "Until Simon writes") and `waitingOn.since` the moment it was
snoozed; it is not counted as snoozed. It wakes by itself when the item closes or the person
writes (`wokeBy` in `shared/rank.ts`; the item closes as Done recorded it, with the conversation
of its Dash task when it has one), and says what woke it for three days as Unlocked does
(`released`). The wake is kept in the item's override (`woke`, written by `withWakes` with the
change that caused it), so the item stays awake when what woke it goes again (the mail read and
archived, the item brought back); a new snooze starts over; any snooze wakes at once with `radar.wake` (`holi radar wake <id>`). A snooze of
one kind replaces the other.

## Receipts

Every change a capability makes when called with `by` (`you` or `chat`) is kept as a receipt
(`shared/receipts.ts`, the `actions` in the state, the newest two hundred): who asked, the verb,
what happened in words ("Snoozed “Svar Simon” until monday"), the item and the scope it was asked
in (`--scope all|project:<name>|case:<file>`). A call without `by` keeps none, so the board's own
buttons, which have Undo of their own, add nothing. Radar keeps one of its own (`by: 'radar'`)
when it closes work it saw merged ([Workflows](#workflows)), so that close can be undone too.
`radar.log` (`holi radar log`) reads them back, newest first, each with its id.

`radar.undo` (`holi radar undo <id>`) puts the item back exactly as it was before the change:
Radar's whole record of it (its override, closes, link, placement and correction) is taken before
the change and restored; and what the change did outside the state is taken back too, each only
while the file is as Radar left it (else it refuses with a conflict, the person's edit kept): a
task's status set again while it is still the status Radar set (`completeTask` says what it was
and what it set), a ticked checkbox unticked while the note still has the fingerprint it had once
ticked (the log keeps that hash and the one line as it was, never a copy of the note), a task
Radar added removed with its placement while it hashes as made (one already gone leaves only the
placement to take back), a Dash task archived restored, a Dash task that Bring it back restored
archived again, a case edited back. Since an undo puts the item back as it was before, undoing an
older change would revert a later one to the same item or file; so while a later receipt that can
be undone touches the same item or file and is not undone, the older one waits (`blockerOf`):
`radar.log` gives it `blockedBy` ("Undo the later change first: …", naming the newest such
change), and `radar.undo` refuses with it. Undoable: snooze and wake, done, drop, pin, restore, after (`link`), place, add, correct,
caseItem, caseDone, step and workflow. The rest (focus, focusEnd, plan, dash, act, addProject, accept and decline) are
kept and say they cannot be undone; accept and decline keep theirs only once the yes or the no
happened.

**Questions.** A chat that needs the person's answer records it with `radar.ask`
(`holi radar ask <scope> "<question>" [--itemId <id>]`): it stands on the view (`asks`) and comes
back in [Focus](#focus) until `radar.answered <id>`, rather than only at the end of a chat nobody
reopens.

## Projects and people

`radar.yaml` in the vault's `Radar` folder (`shared/projects.ts`) is the one thing Radar asks to be told once,
and only if the person wants projects and people: each project names its repositories, working
folders, mail domains, Discord channels, words in a title, and vault folders; each person names
the spellings that are them (a login, an address, a handle). An item belongs to the first project
whose strongest clue matches (repository, then folder, then vault path, then address, then
channel, then a word), and a person's spellings become one name. A value it cannot read is dropped
with a warning in the Time tab, never an error. New project on the Overview adds a project to it,
keeping what the person wrote there; the Time tab's Edit projects and people opens it, made from a
template when missing.

What the file does not place, the curator does (below); an item in a repository no project names
belongs to a project named after the repository.

## Projects in order

The Overview opens on a board of the projects side by side (`renderer/projects-board.tsx`, the
installed kanban), most pressing first from the left, each column its items downward in Radar's
order, with the flat list of every item one click away. A column's badge counts what is open there
and turns to a warning above the person's own limit (`projectItems`, eight by default, 0 for no
mark), so a project with too much on it shows at a glance; under the name, what makes it pressing
("1 urgent · Anna waits on you · chase Bo").

Each item's mark is coloured by where it came from (`renderer/source-mark.tsx`), so a column reads
at a glance as mostly mail, code or meetings: GitHub purple, Dash black, Claude Code branches
orange, mail blue, meetings yellow, calendar green, Holi tasks and notes teal, Discord indigo,
connected tools pink. The source strip carries the same colours and is the legend. The board keeps
its own width and scrolls sideways; dragging anywhere on it, cards included, pans it. ⌘ with the
scroll wheel, or a pinch, zooms it out to every column at once and back in, the spot under the
pointer held still; while it is zoomed, the zoom shows at the bottom as a percentage, and
clicking it puts the board back to full size. The
zoom is kept on this machine.

A project's score (`shared/project-rank.ts`) is a rule a person can read: each item of mine to act
on adds by its tier (pinned 10, due or urgent 8, somebody held up 5, my work stopped 4, in flight
2, the rest 1), each follow-up to chase 3, each thing I only wait on half a point; then each person
held up on me adds 4 and each person to chase 2, once per project. So a project with one urgent
item and a customer waiting stands left of one with a long tail of small things. Items no project
claims are a column of their own, ranked the same way, so nothing urgent sinks for being unplaced.

Items are not dragged, so a drag only ever pans. An item moves to another project, or to none,
from its menu's Move to project (`radar.place`, also `holi radar place`); the person's placement beats the projects file and
the curator, and the curator is shown it. The order within a column and of the columns is Radar's.

The columns are ranked when the board first shows in an app session and then held there
(`nextOrder`), so closing work does not shift them under the person's hand: a project new since
then joins at the end, and one that empties and comes back keeps its place. Restarting Holi ranks
them afresh, and so does Tidy up now, at once and again when that run's answer lands. Items within
a column keep following Radar's order.

## The curator

A list that keeps itself also has to forget: a follow-up on a mail goes stale once a meeting and
a contract settled it, and no source says so. The curator (`main/curator.ts`, `shared/curate.ts`)
is a Claude Code background session that reads the open items as a whole, a few times a day when
they changed (at most every three hours, and not in the first five minutes after the vault opens,
so every source has been read), or at once with Tidy up now. It may search and read the person's
mail (`holi google search`, sent mail too, and `holi google read`), their agenda, and the vault's
files, meetings' minutes included; it may not write anything, browse the web or start other
agents. It answers once, with `holi radar curate`:

- **Placements**: the project of each item the projects file does not place (a mail, a meeting, a
  message). These apply at once: they move nothing out of sight. Until it places an ask itself,
  the ask goes where another ask of the same meeting or mail was placed, by the person first.
- **Projects** for the file: a name a person would say ("Memoctopus", not the repository's), its
  repositories, its customer's mail domains, words from its
  titles. Each waits for the person; yes writes it into `radar.yaml` (comments kept), and from
  then on the file places that project's items with no agent involved.
- **Cases**: a larger piece of work two or more open items serve (see Cases below), with its
  project, its items, two to six steps that together say when it is done, and why. Each waits for
  the person; yes writes the case's note. No holds for that work, not just that title: Radar keeps
  a declined case's items, the curator is told the cases the person said no to, and a case made
  half or more of the same messages, conversations and tasks is dropped under any title (a
  message's asks are numbered anew when it is read again, so the message is what counts). A case
  leaves out what the same answer closes, and shows only its items still open and in no case;
  with fewer than two left it is not shown. One piece of work is one suggestion: two cases count
  as the same work when either is mostly made of the other's messages, conversations and tasks,
  so an answer's second title for it is dropped, a newer run's suggestion replaces the waiting
  one, and answering one, yes or no, takes the others for that work with it.
- **Closes**: an item later work settled or overtook, each with its evidence and date ("You sent
  Adam the signed contract on 1 Dec"), never for age alone, and never a pull request, review,
  branch, issue or Dash task, whose sources close them. Work has a timeline: each item is read
  against what came after its date (`shared/curate.ts`, `latelyOf`): the later items, what the
  person's conversations got done in the last three weeks, what closed in that time, and their
  sent mail and meetings, which the run searches. So a step to decide what goes in a contract is
  closed once the contract went out, wherever that shows. When the same work goes on as another
  open item, the close names it (`into`), and that item's sheet lists the ones before it under
  Earlier in this work. What Radar read itself (`settlesItself`: a conversation's next step and
  follow-ups, an ask triage read from a message, a meeting's action point) closes at once
  (`Radar.overtaken`), its evidence as the reason; anything else a source or the person keeps
  waits for a yes, which closes it as Done does. Either way it is under Closed this week, where
  Restore brings it back. A Dash task whose conversation says it is finished is suggested by
  Radar itself (Conversations), not by the curator.
- **Order**: which open items cannot move before which others (After), across sources: a
  follow-up from a conversation after a mail the person sent, a step after an approval. Only
  where the order is real, the later one pointless or impossible now, never because two items are
  related, and never on a pull request, review or branch that moves by itself. Each item's line
  shows what it already waits for, and the answer gives every link that holds: for the items the
  run read, it replaces what the curator said before. The same question asked twice, in two
  conversations or a conversation and a mail, is closed into the newer one, not linked.

A no is remembered: that suggestion is not made again. The run reads untrusted text (mail,
minutes), so it can be talked into a wrong suggestion, which the person sees with its reason
before anything happens; it cannot be talked into doing anything. Claude Code only, with its
model in settings (`sonnet` by default).

## Cases

Some work is not one item: a feature for a customer or an integration takes meetings, mails, Dash
tasks and reviews over weeks. What the person needs from Radar there is the context in a minute:
where the ball is now, who passed it there, and how it got there.
A **case** (`shared/cases.ts`) is one note per piece of work, `Radar/cases/<name>.md`, so it syncs
and reads like any other note. Its frontmatter is Radar's: `case: open|done`, `project`, `items`
(each an item's id and title, so a closed one is still named) and `ball` (the keeper's last
reading: `on: me|them|none`, `who` it is with, `from` whom it came, `me` for the person, `why`,
`since`, `at`). Its body is the person's as much as Radar's: the title, what it is, `## Done when`
(a checklist; its ticked share is the case's progress) and `## Log`, dated lines that read as
where the ball has been: a pass is written `<from> → <to>: <what>` (`2026-11-24 · Brian → me:
Asked whether login is only via Intra`), and any other line is just what happened. A line ends
with where it took place, when the keeper could point to it, as a Markdown link
(`· [Mail](mail:18c2…)`, `shared/log-place.ts`): a mail thread or calendar event by its id, a Dash
task, a conversation, a pull request's address, a meeting's folder or a note's path, so the note
itself says where everything happened. Radar edits only the lines it is changing, under the file's
lock, so the person's own lines stay. The notes collector skips the folder: a case's steps are not
items.

Cases are suggested, not made by hand: the curator suggests one when two or more open items serve
one outcome, and yes writes the note. **Whose turn it is** comes from rules first: an open item in
the case that waits on the person (anything but one they wait on, or a Dash task an agent is
working) puts the ball with them, passed by whoever that item is from; otherwise an item they
wait on puts it with that person, passed by the person. The
keeper's reading wins when it is newer than every change to the case's items (an item arriving,
changing or closing), since it has read the mail and the minutes the rules cannot. The person's own
agents at work (a conversation, a session, a Dash task) are no such change: they move all day, and
the rules would only guess until the keeper's next run reads them. A mail's asks
close with their message: when the person answers a thread, the thread closes, and a case that
linked any of its asks counts that as a change. A thread answered, written to again and answered
again closes again; Radar's earlier close of it is replaced.

**The keeper** (`main/case-keeper.ts`, `shared/case-keep.ts`) is a Claude Code background session
like the curator, with the same read-only tools. It reads the cases whose items changed since it
last read them (their open items, the open items of their project in no case, and which of their
own closed), at most every twenty minutes and not in the first five after the vault opens, or one
case at once when the person asks (Read it again now), when a case is started, or when a sweep
closed one of the case's items, so a mail the person answered moves whose turn it is within a
minute or two rather than at the next run. A case asked for while a run is going is read as soon
as that run ends. It answers once
with `holi radar keep`: per case, where the ball is and who passed it there, with its evidence and
date, items to add (only ones it was shown) or remove, steps done or missing, and the passes since
the log's last line; a log with no passes yet gets the story so far, at most six, oldest first.
Each pass names where it took place, and a line already in the log with no place may be given one
(`placed`). Main keeps a place only when it can stand behind it: an item it showed the keeper (the
address, path or id from the item itself), one of the case's items that closed, a mail thread or
calendar event by its id, or a vault path; never a web address in the keeper's own words, since it
reads mail a stranger wrote. Main writes that into the
note, the ball dated from when the run started so a mail that came while it read still counts as
newer. A case it was given counts as read whether it answered for it or not.

Cases are drawn, not only written (`renderer/case-visual.tsx`): a person is a face (initials; no
picture is looked up for a name from mail or minutes), the person themself a face of their own, and
a pass of the ball is one face, an arrow and another. On the board a project's cases stand at the
top of its column, filled and badged Case so they read as a different kind of card: whose turn, the
pass that put it there, why, and how many steps are done and items open. The case's items keep
their own cards, each with a badge in the case colour naming the case, which opens it: a task in a
case is spotted at a glance and carries the context of the work it serves. Every case starts minimized to one line (its title, whose turn, how many steps are done and items
open, and how long ago something in it last happened: an open item moving, one closing, or a log
line): on the board its items fold into it and leave the column, unless an expanded case holds
them too, so a column shows what is going on rather than every step of it. Expand opens it out to
the whole card with its items in the column. Which cases are expanded is kept per vault on this
machine, as a way of looking, not part of the case. All items lists the open cases
above Now. A case opens whole in a side sheet, its header saying how long ago it was updated: where
the ball is (the pass, since when, why, and how Radar knows), Yours (its open items that wait on
you, first, since they are what to do), Who waits on whom (one row per person in its open items,
waiting on you or you on them, and for how long), How it got here (the log as a timeline, newest
first, so reading down goes back in time, each with
its date and where it took place in its source's colour: Mail, Calendar, Meeting, Note, Pull
request, Dash task, Conversation, one click opening it there, as an item opens; a mail, a Dash
task or a conversation through main, `radar.reveal`), To chase (what you wait on others for, an
agent at work included; shown when there is any), each item one line with its own place and how
long ago it last moved. Yours and To chase list strands, not items (`threadsOf`): only what can
move now has a line, and under it, nearest first, what waits for it (After), so a chain of five
steps reads as one line and four to come. The strand whose front unlocks the most of the case,
counting what waits for it through another, comes first, then Radar's order: a step a chain waits
for goes before one nothing waits for, wherever a case's fronts are listed (here, Next up and
Focus). What waits for something outside the case has a list of
its own. Then Done when, folded to its progress until opened
to tick; then
Open the note, Mark done and Read it again now. An item's menu has Add to case, a tick per open
case. `holi radar cases` lists them for an agent
session, `holi radar list` starts with them, and `holi radar caseItem` and `caseDone` change them.

## Work on it

Each item has one Send to an agent, which asks first (`renderer/start-dialog.tsx`): an item is
rarely precise enough on its own, so the person writes what the agent should know (what they
mean, what to leave alone, what done looks like). By default that is a small popover at the
button, the page left as it is: at its top where the work goes, a Holi agent, Dash or the Claude
app, each by its mark, and chosen first where the item's conversation already is (its Dash task
going, or a conversation's card in the Claude app), else the last one chosen (kept on this
machine); then one text field, where Enter sends, and for Dash the project. Its enlarge button
opens the whole prompt, keeping what was written: the person's words go first, before Radar's brief (`shared/brief.ts`: the item,
why now, where it lives, and to look and propose before changing or sending anything), and both
can change.

On the place its conversation already is, the popover offers to open that conversation instead of
starting another. Sent elsewhere, it asks to close the Dash task (ticked; `radar.closeDash`, once
the new start has gone through): archived in Dash, where it can be restored, and unlinked from
the item, so the item stays open here rather than closing with its task. A Claude app chat Holi
cannot close; the popover says it stays open there. A Holi agent session Radar does not know of,
as starting one gives back no session to tie to the item.

- **A Holi agent**: a new session of the vault's agent in Holi, brought forward. Only offered
  while the agent part is there.
- **The Claude app** (`radar.inClaude`): a new chat in the Claude app with the prompt written in
  (`claude://new?q=…`, opened by main, since the renderer opens web pages and mail only), the
  person's to change and send there; so their own words are optional here.
- **Dash** (`main/dash-launch.ts`): the popover also picks the Dash project, the one
  the item belongs in chosen already (the project whose folder's remote is the item's repository,
  else one on a repository its Radar project names, so a mail or a meeting has one too).
  `radar.dash` takes the prompt in place of the brief. The task runs on the item's own branch (a
  pull request's, a review's, a branch's) or a new one; a branch already checked out in another
  worktree (a Claude Code session's) cannot have a second, so the task gets a new branch made
  from it and is told so. A branch the folder does not have (a pull request from a fork, or one
  never fetched) is fetched first, a pull request's from GitHub's `pull/<n>/head` ref on origin,
  and the task is told it may be someone else's and to push nothing unasked. A task for an issue
  is linked to it, and Dash comes to the front on it. A
  Dash task on the list opens in Dash instead.
- **A Dash task that is there already** can take the item instead of a new one: under Dash the
  popover lists the tasks Dash has open, the suggested project's first, and picking one needs no
  project. That task is told the person's words and the brief as its session's next turn
  (`dashctl tasks message`, from Radar, once: a failure is never sent again, since a message
  sent twice is a turn taken twice) and becomes the item's (`radar.dash` with `task`), so two
  pieces of one job share one task and its context, and the board shows one card. Dash stays
  where it is. Several items may name one task; closing that task from one of them, when another
  open item shares it, only unlinks it. A second task cannot be sent to an item that has a live one:
  close the first. The agent does the same with
  `holi radar dash <id> --task <task>`, and lists the tasks with `holi radar dashTasks`.
- **A Dash task stays its item's** (`dashLinks` in the state, `shared/rank.ts`): one Radar starts
  is remembered against the item, and the task is not a card of its own. The item carries a panel
  saying what the task is doing and for how long (`renderer/dash-status.tsx`, on the card and in
  its side panel), coloured by state: starting, an agent working, waiting for the person's answer
  (with the agent's question), needing the folder trusted, stopped on an error, finished its
  turn, session stopped, or done in Dash once Dash no longer lists it, each with Open in Dash. A
  task waiting for the person makes its item stopped work, as the task's own card would have.
  Sending the item to Dash again then opens that task. Archiving the task in Dash closes its item too, as Done
  would, on the next Dash sweep (`closeArchived` in `main/radar.ts`, through `radar.done`, with
  the reason kept under Closed this week); only once per task, so an item the person restores
  stays. Once the item is done or dropped, a task still listed stands on its own again.
- **Done on a Dash task** archives it in Dash (`dashctl tasks archive`) before Radar records it,
  so a refusal from Dash marks nothing done; Undo or Restore brings it back to Dash's list
  (`tasks restore`) when Dash has it archived. Archiving it in Dash closes it here on the next
  sweep. Done on a pull request a Dash task is folded into leaves the Dash task alone.

## Workflows

A piece of code work goes through the same steps every time, and Radar keeps each item at its
step so the person always knows the next logical place: Dash, then the dev preview, then the pull
request on GitHub, then the deploy (`shared/workflow.ts`, pure; `main/workflows.ts`, what Radar
reads and does on this machine). Workflows are built into Radar, not vault files. A GitHub issue,
pull request or review, a branch, a Dash task in a worktree of its own and a conversation with a
coding agent in a repository follow **code change** (`workflowFor`); everything else is **plain**,
which has no steps and looks as it always did, a Dash task on its repository's default branch (or
with no branch) among it: there is no branch for a pull request to come from. The person can give
an item the other one (`radar.workflow`, `holi radar workflow <id> code-change|plain`), and their
choice stands; a placement Radar made by a default that has since changed does not
(`flowStateOf`). A Dash task another item's work went to (Radar's link) is that item's work and
has no workflow of its own, even while that item is out of sight. Work from no code source can get
code change as Radar's guess, shown as one (below). Real work is messy, so each task's own path can
change too: a step skipped, a step of the person's own put in (below).

This code acts on the person's real repositories and running agents, so every rule below follows
one principle: when in doubt, Radar does nothing and shows the person the step.

Code change has six steps, each with who does it and where it happens:

| Step         | Whose      | Where   | Done when                                                                                                                                                                                                                       |
| ------------ | ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build        | an agent   | Dash    | its Dash task, having had a turn for this step, is idle or stopped with work in its worktree (commits its default branch lacks, or uncommitted changes); or an open pull request exists, unless the person put it back on Build |
| Review       | an agent   | Dash    | the review reports pass, read once its task finished its turn                                                                                                                                                                   |
| Test         | you        | preview | you mark it tested; skipped when the task has no preview                                                                                                                                                                        |
| Pull request | you decide | Dash    | an open pull request exists for the task's branch                                                                                                                                                                               |
| Merge        | you decide | GitHub  | the pull request it follows (by number) is merged, and it is the person's own                                                                                                                                                   |
| Deploy       | the world  | deploy  | merged (for now; watching the deploy itself replaces this rule, the step stays)                                                                                                                                                 |

Only an **open** pull request is evidence: a merged or closed one on the same branch is old work
and moves nothing. An item is placed at first sight (`initial`): at Merge when it is a pull request
itself (one of mine, or a review asked of me) or an open pull request stands for it already (one
opened elsewhere), else at Build. A newly assigned issue is not started: at Build with no Dash task
it is the person's, and Send starts it. Nothing is started, closed or archived on first sight; the
next pass moves it on. Coming to Merge, the item keeps the pull request's number (`WorkflowState.pr`),
and from then on that pull request, by number, is the one it follows: only that one merged finishes
the work, only that one closed comes back as "Closed without merging".

**After each sweep** Radar reads what each step needs (`gather`): the Dash task's state (from the
state), the item's pull request, the task's services (`dashctl services list`, those with a run
command; at Review and Test, and at Pull request and Merge for the preview below), each with
whether Dash runs it and whether its port answers, kept apart (a port that answers while Dash does
not run the service is somebody else's: another worktree's dev server left running), whether its
worktree holds work, and at Review, once the task has finished its turn, its
terminal (`dashctl tasks output`). The pull requests are one GitHub GraphQL request with the token
Holi signed in with: a pull request or review item by its own number (never by a branch), an item
at Merge by the number it follows, anything else on its branch (its own or its Dash task's), where
only a pull request from the repository's own owner counts (a fork's on a branch of the same name
is somebody else's), an open one first, else the newest. Each says who opened it and whether that
is the person signed in (`mine`), who merged it, its review decision, checks, conflicts and head commit. A
repository GitHub cannot read leaves the others as read. Then `advance` moves every step as far as
that takes it, forward only, and the result is written. A step the person put the item on by hand
holds (`steered`): evidence moves on from there and never back, and a step of the person's own
completes only by its own evidence. Steering back onto a step does it again from there: what was
started for it and every step after is forgotten (back to Build: the review, the preview and the
pull request; the pull request's number unless it lands on Merge), so no old verdict is reused; only
the close stays marked, so finished work is never closed twice. Steered forward, what was started
stays started, so nothing is told twice.

**What Radar starts itself**, each once, written as started in the state before it is sent (a
message sent twice is a turn taken twice, so a failure is never retried; the step says so and the
person starts it again): on Review, the review, by telling the Dash task the review brief
(`reviewBrief`: run the /conventions review on the diff, fix what it finds, commit, push nothing,
and end with `RADAR-REVIEW <nonce>: <verdict> — <summary>`); and the dev preview when the task has
one, its backend services and then its frontend started (`dashctl services start`), with the same
port check as a click (below): a port somebody else holds starts nothing, which the log says, and
the person's click says why. It is not waited for: the person opens it. Radar tells the review brief by
itself only when the work went to the task through Radar (Radar started the task, or the person
sent the item to it from Radar: Radar's link), the task is idle or stopped (never mid-turn) and its
worktree holds changes (unknown counts as none). A Dash session the person runs by hand is never
taken over: Review shows with the ball on the person and Start the review, as it does for work
Radar cannot see. So does an item Radar is **held** from starting anything for by itself
(`WorkflowState.held`: no review brief, no preview): one the Radar chat moved onto Review or whose
Review it put back in the path (a review is a message to an agent, so the person starts it), and a
guess the person confirmed by choosing it (Yes asks for no more than a Send would). The hold goes
when the person's own hand moves the item or changes its path, when they send it from Radar, and
when they click its step's action; another change by the chat keeps it. One Dash task is told a brief once (`WorkflowState.task`): a second item on the
same task follows the first's review, and its task is archived once. The nonce is the review's
start time hashed, so an older review's verdict, or the brief echoed in the terminal, is never read
as this one's (`readVerdict`, the last marker with the nonce, whatever surrounds it). A fail comes
back to the person with the findings, and Review again; a review silent for thirty minutes while its
task is idle or stopped comes back too, saying so, and the terminal is still read after, so a late
verdict counts. A task that waits on a permission prompt or a question is not silent: the ball is
the person's, in Dash ("Its Dash task waits for your permission"). A terminal Dash cannot read (a
sleeping task has none) is no verdict; the silence then says Radar could not read the review.

**The preview at Review and beside a pull request.** At Review, Pull request and Merge the step's
place stays where it is (Dash, GitHub), and the dev preview is a second place beside it
(`FlowView.preview`, "Open the preview") when the work has a Dash task whose services include a
frontend (by its label, `frontendOf`): an item that came in at Merge, its pull request opened
elsewhere, never had a Test step to offer it, and at Review it is where the person looks the work
over once the review came back to them (Focus). Offered is not started: only the person's click
starts it, and Radar's own early start for Test (above) is unchanged. At Review the step also names
the pull request the work is in, when there is one (`FlowView.pr`), for a review with no preview to
be looked over in. The Dash task is the item's own (Radar's link) unless that one is archived; else,
for a pull request or a review of one, a Dash task in the same repository (both known) on exactly
its head branch, which is not a default branch (`branchTaskOf`; Dash lists no archived task). The
one found on the branch is evidence for the preview only (`Evidence.branchTask`): it is never the
step's Dash task, so its state moves no step, it is told no brief, nothing is started for it by
itself, and it is not archived when the item closes. With no Dash task, nothing more shows. A
click (`radar.where <id> --preview`) starts its backend services (by their label: backend, API,
server) and then the frontend, each only when not running and only those with a run command (a
database Dash does not run is no service), in Dash terminal tabs, apart from the task's agent
session, which is not woken for it; the frontend's address opens in the browser. Before anything
starts, every port the preview needs is checked (`preview.ts`), so nothing is half-started: a
service Dash does not run whose port answers or has a listener, or one Dash runs whose port's
listener works outside the task's worktree, is somebody else's, and nothing starts or opens. Dash's
own probe connects to 127.0.0.1 only, so Radar also tries ::1 and asks `lsof` who listens
(`ports.ts`), and the refusal names the port, the service and, when `lsof` can say, the process and
its folder ("Port 10300 (Backend) is already in use by something Dash did not start." / "Held by
python3.1 in …/.claude/worktrees/date-picker-input-87f (pid 49443)." / "Stop it, then open the
preview again."). Radar never stops a process: the person does. After starting, the address is
given only once Dash runs every service and its port answers, looked at every half second for at
most twenty seconds; a service that stopped ("Backend did not start.") or never answered ("Nothing
answered on port 7473 within 20 seconds.") is refused with its last fifteen lines
(`dashctl services output`) when Dash still has them, so the person never lands on a dead page or
on another worktree's. A frontend with no address is refused before anything starts, a start Dash
refuses comes back with its reason, and a second click while one starts for the same Dash task is
refused. Opening the preview at Test, the step's place, goes the same way.

**Anything outward waits for the person's click** (`radar.act`), and only the action the step
offers now: the window says which action and step the click meant, and main refuses one the step no
longer offers, a second click while the first is under way, and (checked in the same write as the
mark) a turn already asked for. Open the PR tells the Dash task to push the branch and open it with
`gh pr create` following the repository's rules (`PR_BRIEF`; the task may refuse a relayed outward
action, in which case the person asks it in Dash, and a task silent for thirty minutes comes back
to them); Merge merges through GitHub's API with the repository's default method at the head
commit the person saw (`expectedHeadOid`: anything pushed since is not merged unseen). Merge is
offered only on the person's own pull request that is open, ready, not conflicting, with no checks
failing or still running and no changes requested; the line says what holds it ("checks running",
"changes requested"), and main checks all of it again before it merges. A review asked of me sits at
Merge on GitHub with no Merge ("Review requested from you"), and someone else's pull request is
theirs to merge. Request review opens the pull request's page (main opens it; the window does not
open it again). Merged, the item is closed as Radar's own close (`by: 'radar'` in the record of
finished work, reason Merged), its Dash task archived first (once: `started.deploy`), with a
receipt by Radar whose Undo brings the item back and restores the Dash task. A close that fails
leaves the item open at Deploy, saying so, for the person.

**One task's path.** The person changes one task's path by a click or a sentence in the Radar chat
("skip the preview, it's backend only", "this needs an estimate first", "go back to build, the
review missed the point"), the chat's agent calling the same capability through the CLI. A step
can be **skipped** (`WorkflowState.skipped`): it leaves the path, and Radar never performs its
action or starts its work. Review skipped is no review brief, and the ball goes to the next real
step, never to an agent that was never asked; Test skipped is no preview started, not even early at
Review. Pull request, Merge and Deploy may be skipped only by the person, and Radar then simply
follows the evidence: with Merge skipped the item waits at Deploy for the first open pull request
it sees and finishes when that one, by number, is merged; with Deploy skipped it finishes at Merge;
with both skipped it finishes at Pull request. Only the person's own pull request merged finishes
the work by itself: one somebody else opened, merged, is the person's to close ("Merged by anna:
close it when done", Done), and a pull request merged or closed at Pull request never falls back
to Open the PR. When nothing in the path follows the step the item is at (`FlowView.last`), moving
on would be refused, so once the step's work is done its action is **Done**, the ordinary close
(`radar.done`): at Test in place of Mark tested ("Test it, then close it: nothing follows Test"),
at a step of the person's own once it is done, at Build once built, at Review once passed. `radar.act`
refuses `close` and names `holi radar done`.
Skipping the step the item is at moves it on to the next, as steering there would; every step at
once is refused (that is plain work). Put back (`--unskip`), a step ahead is simply in the path
again, and one the work is past is done again: the item goes back to it, steered, and what was
started for it and after is forgotten. A **step of the person's own** (`WorkflowState.extra`, ids
`x:…`, "Estimate") sits immediately before a workflow step, several before the same one in the
order they were put in. By default it goes before the step the item is at, and the item goes to it
(steered there): a pause, not a step back, so what was started for the step it left (a review told,
a preview started), that step's note and the pull request it follows all stay, and coming back to
it tells nobody anything twice. Only a real move backwards, steering or putting a skipped step back
onto an earlier step, forgets what was started from there on. Before a later step it waits there,
and before a step the work is past it is refused. It is the person's: the ball is theirs,
its line is its title "(your own step)", Mark done is its action (`done-step`), and its place is the
item's Dash task, else where the item lives. Nothing automatic marks it done, and evidence never
moves the item past it while it is undone; what evidence says meanwhile is still read each pass and
counts once it is done (a pull request opened while Estimate was open moves Build on after it). Done,
the item goes on by the person's hand but not steered there, so that evidence counts, with what was
started kept and the agent's turn seen at the step it goes back to still counting. Taken out, an
item at it goes on to the next step the same way. Each of these is the person's word, so it confirms a guess, and
each is an undoable receipt that puts the path back as it was while what Radar started since stays
started (`restorePrint`), so nothing is told twice.

**Radar's guess.** Work that comes from no code source (a vault task, a mail or meeting ask, a
note; never a follow-up or an invite) and follows plain by default is guessed to be a code change
(`guessWorkflow`) when both hold: its Radar project maps to a Dash project (one of the repositories
the projects file names for it is a Dash project's folder's, as Send finds the Dash project it
starts in: `dash-launch.ts`, read again at most every ten minutes), and it reads as code work
(`readsAsCode`: a code word such as fix, bug, implement, feature, refactor, deploy, endpoint, UI,
API; fejl, implementer, byg, udvikl, funktion, as a whole word in any case, in its title or
description; a pull request named as one, "PR #12", "PR 12" in capitals or "pull request"; or a
title that begins with "Ret", the imperative fix, as the person's meeting asks are phrased. Words
as often meant otherwise are no code words: "ret" elsewhere (quite), "kode" (an access code),
lowercase "pr." (per). A title that begins with something else to do is never code work: send,
reply, respond, answer, review, write to, mail; svar, besvar, gennemgå, anmeld, skriv til, so
"Review PR #12" is not guessed). A mail, a Discord message or a tool's report is judged by the ask's
own title only, never by the message's subject or text, and a message triage has not turned into an
ask (its title is the subject) is not guessed at all. Only work with no workflow stored is guessed:
one the person placed, or Radar placed or guessed before, is left alone, so "not code work"
(`radar.workflow <id> plain`) sticks, and said before any guess it is kept as the person's choice,
so none is made later. A guess starts at Build with the ball on the person (`WorkflowState.guessed`,
`FlowView.guessed`), and the pass that makes it does nothing else. While it is a guess nothing
moves it (`advance` leaves it alone): nothing starts, closes or is told on Radar's guess. A Send
from Radar (the item linked to a Dash task), a change of its step or path, or choosing its workflow
by hand (`radar.workflow <id> code-change` confirms it where it is) makes it the person's; chosen
by hand it is held (above), so a Dash task already there is told no review until the person starts
it.

**The payload** carries each item's step (`Item.flow`: the workflow, the step and its title, its
place in the task's actual path, the path itself with the person's own steps in place and skipped
ones left out, which steps are skipped, whether the workflow is a guess, whether nothing follows
the step, whose turn it is, the line
saying why, the action, the place, the note, who moved it there and when, the preview offered and,
at Review, the pull request), so the renderer
holds no rules. A step an agent or the world is at
waits, as a Dash task at work does, its reason the step's line, and Next up counts it as the
agent's; a step past Build that is the person's is their work stopped (tier 3). A pull request
another item's workflow follows is folded into that item, no card of its own. The person's
correction of whose turn it is beats the step.

**Capabilities**: `radar.step <id> [next|back|<step>|x:…]` steers, and takes exactly one change
per call instead: `--tested` marks the preview tested at Test, which moves it on to the next step
and no further (the next pass does the rest); `--skip <step>` and `--unskip <step>`; `--add
'<title>' [--before <step>]` (the title one shell word in single quotes); `--done` marks the step of the person's own it is at done; `--remove
x:…` takes one out. A change is applied to the state as stored, inside the write, so whatever a
pass started meanwhile stays started; it is refused (conflict) when the step or path moved since it
was read, or when it no longer applies to what is stored. Moving onto Review or putting Review back
by the chat (`--by chat`) holds the item (above).
`radar.workflow <id> <workflow>` switches, or confirms a guess when it names the guessed one. Both
are undoable receipts that put the step and path back (what Radar started since stays started), and
`holi radar help` gives an example of each. `radar.act <id> [--action …] [--step …]` does the action
the step offers now, a receipt that cannot be undone, except Mark done, which is the same undoable
change as `--done`; `radar.where <id>` says where the step happens:
its Dash task, an address (the preview, started on the way when it is not running; the pull
request), or where the item lives; with `--preview`, the preview a Review, Pull request or Merge
step offers beside its place. It writes: it may start a service.

## Adding work

Most work arrives by itself; what someone asked in person does not, and neither does a project
nobody has named yet. Both are one button on the Overview.

- **New task**, at the top of the Overview and as the + in each project's header (which picks that
  project): the person types a few words and picks a project, or none. An agent writes it up
  (`shared/task-note.ts`, `main/task-writer.ts`): a short title, a description that says who it is
  for, what exactly, the context it found (the mail thread, the meeting, the addresses, links) and
  what done looks like, a due date only when the note gives one, and the person it is for. It may
  search and read mail and the agenda and read the vault, never write or reach the web, and answers
  once with `holi radar task`; the project is the one the person chose, never the agent's. While it
  writes, the note stands in its column (or under Being written) with a spinner. A note no agent
  writes (the vault's agent is not Claude Code, the run would not start, took over four minutes, or
  stopped without answering, or the vault closed) is saved as it stands, its first line the title,
  so nothing typed is lost. A leading `!` makes it urgent. ⌘K's New Radar task opens the same box.
- **The task** is a private task file tagged `radar` in the `taskFolder` setting's folder
  (`main/add-task.ts`), placed in its project as a person's move would be, which beats the projects
  file and the curator. `holi radar add --project --description` makes one directly, as the agent
  does when asked by talking.
- **New project**: a name, and optionally its GitHub repositories, mail addresses or domains, and
  title words, so Radar places work there by itself. Written into `radar.yaml` with the file's
  comments kept (`radar.addProject`, also at the CLI); a name already there is refused. A named
  project with nothing open is still a column on the board, saying so with a New task button.

## Finished work

Sources close their items on their own clock; the attention reader (Time and the week) also
watches the sessions' transcripts for `gh pr merge`, `close`, `create`, `ready` and `git push`,
and on one reads GitHub and the branches at once, so a pull request merged from any Claude Code
session leaves Radar within about two minutes. A merge on github.com waits for GitHub's next
sweep (five minutes): Holi has no server for GitHub's webhooks to reach.

Everything that closes is also kept for good, in the vault, for the person to study
(`shared/done-log.ts`, `main/done-log.ts`): one JSON line per close in `Radar/done/`, saying what
the item was (its title, source, kind, project, who, link, due date), since when Radar had it, when
it closed, and whether the person closed it (Done, or yes to a suggestion, with its reason), its
source did, or Radar did as later work settled it (`radar`, with its evidence and the item it went
on as). Undo or Restore adds a `reopened` line rather than editing one. Each machine writes
its own file per month (`2026-12.<machine>.jsonl`, the machine's name with `.local` dropped so the
file is never machine-local) and only adds to the end of it, so two machines' syncs never meet in
one file; together they are the whole record.

**Close with a note** (the bottom left of an item's card and sheet, `renderer/done-note-dialog.tsx`)
closes it as Done does and
keeps what the person says about it: why, as one of Finished, Not mine, Not a task, The real task
is elsewhere or Something else instead, and in their own words where the real task is or what
they did instead. It is a `noted` line beside the close, with what Radar said of the item then
(its reason and next step), so the record pairs Radar's guess with the person's correction for a
later task model to learn from. State keeps the newest sixty notes, and the tidy-up reads them with
the open items: it places, cases and closes alike items the way the notes say, and does not
suggest again what a note says is not the person's or not a task. `holi radar done` takes the
same `why` and `note`.

## Time and the week

Attention is read from the prompts the person types into Claude Code, wherever it runs (a
terminal, the desktop app, Dash): each transcript under `~/.claude/projects/` is read from where
the last read stopped (`main/attention.ts`), keeping only typed prompts, each a moment in a
repository or folder. A week of transcripts can run to gigabytes, since every tool's output is in
them, so the first read goes in passes of 32 MB, newest transcripts first, each saving where it got
to, and a line too long to be typed is passed over unparsed. Time is wall-clock, never summed across sessions (`shared/review.ts`): the
time from one prompt to the next counts once, towards the first's project, up to fifteen minutes;
a lone prompt counts five. A repository or folder no project claims is its own row, except the
folders the Claude app makes for each chat with none of its own, which share one, Claude app chats. Five agents running at once are still one person's hour. Focus blocks
and the past week's meetings add to it, and a move between projects within a stretch is a switch.
The week shows time per project, how many projects had any, against the person's own limit
(`projectLimit`, 0 for none), and what closed: an item its source stopped reporting, or Done.
It reports; it does not judge.

## The focus harness

- **Today's plan**: made by talking to the agent (`holi radar plan`) from Radar's suggestions
  (Now, Next, Follow up). The plan is today's only, in their order; an item that
  closes leaves it.
- **A focus block**: started from an item (its menu's Focus on this), the plan's first, or a title
  of the person's own; while it runs it heads the Overview. It
  runs fifty minutes, or stops five minutes short of the next meeting, unless the person gives the
  length. Urgent items handed over during it are listed on the block.
- **The check-in**: when time is up a notice asks how it went, and the block waits for an answer:
  Done (the item too), keep going (25 minutes more), Blocked on somebody (a private task tagged
  `waiting`, "Waiting on Anna: …", which is a follow-up from then on), or Stop. Each answer is
  logged for the week's time.
- **Who waits**: each card says it (Answer Anna, Review for Bo, Chase Adam, Waiting on Anna), and
  `holi radar people` lists it per person.

## Focus

Radar's second tab, between the Overview and Time (`radarTabAtom`, the tab in front kept on this
machine), answers one question: what needs me right now. It shows a few tasks at a time and
nothing else, so the person sends one off, then the next, while the agents they sent work to run
in parallel and come back on their own. The rules are pure (`shared/focus.ts`, read from the
payload the window already has); the parts are in `renderer/focus/`, laid out in
`focus-tab.tsx`. Overview and Time keep the docked chat ([Ask Radar](#ask-radar)); Focus has its
own.

- **The rail** (`project-rail.tsx`, `scopesOf` in `shared/scopes.ts`): Everything, then each
  project by name with its open cases nested under it, then the cases in no project. A project the
  projects file names is listed even while nothing in it is open (`projectNames`), so its
  conversation is kept. Each row says where the ball is (on the person, an agent of theirs at
  work, with somebody else, or nobody's, the person first) and how many items are open in it.
  Choosing a row is the scope (`scopeAtom`, kept per vault on this machine,
  `holi:radar:deskScope`): the open tasks and the chat keep to it, and the chat's scope chip sets
  the same choice. A scope that went away (a case closed, a project renamed) reads as Everything
  (`knownScope`).
- **The open tasks** (`open-tasks.tsx`, `openTasksOf`): the queue Next up works down (today's
  plan, Now, then Next, which starts with every case's step that is the person's turn), then what
  waited on somebody long enough to chase (Follow up, two days), each once, in that order, in the
  chosen scope. Left out: what an agent is at (a Dash task working or starting, a command running
  on it), what the person sent and has not had back, and what stands as a return (below). An item
  with a [workflow](#workflows) is open only while its step's ball is on the person
  (`flow.ball`): its step, not its Dash task, says whose turn it is, so a step an agent or the
  world is at (the review running, checks pending, the deploy) takes no slot. What is on hold or
  waits for another item is not in the queue to begin with. At most four show
  (`OPEN_SLOTS`), and one quiet line says how many more wait for a slot; a task leaving frees its
  slot, and the next rises into it (`motion-in-rise`, the view's one entrance). A card
  (`task-card.tsx`) reads top to bottom:

  1. **Where it lives**, one quiet line above the title: its project and its case ("Holi ·
     Login"), the project alone when it is in no case, the case alone with no project, and nothing
     with neither.
  2. **The title**, which opens the task itself where it came from, without sending it
     (`useOpenTask`, by `useOpenSource`): a pull request or issue on GitHub, a mail in Mail, a
     meeting ask in its minutes, a vault task or note in its tab; with nothing to open there, its
     Dash task when it has one, else its sheet. Never the step's place: that is the primary
     button's.
  3. **The primary button**, at the top right, always a labelled button saying where the task goes
     or what happens (`mainActionOf`), its accessible name the label and the title ("Merge: Fix
     the import"). When the step has an action for the person (`flow.action`: Mark tested, Open
     the PR, Merge, Start the review, Request review, Mark done on a step of the person's own, and
     Done when nothing follows the step), that action is the button; else it is Send, labelled by
     where Send goes (`sendLabelOf`: "Start in Dash", "Open in Dash", "Answer in Dash", "Open the
     preview", "Open the PR", "Open on GitHub", "Open in Mail", "Open the minutes", "Open the
     task"). A review the person looks over is the exception (below): its button is the look, and
     Review again goes quiet beside it.
  4. **The step line** (`step-line.tsx`), on an item with a workflow: the task's own path
     (`flow.steps`: skipped steps left out, a step of the person's own in its place, drawn as a dot
     rather than a segment) as small marks, those behind it filled, its own strong (destructive
     when it came back failed), and the step named with how far along that path it is ("Review ·
     2 of 6"). The line is one button, its tooltip "Change step", that opens the step menu
     (Steering, below).
  5. **One line of why** (`cardLineOf`, at most three lines): the step's line (`flow.line`) when it
     has something to say, else the next step recorded for the item ("Next: ..."), else why it is
     here (whose turn, who waits, for how long). A step line that says nothing of its own ("Not
     started", `flow.quiet`) leaves the item's reason, on the card and in the ranking.
  6. **Quiet buttons** (`quietActionsOf`), each only where the primary button does not do the
     same: the step's place beside its action ("Open the preview", "Open on GitHub", "Open in
     Dash"), which opens it without sending the card (`useGoToPlace`); the dev preview where the
     step offers one (`flow.preview`, at Review, Pull request and Merge) and the primary button is
     not it; and Review again beside a review looked over. Open the preview starts the work's dev
     preview and opens it (`radar.where` with `preview`, `useOpenPreview`); it is disabled while it
     starts, and a refusal is a toast that leaves the card as it is: one of several lines (a port
     somebody else holds, a service that did not start) has its first line as the title and the
     rest, kept as lines, below, stays longer, and offers no action (`refusal-toast.tsx`).
  7. **The field**, on the expanded card (the first, until clicking or tabbing to another expands
     that one instead), only when the primary button is Send: a step's action takes no word, so it
     has none. Its placeholder says what the word does, by where Send goes (`wordHintOf`): "Tell
     the agent what to do (optional)" when a new Dash task starts, "Answer the agent" when its Dash
     task waits on the person, "Tell the agent what to do next (optional)" when an existing Dash
     task opens, and "Tell Radar what to do with it (optional)" for the rest, where the word runs
     as a background command whose agent acts on it. Enter presses the primary button.

  A review the person looks over (`lookingOver`: at Review, the review came back to them, or there
  is no Dash task to start one in; or a review somebody asked of them, with no step action; never
  while its Dash task asks, stopped on an error or waits for its folder trusted, when answering
  comes first) is sent where the work is looked at, in this order: the dev preview its step offers
  ("Open the preview", started on the way as the quiet button starts it), else its pull request
  ("Open the PR": the one its Review step names, `flow.pr`, or the item itself when it is one, in
  the browser), else its Dash task ("Open in Dash"). Like any Send, the card leaves its slot and
  comes back when opening fails.

  Mark tested and Mark done are the person's own steps (`radar.step` with `tested` or `done`, said
  with Undo), and Done is the ordinary close (`radar.done`, said with Undo); the other actions are
  main's (`radar.act`, told the action and step the click meant), and main opens a page one needs.
  The button is disabled while its action is under way. The rest is behind one short menu ("…"):
  Snooze ▸, Waiting on someone…, Done, Done with a note…, This is wrong…, Show details, Treat as
  code work (only on a task with no workflow: `radar.workflow` with `code-change`), and Not mine:
  never show it. A workflow Radar guessed (`flow.guessed`) says so in one quiet line on the card,
  "Radar’s guess: code work", with two small buttons: Yes keeps it (`radar.workflow` with
  `code-change`, which confirms it) and Not code makes the task plain (`radar.workflow` with
  `plain`); both are disabled while one is under way, and say what they did with Undo. A guessed
  task is open like any other whose ball is on the person. A plain item (no `flow`) has no step
  line and no quiet buttons. Nothing open says so in one line, with New task; loading is skeleton
  cards; Radar not read is an error with Retry.

- **Send** (`use-send.ts`, `sendRouteOf`) hands the task to the program it belongs in, with the
  person's word, and the card leaves its slot at once; it comes back if the send fails, and until
  then is hidden while its version is the one sent (`useSent`, this run only). For an item with a
  workflow, Send goes to where its step happens (`flow.place`): Dash and the item's source the ways
  below, the rest the row for them; a review the person looks over goes where it is looked at
  (above). The button says where the task goes before it is pressed (`sendLabelOf`), since "Send"
  alone does not say whether an agent starts or a page opens. Where it goes:

  | The task                                                                                                | Send                                                                                                                                                      |
  | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Its Dash task waits on the person (`dashTaskToAnswer`)                                                  | The word is that task's answer (`radar.dash` with `task`); with no word, Dash opens on the task                                                           |
  | It has a Dash task, or is one                                                                           | Dash opens on it; a word goes to that task as its next turn                                                                                               |
  | A review, pull request, issue, branch, coding conversation, or code work at Build whatever it came from | A new Dash task in the project Dash suggests for it, told the word and Radar's brief; with none suggested, the start dialog asks, and the card stays      |
  | A review the person looks over                                                                          | Its preview (`radar.where` with `preview`), else its pull request, in the browser, else its Dash task; a word runs as a command, or goes to the Dash task |
  | Its workflow step happens in the preview, on GitHub or at a deploy                                      | That place, as main resolves it (`radar.where`, which starts the preview's service first), in the browser; a word runs as a command about it              |
  | Anything else: a mail, a task, a checkbox, a meeting, a chase, ...                                      | It opens where it lives (`useOpenItem`: a mail in Mail, a note in its tab, a chase as a message to whom it waits on); a word runs as a command about it   |

  Radar has no reply-draft path of its own, so a mail opens on its thread and a word ("say yes to
  Thursday") is a command, whose agent may draft but asks before anything leaves the machine. A
  send that is only an opening says so in a toast with Show it again. Dash is told once per press;
  a second press while one is under way does nothing, and main never sends a failed message twice.
  Code work by its workflow, guessed or chosen, starts in Dash from Build even when it came from a
  meeting or a mail: its button says Start in Dash, and Send does. A popup's title and line wrap
  anywhere, so one long address never pushes its buttons out of the card.

- **What came back** (`returns.tsx`, `returnsOf`), at the top right: small cards, newest first,
  for what needs the person: an item's Dash task that finished its turn, is done in Dash, stopped,
  stopped on an error, needs the folder trusted or asks (a Dash task of its own only when it asks
  or is stuck), a workflow step that came back to the person, a command that finished or asks a
  permission, and a question Radar asked (`view.asks`). Each says what happened in one line, with
  an arrow that opens it in its program (Dash on the task, or the item's sheet once Dash no longer
  lists it; where the step happens; the command's terminal in the chat; the question in the chat's
  input, focused to answer) and a dismiss. An item with a workflow comes back by its step, not by
  its Dash task finishing a turn (Radar moves the step on itself), except when its Dash task asks
  or is stuck. A step comes back when it moved, since the item was last seen, to one whose ball is
  on the person: the review failed or passed, the pull request opened or ready to merge, or closed
  unmerged ("Merge: Closed without merging"); "Title — Test: Test it at localhost:5173". An item
  last seen at its merge or deploy step that Radar closed as merged (its own close, reason Merged;
  nothing another close did) comes back once as merged and done. Nothing is left to open there, so
  its buttons are **Close**, which puts the card away, and a quiet **Reopen**, which undoes Radar's
  close for the merge that went wrong: after a merge the work is finished unless something breaks. When a Dash task on the merged branch is still open, because the person ran it themselves
  and Radar archives only a task of the item's own, the close keeps it (`Closed.task`) and the
  card reads "Merged: close its Dash task" with **Close task** where Open was: Done on that task,
  archived in Dash, with Undo. Closing the task is the step after a merge, and a task that is not
  Radar's is closed by the person's click, never by itself. Which step each item was last seen at is kept per
  vault on this machine (`holi:radar:focusSteps`, `seenStepsOf`): an item seen for the first time,
  or moved by the person's own steering, is no return, only an open task; a step that stands as a
  return keeps what it was until the return is opened or dismissed, and an item no longer open is
  forgotten (a snoozed one too, so a step it moved to while snoozed is not a return). Three show
  (`RETURN_SLOTS`), the rest counted under them, shown on asking. A returned task takes no open
  slot until its card is opened or dismissed; then it is an ordinary open task again if the ball
  is on the person. Each return has a key (the item, its Dash task's state and since when; the
  item, its step and when the step's note was written, so a review that fails again comes back
  again; whose turn the step is, so a step that turns to the person comes back then; the command's
  session and state; the question), and what is opened or dismissed is kept per vault
  on this machine (`holi:radar:focusDismissed`, the newest three hundred), so the same return does
  not stand again while the next one for the same item does. A command that came back is known
  to this run only (`commandsDoneAtom`); what it did is a receipt.
- **The chat**, at the bottom right, about 360 pixels wide like the rest of that column: the
  scope's conversation (`conversation.tsx`, the agent's own terminal) and its input
  (`chat-input.tsx`), for adding, changing, splitting, snoozing, closing and correcting tasks and
  cases. It stands folded to its header while the scope has no conversation, until the person
  opens it; a word with no item goes to the conversation, and a slash command acts on the task
  that is expanded. [Ask Radar](#ask-radar) describes both.
- **Steering** (`use-flow.ts`), in the step menu the step line opens (`step-line.tsx`): the task's
  whole path as a choice of one (the person's own steps among it, the step it is at checked), so
  any step is one choice away, forwards or back, however far (`radar.step` with that step); Skip a
  step ▸, each of the workflow's steps checked while it is in the path, unchecked to skip it
  (`skip`) and checked to bring it back (`unskip`); Add a step… (a dialog asking what has to happen
  first, `add-step-dialog.tsx`, `add`); on a step of the person's own, Remove this step (`remove`);
  and Not code work (`radar.workflow` with `plain`). The chat's slash commands steer the same ways,
  next and back among them. Nothing main would refuse is offered (`skipChoicesOf`): with nothing
  after the step (`flow.last`) the step it is at cannot be unchecked and there is no Remove this
  step (the card's Done is the way out), and the workflow's last step left in the path cannot be
  unchecked. One change at a time per task, whichever part asks (this menu, the card's menu, the
  guess line, the add-step dialog, the chat's slash commands share one guard per task): another
  while one is under way does nothing. The step it lands on is marked seen, so it does not come
  back as a return. Waiting on someone…, in the card's menu, asks who has to tell the person more
  (the item's own person written in) and snoozes it until they write (`radar.snooze` with
  `untilPerson`, `needs-info-dialog.tsx`).
- **Undo**: a change made from Focus (a snooze, Done or Not mine from a card's menu, a step or
  workflow steered from the step menu, a step skipped, brought back, added or taken out, Mark tested, Mark done, an
  answer to Radar's guess, a slash command in the chat) is the person's own (`by: 'you'`,
  with its scope), so it leaves a receipt;
  a toast says what happened and, while the receipt can be undone, offers Undo (`radar.undo`,
  `renderer/undo-toast.ts`).

## Ask Radar

The Radar chat is where the person tells Radar things. Beside the Overview and Time it is docked on
Radar's right (`renderer/radar-chat.tsx`, `RadarChat`, its size `chatSizeAtom`, kept on this
machine), folded to a rail, open, or wide: top to bottom, [Next up](#next-up) for the chosen
scope, the scope's conversation, and one input. Folded, the rail says when a conversation or a
command waits on the person and opens on it. Its regions stack and never overlap, however short
the window: Next up keeps its size, the conversation the rest and never less than a few lines (its
header alone while folded), the input pinned at the bottom. In [Focus](#focus) the same
conversation and input stand at the bottom right, without Next up, for adding and changing tasks.

**Scopes and conversations.** A conversation belongs to a scope (`ScopeId`): Everything, a
project, or a case. There is one per scope (`renderer/threads.ts`, `shared/threads.ts`), a
background session of the vault's agent (`AgentService.begin`) kept on this machine per vault by
scope (`holi:radar:threads`, checked as it is read back). Longer talk is about a case or a project,
not one item, so a conversation follows the scope rather than the item. Its first turn is a brief
(`threadPrompt` in `renderer/assistant.ts`) that names the scope and lists its open items compactly
(id, title, why), then the commands and the rules below, then the person's word. A word while it
runs is its next turn (`AgentService.message`). Its own terminal shows above the input (the agent
service's `Window`, `renderer/conversation.tsx`), folding to its header; Holi draws around it and never redraws it. A
conversation is forgotten when its session ends (the next word starts a new one), and forgotten
when its scope goes (a case closed, a project gone), its session stopped only while idle: one
mid-turn is left to finish. A session counts as ended only when this window saw it run in this
vault (`sessionWatchAtom`, per vault) and the agent, having listed the vault's sessions since it
opened (`sessionsLoadedAtom`, set by `radarVault`), lists it no more: until that list comes, after
a vault switch or a reload, every session looks ended. Everything's conversation is never
forgotten for an ended session; its next word starts a new one in its place. The older chats fold
in once Radar is read and the agent has listed the sessions: the one Radar chat
(`holi:radar:chatSessions`) becomes Everything's, and a chat about one item
(`holi:radar:itemChats`) becomes the conversation of the project or case the item is in when that
scope has none; the rest have nowhere to go, so their sessions are stopped while idle and they are
forgotten. One still mid-turn is left running and stays kept, to fold again once it is idle.

**One input** (`renderer/chat-input.tsx`), with a scope chip that reads and sets the scope Focus's
rail chooses (`scopeAtom`; ⇧⌘O opens it) and what it is about, shown above the field: docked,
Next up's item; in Focus, the scope's conversation; either way an item "This is wrong" points it
at, or a question Radar asked that came back. What is typed goes, first match wins:

- A slash command goes straight to the capability as the person's own (`by: 'you'`), with no agent
  run: `/snooze <when>` or `/snooze until <item id | @person | event>`, `/wake`,
  `/done [why | note]`, `/correct ball <me | name>` or `/correct next <step>` (`radar.correct`),
  `/dash [what it should know]` (with words, to the item's Dash task as its answer when it waits on
  the person, as below), `/next` (`shared/slash.ts`). The item's path has four more, each a
  `radar.step` or `radar.workflow` call as the card's menu makes it (`useSteer`): `/skip <step>`,
  `/step <next | back | step>`, `/add <title>` (a step of the person's own before the current one; one pair of quotes around the whole title is dropped)
  and `/workflow <code-change | plain>`; a step is named by its id or its title. A menu (the stock
  `Command`) offers them while only the verb is typed; Enter on a bare verb runs it, except
  `/snooze`, `/correct` and the four about the path, which it completes for what follows. In Focus, with no item picked, it acts on the
  open task that is expanded. A toast says what it did, with Undo while it can be taken back.
- With a question picked, its answer: to the conversation of the question's scope, as "Your
  question … My answer …", after which the question goes (`radar.answered`) and the input is
  about Next up again.
- About an item whose Dash task waits on the person (it asked, or finished its turn), the answer to
  that task (`radar.dash` with `task`).
- About any other item, a **command** (`renderer/commands.ts`): a background session of its own
  that opens no tab, briefed with that item alone and the word last (`commandPrompt`). It acts and
  stops; once its turn is over (it worked, then went idle; its run settled; or it stands idle a
  minute after it was sent, `COMMAND_GRACE_MS`, which is how a turn that ran unwatched ends) the
  session is stopped and forgotten, and one the agent no longer lists is forgotten. The commands
  are kept on this machine per vault (`holi:radar:commands`, checked as read back), so one left
  running by a reload, a vault switch or Radar closed is stopped once Radar is back. While it runs
  its item is no open task in Focus; one that asks a permission comes back there, and the
  conversation's header offers it (A command asks your permission), opening its terminal in the
  conversation's place. One whose turn is over comes back in Focus too. Burst triage is one-line
  words about many items, each wanting an action, not a chat to revisit, so a word about an item
  is a command.
- With no item, the scope's conversation; Enter on an empty field asks it for an overview.

**What the briefs say.** An imperative is acted on at once, without asking, when `holi radar undo`
can take it back; the assistant asks first only before something leaves the machine (a mail, a
message to a Dash task or anyone, anything outward). People leave "Should I run it?" unanswered,
and expect their word to be the yes. The briefs list the verbs with their arguments, the
`--why` values (`finished`, `not-mine`, `not-a-task`, `elsewhere`, `instead`), the conditional
snooze (`--until-item`, `--until-person`, `--until`), `wake`, `correct`, `undo`, `ask`, `help`, and
say to read with `holi radar list --brief`, never the full list. Each item with a workflow says
where its path is, compactly, in the conversation's list, the command's facts and `radar list
--brief` alike (`pathText`: "Review 3/6 · own: x:estimate · skipped: test · guessed"). They teach
changing one task's path too: `holi radar step <id>` with `--to`, `--skip`, `--unskip`, `--add
'<title>'` (`--before <step>`; the title one shell word in single quotes, as the scope is),
`--remove`, `--done` or `--tested`, and `holi radar workflow <id> <code-change|plain>`, with a
short table of what the person says and the command it means ("skip the preview, it's backend
only" is `--skip test`; "this needs an estimate first" is `--add 'Estimate'`; "go back to
build, the review missed X" is `--to build`, and the Dash task is told what was missed only when the
person asked to send it; "this isn't code work" is `workflow <id> plain`; "it needs more
information from Anna" is `snooze <id> --until-person "Anna"`). A path change is undoable, so it is
made without asking, with one exception: moving a task onto Review or bringing Review back asks for
a review, and Radar's review is a message to its Dash task, an agent, so the chat does it only when
the person asked for a review, and Radar then waits for the person to start it (the hold, in
[Workflows](#workflows)); it touches only the task the person named (in a command, that item; in a
conversation, when it is unclear which task, the agent asks with `holi radar ask` and stops); and
`holi radar act` (opening a pull request, merging) runs only when the person's message says so in
plain words. Every change carries
`--by chat --scope '<scope>'`, the scope one shell word in single quotes whatever a project is
called, so it leaves a receipt the person can undo. A question only the person can answer is
recorded with `holi radar ask '<scope>' "<question>" [--itemId <id>]`, which brings it back in
Focus, and the run stops instead of waiting at the end of a chat nobody reads. A conversation's
brief opens by saying what the chat is for: adding, changing, splitting, snoozing, closing and
correcting Radar's tasks and cases, `holi radar add` among its verbs. The agent's own permission
prompts still ask before each command.

**Keys** (`renderer/use-chat-keys.ts`), live while the input is on screen: / puts the cursor in
the input, outside a text field and the terminal; ⇧⌘O opens the scope picker. Neither is in the
shell's table or the menu ([keyboard shortcuts](keyboard-shortcuts.md)); the scope chip names its
key in its tooltip.

### Next up

Atop the docked chat stands the one item to take now (`renderer/next-up.tsx`, `shared/next-up.ts`), so
there is always an answer to what is next: the first of today's plan, then Now, then Next, with
arrows to step through that queue and its place in it. Next starts with the front of every open
case whose turn is the person's (`withCaseFronts` in `shared/cases.ts`, applied as main builds the
payload, so the board and `holi radar list` agree): of each strand (`threadsOf`, the one that
unlocks the most first), the step that
can move now and waits on the person, taken out of Next, Later or the agent asks, once, its reason
"Your turn in <case>: <who> is waiting". A case knows whose turn it is where its item alone does
not: a reply owed with no due date would otherwise sit among the leftovers. Next grows to hold
every front; what no longer fits goes first in Later. Above the card, the project the item is
in, and the case it is part of when it is, which opens that case's sheet. It is the item's own card, so everything
is one click from there: send it to an agent or a Dash task, snooze, close, close with a note,
open it. Above it, where the ball is across everything open in the chosen scope: how many are on the person (all of
Now and Next, case fronts and the rest included, less what an agent is at), how many Dash tasks
stopped and ask them, how many an agent is working on, how many are with others.

Next up keeps to the chosen scope: only the queue's items placed in it (by `scopeOfItem`) are
stepped through. The card's item is what the chat's input is about until another is picked
([Ask Radar](#ask-radar)); an item picked otherwise shows here, at its place in the queue or,
outside it, in the queue's place as Picked. Beside where it belongs, "This is
wrong" points the input at the item with `/correct ` written in, for whose turn it is or its next
step, a fact the person otherwise corrects again and again.

## What the person touches

- **The Radar app** in the dock, in three tabs, Overview, [Focus](#focus) and Time; the Radar chat
  on the right of the Overview and Time. Overview: New task and New project, the source
  strip, the focus block while one runs, the curator's suggestions, then the projects in order or
  every item by priority (the agent chats' asks a band of their own), Later, Closed this week and
  Set aside. Time: the week (Time and the week).
- **Each card** says at a glance how urgent it is and who it is between, one badge of each at most
  (`renderer/item-badges.ts`): Overdue, Due today, Due tomorrow, Due on a day, Urgent or Pinned; and
  Answer, Review for, a person waits, Chase or Waiting on, by name; and Stale, quietly, for what
  lay untouched two weeks. Its line under the title says why it stands there, why it waits when
  that says more (the snooze condition), and ends with where the fact came from and when (its
  `origin`, "Mail · 2h ago"; else how long ago the item last moved).
- **An item opened whole**: its title opens a side sheet (`renderer/item-sheet.tsx`) with the title
  uncut, its badges, why it stands there, and at its top a button that opens where it came from
  (`useOpenSource`: the place the card's Open goes, except that a chase opens what it was read
  from, the conversation say, rather than a message to write; a Dash task in Dash), then what Radar
  knows of it (who, due, project, repository
  and branch, state, how long it takes), and its full text, read from the source when opened and
  never kept (`main/details.ts`, `radar.details`): a task's description, the part of the note a
  checkbox stands in (heading to heading), a meeting's minutes, the mail thread's last three
  messages, a pull request's or issue's description on GitHub, and for a conversation's card (or
  what it waits on) how it was made: what the reading said and when, what got done and decided,
  and the conversation's last six turns from its transcript, each cut to its useful end, with Copy
  the command that resumes it (`cd '<folder>' && claude --resume <session>`, since Claude Code
  finds a session by its folder). Markdown is shown formatted, task
  boxes included, through the safe `MarkdownText` (never HTML); a mail stays plain text. Dash, the calendar, branches,
  Discord and connected tools have nothing beyond what the item says. The sheet carries the card's
  actions and closes when the item leaves the list.
- **Each item**: open it where it lives (`renderer/open-item.ts`: a mail in the system's Mail app,
  not Holi's, on its newest message (`radar.reveal` asks `google.messageIds` for the thread's
  Message-IDs and opens `message://<id>`; Mail finds it only where the account is set up), an
  invite in Calendar on its day, a note or meeting in its tab, a web page in the system's browser,
  where the person is signed in; a conversation's card the conversation itself, through
  `radar.conversation`: its Dash task in Dash when it is linked to one or Dash has one on its
  branch, otherwise the Claude app on the session (`claude://resume?session=<id>`, which takes in a
  session that ran in a terminal), never an agent of Holi's). Along the card's bottom, Close with a
  note on the left, and on the right that open, Send to an agent, Snooze (3 hours,
  tomorrow, Monday, next week), a menu with Focus on this, Move to project, Add to case, Waits
  for, Pin, This is wrong (the chat's input on it with `/correct ` written in, the docked column
  opened if it was folded) and Drop ("not mine"), and Done last; the sheet's footer has the same. Done, Snooze and Drop each
  offer Undo. Done ticks a note's checkbox or completes a task file;
  for anything else it hides the item until something new happens there.
- **Write to whom a chase waits on**: a follow-up, or an item waiting on someone, with no place of
  its own (a conversation's "Waiting on Syddjurs") has Write to <who> in place of Open, with Google
  on. It finds the address in the person's own mail (`radar.contact`, `main/contact.ts`): the words
  of who it waits on that name someone rather than a role ("the Syddjurs admin" is `syddjurs`,
  `shared/contact.ts`), Gmail's threads to, from or copied to them, the addresses on their newest six
  counted, and the address book beside them. The address matching most of the words wins, then the
  one mailed most, never a no-reply. The system's mail app opens a new message to it, otherwise
  empty (`mailto:`); with no address found it opens to no one and says so. Mail's own
  follow-ups open on their thread instead, where the answer belongs.
- **The status tray**: while a block runs, its time left; else the next thing, or a warning naming
  a source that is not current (which the window still shows during a block).
- **Notices**: once a day after the morning hour, the day's first three (asking for a plan when
  there is none; skipped during a block); a block's end; and something urgent
  someone handed over (a mail, a Discord message, a task) the moment it arrives. A native
  notification while Holi is not in front; in front, a toast in the window with Open.
- **The agent**: the shipped `radar` skill and `holi radar list | cases | add | addProject | done
| snooze | wake | correct | drop | pin | place | after | caseItem | caseDone | focus | focusEnd |
plan | week | people | log | undo | ask | answered | help`. `holi radar help` lists every verb
  with its arguments and the values they take (`done --why`, the snooze forms, `--by`, `--scope`),
  from the capabilities' own CLI specs, so an agent need not discover them. `holi radar list
--brief` is the same order in under 8 KB, one short line per item with its id, each band capped
  and what it leaves out counted; the full `list` also shows the agent asks and the open questions.
  `list` is allowed unasked; the rest ask, as any command does.

## State

`.holi/state/radar/state.local.json` (`main/store.ts`): each source's signals, health and cursor,
triage's verdicts and tries, the person's overrides, the last eight days' attention and how far each
transcript was read, the week's meetings, the focus block and its log, today's plan, and the
month's closed items (the record of everything closed is in the vault, under Finished work), the
curator's placements, the order it gave items (After), waiting suggestions and the ones declined (a declined case with its items), the
person's own placements and their word on what an item waits for, their corrections, the questions
asked of them (a correction, and a question about one item, kept a month after the item went, as
an override is), the receipts of what Radar changed with how to undo each (Receipts), what each case's items were when the keeper last read it, and the workflow step each item is at (Workflows; kept a month after the item went, as an override is). Local by its name and inside machine
state, where no vault app may read it, since it holds message text until triage has read it. A
broken file reads as empty: every source sweeps again within minutes, so it costs only snoozes and
pins. The newest notes the person left as they closed items stay for the tidy-up. Conversations keep their last reading by session and how far each transcript was read, in
bytes, so a broken file reads the last two weeks' conversations again. The Discord token is `userData/radar-discord-token.enc`.

## Settings

All machine-local: the Discord user id and channels, the mail query, the connected tools' config
and rules, the triage model (which also reads conversations), the model for the tidy-up, the case keeper and new tasks, the folder new tasks go in, the morning hour (-1 for never), the
limit on projects at once, and on open items per project. The bot
token has its own section, and so does the conversations hook, which lives in the person's Claude
Code settings rather than the vault's.
