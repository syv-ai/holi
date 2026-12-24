# 0083: An agent's send waits for the question

- Status: Accepted
- Date: 2026-12-24

## Context

A person is asked before an agent sends mail, answers an invitation or makes another call that
reaches someone. Claude Code asks, through the send hook in the vault's settings
([ADR 0014](0014-mail-state-and-send-consent.md)). Main holds the Google tokens, so every such
command ends in main, and main can read the same files the agent reads.

The settings and the hook are the vault's own files. A person may edit them, link them or leave
Holi's updates for later ([ADR 0010](0010-user-owned-vault-seeds.md),
[ADR 0080](0080-seeding-stays-inside-the-vault.md)).

## Options considered

What main does with an agent's send:

- Ask the person itself, in a dialog. The person would be asked twice for each mail, and Holi would
  keep a permission prompt beside the agent's own.
- Trust what seeding last did. The files may have changed since.
- Check the files at each command, and refuse while they do not show that the question is asked.

What the check accepts as Holi's script:

- Only the version this Holi ships. A vault that never ran an update would stop sending.
- Any script at that path. That says nothing about what it asks.
- Any version Holi shipped that asks about the command in hand.

How main knows an agent whose question it knows nothing of:

- A name the command sends along. Whatever runs the command chooses that name.
- The credential of the command line tool Holi gives the agent.

## Decision

**Main refuses a command that reaches someone unless it finds the question in place.** These are
`holi google send` (also `--draft` and `--at`), `reply`, `respond`, and `holi google api` for a call
that `passthrough.ts` judges to reach others. Each command says which of these it is in a required
field (`outgoing` in `capabilities.ts`), and `accountCap`, which every command on a Google account
goes through, checks it before the command runs. Reading, drafting and what a person can undo are
not checked.

**In place means, read from disk at that moment:**

- `.claude/settings.json`, `.claude/settings.local.json` and the settings in the agent's own folder
  can each be read, or are not there, and none sets `disableAllHooks`;
- one of the two vault files has the `PreToolUse` hook for `Bash` exactly as Holi writes it;
- the script is there, and its content is a version Holi shipped that asks about this command
  (`shippedStanding`, from the hashes in `shipped-history.json`).

Main follows links here as Claude Code does, also out of the vault, since the question is whether the
agent runs the hook. Seeding does not follow those (ADR 0080). The permission rules do not count:
the hook is what asks every time. The agent plugin reads the settings, which are its files, and
answers through `agent.wiredHook`; the Google plugin judges the script, which is its own. An answer
that does not come is a refusal.

**Who asks for the send decides whether the check applies:**

- A person in Mail or Calendar comes through the UI door and is not checked. Neither is a scheduled
  send when its time comes: the person confirmed it in Mail, or was asked when an agent scheduled it.
- Every command line is checked. Main cannot tell a person's terminal from an agent running in it.
- Claude Code sessions, those of automations and Holis included, use the vault's credential.
- So do Codex sessions. Codex has its own approvals, which Holi leaves as they are, and the check of
  the vault's files applies as well. A Codex job reaches no `holi` command
  ([ADR 0061](0061-a-run-is-told-only-the-commands-its-agent-reaches.md)).
- An agent that does not declare `asksFirst` in `provider.ts`, which is Pi and any agent a person
  added, gets a second credential in a folder of its own (`unasked`). Main refuses these commands
  from it whatever the vault's files say. It can prepare a draft, and the person sends it.

**The refusal is the command's error.** It says what is missing, names the file, gives the step that
puts it right and says that the person can send from Mail. Nothing appears on screen.

## Consequences

A vault created by an earlier Holi keeps sending with the script it has, when that version asks about
the command. When it does not, the refusal says to run `holi skills update`, which brings the current
one. The update also wires the hook again where a person took it out.

A script a person changed is refused, since Holi cannot tell what it asks. So is a hook entry with
other options. A script that this machine recorded and a person deleted stays deleted on update
(ADR 0010); it comes back from the vault's git history.

A Holi's run or an automation on Pi leaves mail as a draft.

Known limits:

- The check reads files. It does not see an answer the person gives in the agent, nor settings a
  person or an organisation keeps elsewhere on the machine.
- The check comes before the command runs, so a file changed while it runs is not seen.
- The credential guides a cooperating agent, as the hook does. It is not a sandbox.
