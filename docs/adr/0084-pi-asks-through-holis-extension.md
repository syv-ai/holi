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

## Options considered

Where the extension lives:

- Seeded in the vault under `.pi/extensions`. It puts the vault behind Pi's trust prompt, reaches new
  vaults only, and is the vault's to change.
- Holi's own file, passed at launch, as the vault's skills are
  ([ADR 0044](0044-vault-skills-reach-pi-at-launch.md)).

What decides that a call reaches someone:

- A list or reader of the extension's own. Two gates would drift apart.
- The script Claude Code's hook runs, from Holi's own copy.

How main knows that the person was asked:

- The session's credential says it was started with the extension. It would also cover what the
  extension did not see: a session where it did not load, another Pi started from this one, a script
  that sends, or a Pi too old to have these events. Main would need a check of the file besides.
- The one command the person said yes to gets a credential of its own.

## Decision

**A plugin declares its gates** (`toolGates` in `plugin-api.ts`): the tools a gate looks at, as Claude
Code's hook matchers name them, its script, and what the agent can do instead. The script takes
Claude Code's hook input and gives its answer. Google declares the send gate it also seeds. The agent
plugin gets the gates of the plugins running in the vault from `ctx.toolGates()`, and knows Pi. It
does not know Google, and with no gates it passes no extension.

**Each Pi terminal session gets `--extension`** with a file Holi writes at that launch
(`pi/ask-first.ts`), beside the vault's private command line tool in the app's data folder. A fenced
session, an RPC run and a Holi's or an automation's run get none, and mail stays a draft there.

**The extension runs the gate before each tool call it matches.** Pi's `bash` and `powershell` are the
gate's `Bash`; other tools keep their name, so the mail tools of an MCP server are covered. Calls a
`codemode` script makes pass the same way. When the gate asks, Pi shows the gate's own text with No
selected first. There is no answer that lasts longer than this call. No, a dismissed question, and a
mode without a terminal block the call, with a reason that names the draft. For a nested call the
question also shows what would run, and questions come one at a time.

**A yes is good for that command only.** A session starts with the credential that main refuses
sends from (`none`). After a yes the extension puts the vault's other command line tool, whose credential
is `answered`, first on the `PATH` and in `HOLI_BIN` for that command. It adds a line before the
command and does not read it. Pi changes a copy of the call, so neither the transcript nor the model
gets that line. Main accepts a send with `answered` and reads no Claude Code settings for it. It does
not check the extension file, because a command has this credential only after the extension ran.

**Without an answer from the gate, a shell command runs with the session's own credential.** So a
gate that fails does not stop other work, and main refuses the send. Any other tool the gate matches
is blocked, since nothing of Holi's stands behind it.

## Consequences

Pi may send from a terminal session after a yes, also in a vault whose Claude Code hook is out of date
or taken out.

When the extension does not load, Pi says so and the session keeps to drafts. The same holds for a Pi
without these events, and for another Pi started from the session.

A command the gate does not ask about is refused by main if it turns out to send. Claude Code's hook
has no such second step.

A send a person types in Pi with `!` is refused, as main cannot tell it from the agent's. The person
sends from Mail or their own terminal.

Each shell command in a Pi terminal session starts the gate once, as in Claude Code.

Known limits:

- A yes covers the whole command and what it starts.
- An extension the person added to Pi runs after Holi's and may change a call after the answer.
- The mail tools of an MCP server do not pass through main. The question is all Holi has there, as
  with Claude Code.
- On Windows the command keeps the session's credential in a bash that does not read drives as `/c`,
  and the gate gives no answer in a Pi that is a single Bun executable.
- The credential guides a cooperating agent. It is not a sandbox.
