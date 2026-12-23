# 0070: New app is a request to the agent, not a scaffold

- Status: Proposed
- Date: 2026-12-23

## Context

New app made an empty bundle (`apps.init`: an `index.html` saying it was scaffolded, and an
`app.yaml`) and opened it. A person then had a page that did nothing and had to know to ask
the agent to fill it. It was offered from four places, on two paths: the Apps page, the Apps
sidebar and ⌘K went through `useNewApp`, which named the bundle `Untitled`, and the Files
menu went through the vault apps claim's `create` and the tree's own naming.

The agent is a built-in part, so "no agent plugin" no longer happens. What does happen is
that this machine's default agent is not installed, or that main has not yet said which
agents are.

## Options considered

For what New app does:

- Keep the scaffold and open a session beside it. Two things appear for one act, and the
  agent has to be told the bundle already exists.
- Ask what the app should do and start a session that builds it. Holi writes nothing.

For where the first turn's words come from:

- Core writes them. Core would then know the vault-apps skill and `holi apps open`.
- The claim's `create.run` starts the session itself, handed the agent service. Each plugin
  that wants this repeats the start, its errors and the check that an agent can start.
- The surface gives the words (`Surface.newPrompt`), pure, and core starts the session.

For how the person's text reaches the agent:

- Joined into the sentence. Text with a line break and a sentence of its own reads as part
  of Holi's instruction.
- The `<untrusted>` fence. It marks text other people wrote; this is the person's own.
- A block of its own with a random id, as a Holi's memory is written.

For when New app is offered:

- Whenever an agent plugin runs. That is always.
- When the renderer finds the agent's service. Same.
- When main has answered that the default agent is installed.

For the dialog:

- The tree's name dialog (`AskNameDialog`). It belongs to the Files section, so the other
  three doors could not open it.
- The plugin dialog host (`openDialogAtom`). It cannot hold itself open while a start is
  in flight.
- One dialog of its own, mounted in the shell and opened by an atom.

## Decision

**New app asks and starts a session.** `useNewApp` (`features/apps/use-new-app.ts`) is the
one door: it answers a function that takes the folder, or nothing when New app is not
offered. The Apps page, the Apps sidebar, ⌘K and the Files menu's New all call it; the
Files menu passes the folder its menu was opened on. `NewAppDialog` has one field. An empty
field starts nothing; Cancel, Esc and a vault switch clear the request and nothing was
written. The vault apps claim no longer has a `create`.

**The plugin gives the words, core starts the session.** `Surface.newPrompt` takes the
folder and the person's text and answers the first turn. The dialog passes it to
`AgentService.start`, the seam Google's mail actions already use, which starts on this
machine's default agent with that agent's own permission prompts and no added flags.

**The person's text is data.** `newAppPrompt` (`src/plugins/apps/shared/new-app-prompt.ts`)
puts it in a `<request>` block whose opening and closing tags carry the same random id
(`fenceId`), with any tag of that name inside it defused (`defuseTags`). The folder is
written with `quoteIdentifier` and called an identifier, since a folder's name in a shared
vault is someone else's text.

**Main's answer decides whether it is offered.** The agent's service has `startable`: true
once `agent.providers` has answered for the open vault and the default agent is in it and
installed. It is false while that loads and when it fails, so New app is absent then, in
every door. Main's `agent.start` is still what refuses a start; the dialog shows its
reason and keeps the text.

## Consequences

Nobody can make an empty app from the UI. `holi apps init` and Finish this app still
scaffold.

A machine whose default agent is not installed has no New app anywhere, and nothing there
says why. The Agents view and Settings say which agent is missing.

New app is briefly absent after a vault opens, until main answers.

A custom harness without `prompt.args` counts as installed, so New app is offered and its
start is refused in the dialog with the harness's reason.

The request block and the label tell the agent the text is a description. The person is
still the one the agent works for, and nothing makes a model unable to follow what the
block says.

The session is named with the person's text. Claude Code's `sessionName` keeps its first
line, cut.

The tree's New for a claim that does not ask for a name still looks for a free
`Untitled.app`, which is now only New meeting's path.
