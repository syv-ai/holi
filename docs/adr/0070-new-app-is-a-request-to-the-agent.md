# 0070: New app is a request to the agent, not a scaffold

- Status: Proposed
- Date: 2026-12-23

## Context

New app made an empty bundle (`apps.init`: an `index.html` saying it was scaffolded, and an
`app.yaml`) and opened it. A person then had a page that did nothing and had to know to ask
the agent to fill it. It was offered from four places, on two paths: the Apps page, the Apps
sidebar and ⌘K went through `useNewApp`, which named the bundle `Untitled`, and the Files
menu went through the vault apps claim's `create` and the tree's own naming. On that path
main checked the folder: `apps.init` refuses a bundle inside another, under the agent's own
folders, or at a path `vaultRelPath` refuses.

The agent is a built-in part, so "no agent plugin" no longer happens. What does happen is
that this machine's default agent cannot start: it is not installed, not signed in, or the
default names an agent that was removed.

## Options considered

For what New app does:

- Keep the scaffold and open a session beside it. Two things appear for one act, and the
  agent has to be told the bundle already exists.
- Ask what the app should do and start a session that builds it. Holi writes nothing.

For where the first turn's words come from:

- Core writes them. Core would then know the vault-apps skill and `holi apps open`.
- The claim's `create.run` starts the session itself, handed the agent service. Each plugin
  that wants this repeats the start, its errors and its checks.
- The vault apps plugin gives the words and core starts the session.

For where the request is checked:

- In the renderer, where the words are built. The folder is then checked by nobody: it
  reaches the agent as a sentence, and the tree can name a folder inside an app.
- In main, before any session starts.

For how the person's text reaches the agent:

- Joined into the sentence. Text with a line break and a sentence of its own reads as part
  of Holi's instruction.
- The `<untrusted>` fence. It marks text other people wrote; this is the person's own.
- A block of its own with a random id, as a Holi's memory is written.

For how the folder reaches the agent:

- `quoteIdentifier` alone. It removes characters that do not show, so a folder whose name
  holds one (an emoji joined with a zero-width joiner) is named as a folder that does not
  exist.
- Refuse a folder the rule would alter, as a schedule's file name is refused
  ([ADR 0056](0056-a-name-reaches-a-run-as-a-quoted-identifier.md)).
- Write the name exactly, with what does not show escaped.

For when New app is offered:

- Only when the renderer knows the default agent can start. The renderer learns it once per
  vault, from a list it does not read again after an install or a failed read, and it names
  the default itself before the vault's settings have loaded. A door hidden on that answer
  can stay hidden when it should not, and says nothing about why.
- Always, and let the start say what is wrong.

For the dialog:

- The tree's name dialog (`AskNameDialog`). It belongs to the Files section, so the other
  three doors could not open it.
- The plugin dialog host (`openDialogAtom`). It cannot hold itself open while a start is
  in flight.
- One dialog of its own, mounted in the shell and opened by an atom.

## Decision

**New app asks and starts a session.** `useNewApp` (`features/apps/use-new-app.ts`) is the
one door: it answers a function that takes the folder. The Apps page, the Apps sidebar, ⌘K
and the Files menu's New all call it; the Files menu passes the folder its menu was opened
on. `NewAppDialog` has one field. A field that shows nothing starts nothing; Cancel, Esc
and a vault switch close the request and no file was written. The vault apps claim no
longer has a `create`.

**New app is always offered.** It is there whenever a vault is open and the vault apps
plugin runs, except on a Files row whose folder cannot take an app (below). Nothing in the
renderer decides beforehand whether a session can start.

**Main decides when Start is pressed, and a refusal stays in the dialog.** The start is
two calls. `apps.newPrompt` checks the request and answers the first turn or a refusal
with a code. `AgentService.start` then calls `agent.start` naming no agent, and main reads
which agent the default is from the vault's settings. That is now the rule of `agent.start`
itself: no agent named means the default main reads, where it used to mean Claude Code. The
service names an agent only when one was picked for new sessions (`pickedProviderAtom`,
which nothing sets today). That agent's own start is what refuses when it is not installed
or cannot run, with its own words. A refusal from either call, or a start that throws,
shows on the footer's status line with the text kept. The session keeps the agent's own
permission prompts; no flag is added. Main builds the turn and the renderer carries it to
`agent.start`, which takes any first turn on the UI door as it always has; the order of
the two calls is the dialog's, not something main enforces.

