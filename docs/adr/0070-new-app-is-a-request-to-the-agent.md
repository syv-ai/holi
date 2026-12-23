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
on. `NewAppDialog` has one field. An empty field starts nothing; Cancel, Esc and a vault
switch clear the request and nothing was written. The vault apps claim no longer has a
`create`.

**New app is always offered.** It is there whenever a vault is open and the vault apps
plugin runs. Nothing in the renderer decides beforehand whether a session can start.

**Main decides at the moment of the start, and a refusal stays in the dialog.** The start
is two calls. `apps.newPrompt` checks the request and answers the first turn or a refusal
with a code. `AgentService.start` then asks `agent.start` for the default agent
(`defaultAgent`), and main reads which agent that is from the vault's settings, so the
renderer's own idea of the default is not used (a provider picked for new sessions,
`pickedProviderAtom`, which nothing sets today, is still passed by name). That agent's own start is what refuses
when it is not installed or cannot run, with its own words. A refusal from either call, or
a start that throws, shows on the footer's status line with the text kept, and the person
can start again once it is fixed. The session keeps the agent's own permission prompts; no
flag is added.

**The request is checked in main.** `newAppPromptOp` (`src/plugins/apps/main/ops.ts`)
refuses an empty text, a text longer than `NEW_APP_ASK_MAX` (the field carries the same
number), and a folder that is not one an app may live in: it must be a vault path as the
vault writes it, outside any `.app` folder and the agent's own folders (the rule
`isAppBundlePath` gives `apps.init`), and it must exist and be a folder.

**The person's text is data.** `newAppPrompt` (`src/plugins/apps/shared/new-app-prompt.ts`)
puts it in a `<request>` block whose opening and closing tags carry the same random id
(`fenceId`), with any tag of that name inside it defused (`defuseTags`).

**The folder is named exactly or not at all.** It is written with `quoteIdentifier` and
called an identifier, since a folder's name in a shared vault is someone else's text, and a
tag named `request` in it is defused too. Main refuses a folder whose name that rule would
alter (`isWholeIdentifier`) and says to rename it. This moves to `quoteExactIdentifier`,
which writes such a name exactly, once that function is on main; the refusal then goes.

## Consequences

Nobody can make an empty app from the UI. `holi apps init` and Finish this app still
scaffold.

On a machine whose default agent cannot start, New app opens, and the person learns why
only after writing the request. The text is kept, so nothing is lost.

A folder whose name holds a character that does not show cannot take a new app from the
Files menu until it is renamed, or until the exact quoting lands.

Every start through the agent's service (New app, and Google's mail actions, which shared
it already) now runs on the default main reads, not the one the renderer read.

The request block and the label tell the agent the text is a description. The person is
still the one the agent works for, and nothing makes a model unable to follow what the
block says.

The three doors without a folder ask for the app at the vault's root, as the scaffold did.

The session is named with the person's text. Claude Code's `sessionName` keeps its first
line, cut.

The tree's New for a claim that does not ask for a name still looks for a free
`Untitled.app`, which is now only New meeting's path.
