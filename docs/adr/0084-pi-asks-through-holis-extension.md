# 0084: Pi asks through an extension Holi passes at launch

- Status: Proposed
- Date: 2026-12-25

## Context

Main refuses an agent's send while Holi cannot tell that the person is asked
([ADR 0083](0083-an-agents-send-waits-for-the-question.md)). Claude Code asks through the hook in the
vault's settings. Pi reads neither those settings nor hooks, so everything Pi wrote stayed a draft.

Pi 1.10 loads an extension file named with `--extension <path>`. An extension sees each tool call
before it runs, can put a question to the person, can change the call and can block it. Pi blocks a
call when the extension fails on it. A path given this way loads whatever the project-trust decision
is, also under `--no-extensions`, and again on `/reload`, `/new`, `/resume` and `/fork`.

A question in Pi takes the keyboard as soon as it opens. People type their next message while Pi
works, so a question can open in the middle of a sentence.

## Options considered

Where the extension lives:

- Seeded in the vault under `.pi/extensions`. It puts the vault behind Pi's trust prompt, reaches new
  vaults only, and is the vault's to change.
- Holi's own file, passed at launch, as the vault's skills are
  ([ADR 0044](0044-vault-skills-reach-pi-at-launch.md)).

What decides that a call reaches someone:

- A list or reader of the extension's own. Two gates would drift apart.
- The script Claude Code's hook runs, from Holi's own copy.

How the person says yes:

- A list with No first, as Pi asks elsewhere. Letters move the choice and Enter confirms it, so a
  sentence being typed can say yes.
- A fixed word. It can be the end of a sentence too.
- A number made for each question. What was typed before the question opened holds it only by a
  rare chance.

What the question covers when a command does more than one thing:

- Show all of it and ask once. Holi would have to read any shell text without a mistake.
- Ask only about one plain command, and send the rest back to the agent to run in parts.

How main knows that the person was asked:

- The session's credential says it was started with the extension. It would also cover what the
  extension did not see.
- A credential for approved commands that lasts as long as Holi runs. It would outlive the command
  the person saw.
- An answer that main keeps for the one command, and that is used up by it.

## Decision

**A plugin declares its gates** (`toolGates` in `plugin-api.ts`): the tools a gate looks at, as Claude
Code's hook matchers name them, its script, and what the agent can do instead. The script takes
Claude Code's hook input and gives its answer. Google declares the send gate it also seeds. The agent
plugin gets the gates of the plugins running in the vault from `ctx.toolGates()`, and knows Pi. It
does not know Google, and with no gates it passes no extension.

**Each Pi terminal session gets the extension**, written at that launch (`pi/ask-first.ts`). A fenced
session, an RPC run and a Holi's or an automation's run get none, and mail stays a draft there.

**The extension runs the gate before each tool call it matches.** Pi's `bash` and `powershell` are the
gate's `Bash`; other tools keep their name. Calls a `codemode` script makes pass the same way. Pi
shortens a long MCP tool name, which can cut off the word the gate looks for, so a tool the gate
matches is always asked about when its name is shortened. A call the gate denies is blocked.

**Holi asks about one plain `holi` command at a time.** It is a `bash` call of its own, with every word
written out and any text in a here-document with a quoted tag, as the shipped mail skill writes it.
Any other form of a command the gate asks about is blocked, and the agent is told to run it that way.

**The question shows the command as it will run**, then the gate's own text, then how to answer.
Characters that a terminal acts on or does not show are written as codes. Only the message text is cut
to fit, with a line that says how much is left out. When the rest does not fit in the window, the call
is blocked and nobody is asked. For an MCP tool the question shows its name and arguments, and only the
longest argument is cut. Questions come one at a time.

**Yes is a number that the question shows, typed and followed by Enter.** It is new for each question.
Everything else is a no: other text, Enter alone, Escape, a stopped turn, and a mode without a
terminal. A no blocks the call, with a reason that names the draft.

**A yes is good for that command only, once, for two minutes** (`bridge/answers.ts`). The extension
gives main the command's words and its whole text, also what the question cut. Main takes them only
while that terminal session is open and a plugin with a gate runs, and sends only when the command that arrives has the same words
and the same text. Otherwise it refuses, as it does for any agent that cannot ask (ADR 0083). Neither
the transcript nor the model gets the answer.

**Without an answer from the gate, a shell command runs as any other in the session**, and main refuses
it if it turns out to send. So a gate that fails does not stop other work. Any other tool the gate
matches is blocked, since nothing of Holi's stands behind it.

## Consequences

Pi may send from a terminal session after a yes, also in a vault whose Claude Code hook is out of date
or taken out.

When the extension cannot be loaded at launch, Pi does not start and says why. When it cannot be loaded
later, on `/reload` or `/new`, Pi says so, the session goes on, and main refuses its sends as before.

A person who types on while a question opens answers no with their next Enter, and the part they typed
into the question is lost. The agent leaves a draft or asks again.

When Pi runs several calls at once, it starts them after the last question. A yes that waited too long
by then is refused, and the agent has to run the command again.

A send a person types in Pi with `!` is refused, as main cannot tell it from the agent's. The person
sends from Mail or their own terminal.

An agent on Pi that writes a send in PowerShell, or together with other commands, is asked to write it
again. Each shell command in a Pi terminal session starts the gate once, as in Claude Code.

The gate asks for every `holi google api` call that is not a `GET`, and for the help of a sending
command. So changes a person can undo, such as labels, need a yes in a Pi terminal session too, each
one by itself, where Pi made them without a question before. Claude Code asks for the same calls.

Known limits:

- The gate knows a mail tool of an MCP server by its name, as with Claude Code. Those tools do not
  pass through main, so the question is all Holi has there.
- A yes covers the words and the text of the command. What those words name, such as a saved draft, an
  attached file or a thread's recipients, is read when the command runs, as in Claude Code.
- Extensions the person added to Pi are theirs, and Holi does not look at them.
- The body of `holi google api` can name who a call reaches. When it is long, the question shows only
  its start and says how much is left out.
- The gate's own text is written for Claude Code and can say that the message text is not shown, where
  the question shows it.
- Not run on Windows. The gate gives no answer in a Pi that is a single Bun executable there, so mail
  stays a draft.
- The question guides a cooperating agent, as the hook does. It is not a sandbox.