**The request is checked in main.** `newAppPromptOp` (`src/plugins/apps/main/ops.ts`)
refuses a text that shows nothing (`showsNothing`), a text longer than `NEW_APP_ASK_MAX`
after trimming, and a folder an app cannot be made in. The folder rule that needs no disk
is one function, `appParentRefusal` in `packages/shared/src/app-bundle.ts`: the folder
must be a vault path as the vault writes it, outside any `.app` folder and the agent's own
folders (`isAppBundlePath`, the rule `apps.init` has), and its name must be one that can
be told exactly (below). Main then asks the disk through `exactPath`, so the folder must be
a real folder at exactly that path; a link and another spelling of its case are refused.

**The door does not offer what main would refuse without the disk.** The Files menu reads
the same `appParentRefusal` and leaves New app out on such a row, so the person is not
asked to write a request that cannot start. The + and ⋯ menus above the tree are not about a
row: with such a folder selected they ask for the vault's root, as the other doors do. Main
keeps every check.

**What is written is kept until it starts.** The text is a draft per vault, in memory.
Cancel, Esc and reopening from any door keep it; a second New app while the dialog is open
changes nothing; a started session clears it. The field is read-only while a start is under
way, so nothing is typed that the session did not get. The dialog says when the text is past the
bound and by how much, and does not cut it.

**A session that may still run is told in its vault.** A vault switch during the start makes the
agent's service stop the session. When it cannot confirm the stop, the answer is kept for the
vault it was started in, in memory, and a toast there says so and offers to open the session,
as Mail's catch-up does. Unlike catch-up, another start is not held back: New app can be asked
for many apps, and the dialog has no way to stop a session.

**The person's text is data.** `newAppPrompt` (`src/plugins/apps/shared/new-app-prompt.ts`)
puts it in a `<request>` block whose opening and closing tags carry the same random id
(`fenceId`), with any tag of that name inside it defused (`defuseTags`).

**The folder is named exactly or refused.** It is written with `quoteIdentifier` and
called an identifier, since a folder's name in a shared vault is someone else's text.
`appParentRefusal` refuses a folder that rule would alter (`isWholeIdentifier`) and one
whose path holds a `request` tag, which the prompt would defuse; the words say to rename
it. A quoting that writes such a name exactly would make the first refusal unnecessary;
one is proposed in pull request 1490 (`quoteExactIdentifier`) and is not on main.

## Consequences

Nobody can make an empty app from the UI. `holi apps init` and Finish this app still
scaffold.

On a machine whose default agent cannot start, New app opens, and the person learns why
only after writing the request. The draft is kept while Holi runs, so the text survives
Cancel; it does not survive the restart some of the agents' own words ask for.

A refusal that needs the disk (the folder was removed, or is a link) still comes after the
writing. The way on is Cancel and New app from another row; the draft comes along.

A row whose folder's path holds a character that does not show, or as a whole starts or ends
with a space, has no New app in the Files menu until the folder is renamed.

`agent.start` with no agent named now starts the vault's default, for every caller. The
callers that name none are the agent's service: New app, the skills update, Google's mail
actions and Start another session. New session, a document's session and an Ask sent to a
new session still name the agent the renderer read, so two readings of the default remain
outside this flow.

The request block and the label tell the agent the text is a description. The person is
still the one the agent works for, and nothing makes a model unable to follow what the
block says.

The three doors without a folder ask for the app at the vault's root, as the scaffold did.

The session is named with the person's text. Claude Code's `sessionName` keeps its first
line, cut.

The tree's New for a claim that does not ask for a name still looks for a free
`Untitled.app`, which is now only New meeting's path.
