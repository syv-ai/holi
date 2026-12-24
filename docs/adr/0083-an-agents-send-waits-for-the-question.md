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

How main knows that Claude Code accepts a settings file:

- Ask Claude Code itself, with `claude doctor`. That takes seconds for each command, and its answer
  is text for a person.
- Its published schema. It has the keys, but says itself that it can lag behind a release.
- A small check of our own, made from what Claude Code reports about wrong values.

How main knows a script of a newer Holi than its own:

- Run it. A vault's file would run in main.
- The Holi release in the seed state. That file stays on one machine, and the script is synced.
- A revision number in the script itself.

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

- the command comes from where those settings apply (below);
- `.claude/settings.json` and `.claude/settings.local.json` can each be read, or are not there, and
  Claude Code accepts them. Main checks the type of each top-level key that Claude Code 2.1.358 is
  strict about (`settings-types.json`), the shape and the known values under `permissions`, and the
  shape of `PreToolUse` and `PermissionRequest` hooks (`rejected-settings.ts`). A key it does not know
  is no reason to refuse;
- hooks are on: of the local file, the shared file and the settings in the agent's own folder, the
  first that has `disableAllHooks` has it `false`, or none has it. This is Claude Code's own order;
- one of the two vault files has the `PreToolUse` hook for `Bash` exactly as Holi writes it;
- the script is there, and its content is a version Holi shipped that asks about this command
  (`shippedStanding`, from the hashes in `shipped-history.json`). Windows line ends and a missing
  newline at the end make no difference, here and in an update.

Main follows links here as Claude Code does, also out of the vault, since the question is whether the
agent runs the hook. Seeding does not follow those (ADR 0080). The permission rules do not count:
the hook is what asks every time. The agent plugin reads the settings, which are its files, and
answers through `agent.wiredHook`; the Google plugin judges the script, which is its own. An answer
that does not come is a refusal.

**Settings belong to the folder a session was started in.** Claude Code reads the shared file from
that folder alone, not from one above it, and a worktree has its own.

- A session Holi started runs in the vault's folder, and keeps its settings when a command changes
  folder. Its credential says it is one. Only another worktree of the same vault is refused, since a
  session that moves there takes that worktree's settings.
- For any other session the command has to run in the vault's own folder. A subfolder, a worktree and
  a command that names the vault from elsewhere are refused.
- The agent's own folder is the one Holi keeps for the vault in the first case, and the person's in
  the second (`CLAUDE_CONFIG_DIR`, or `.claude` in the home folder).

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

**The script carries its revision** (`holi-revision`), which `pnpm --filter @holi/desktop
shipped-history` sets when it adds a changed version. A script main does not know, with a higher
revision than its own, is from a newer Holi. It is refused as well, and the step is to update Holi.
The number only chooses that step; it never makes a script count as shipped.

**Holi's terminal tabs have Holi's own Node last on the `PATH`**, as its sessions do, for the hooks an
agent runs there.

## Consequences

A vault created by an earlier Holi keeps sending with the script it has, when that version asks about
the command. When it does not, the refusal says to run `holi skills update`, which brings the current
one. The update also wires the hook again where a person took it out.

In a vault people share, the first of them to get a Holi with a new hook brings it to the others. An
agent of someone on the earlier Holi is refused until that person updates.

An agent someone starts outside Holi sends only from the vault's own folder. Reading and drafting
work from everywhere, as before.

A new kind of value that Claude Code starts to accept is refused until the check knows it, when it is
under a key the check covers. The refusal names the key.

A script a person changed is refused, since Holi cannot tell what it asks. So is a hook entry with
other options. A script that this machine recorded and a person deleted stays deleted on update
(ADR 0010); it comes back from the vault's git history.

A Holi's run or an automation on Pi leaves mail as a draft.

Known limits:

- The check reads files. It covers the files named above, and not an answer given in the agent,
  settings an organisation manages, or a value the check does not know.
- The check comes before the command runs, so a file changed while it runs is not seen.
- For a session Holi did not start, the check covers the folder of the command and the files above,
  whichever agent it is.
- The check covers Claude Code's settings. Codex's approvals are Codex's own.
- The credential guides a cooperating agent, as the hook does. It is not a sandbox.
