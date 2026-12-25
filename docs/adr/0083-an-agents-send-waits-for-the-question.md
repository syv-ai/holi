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

- Ask Claude Code itself, with `claude doctor`, at each command. That takes a second or more each
  time, and its answer is text for a person.
- Its published schema. It has the keys, but says itself that it can lag behind a release.
- A small check of our own, made from what Claude Code reports about wrong values. It stops being
  right when Claude Code starts to accept a new kind of value.
- That small check, and `claude doctor` only where the check would refuse.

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
- hooks are on: of the local file, the shared file and the settings in the agent's own folder, the
  first that has `disableAllHooks` has it `false`, or none has it. This is Claude Code's own order;
- `.claude/settings.json` or `.claude/settings.local.json` is a file Claude Code accepts, and has the
  `PreToolUse` hook for `Bash` exactly as Holi writes it;
- the script is there, and its content is a version Holi shipped that asks about this command
  (`shippedStanding`, from the hashes in `shipped-history.json`). Windows line ends and a missing
  newline at the end make no difference, here and in an update.

**A settings file Claude Code does not accept counts as absent**, because Claude Code leaves out the
whole file and still reads the other one. The same goes for a file that is not JSON or that cannot be
opened. When no other file has the hook, the refusal names the file that was left out. Such a file
still refuses when it has `disableAllHooks` other than `false`, or is not JSON and mentions it, in
case Claude Code reads it after all.

**Main's own check comes first, and Claude Code has the last word on what it finds.** The check
covers the type of each top-level key for which Claude Code 2.1.358 rejects the file on a wrong type
(`settings-types.json`), the shape and the known values under `permissions`, and the shape of
`PreToolUse` and `PermissionRequest` hooks (`rejected-settings.ts`). A key it does not know is no
reason to refuse. Before main refuses because of this check, it runs the installed Claude Code's
`claude doctor` on that file (`doctor.ts`), and a file that passes there counts.

- It runs on a copy of the file in a temporary folder, with a home folder and a configuration of its
  own, no credential, and only Holi's Node on the `PATH`. In such a folder it starts none of the
  commands the settings name, needs no sign-in, and does not test the network.
- Beside the copy lies a file that Claude Code is known to reject. Only when the report names that one is it an
  answer about the copy. A line that says Claude Code left out a single entry does not count against
  the file.
- An answer is kept in memory for the text of the file and the version of Claude Code. A run took one
  to two seconds. After eight seconds, or when the report cannot be read, main refuses.

Main follows links here as Claude Code does, also out of the vault, since the question is whether the
agent runs the hook. Seeding does not follow those (ADR 0080). The permission rules do not count:
the hook is what asks every time. The agent plugin reads the settings, which are its files, and
answers through `agent.wiredHook`; the Google plugin judges the script, which is its own. An answer
that does not come is a refusal.

**Settings belong to the folder a session was started in.** Claude Code reads the shared file from
that folder alone, not from one above it, and a worktree has its own.

- A session Holi started runs in the vault's folder. Its credential says it is one. A command may run
  in the vault's folder or any folder inside it. Outside the vault and in another worktree of it, the
  command is refused, since those folders have settings of their own. When git cannot tell which
  checkout a subfolder belongs to, main refuses.
- For any other session the command has to run in the vault's own folder. A subfolder, a worktree and
  a command that names the vault from elsewhere are refused.
- The agent's own folder is the one Holi keeps for the vault in the first case, and the person's in
  the second (`CLAUDE_CONFIG_DIR` as Holi's own process has it, or `.claude` in the home folder).

**Who asks for the send decides whether the check applies:**

- A person in Mail or Calendar comes through the UI door and is not checked. Neither is a scheduled
  send when its time comes: the person confirmed it in Mail, or was asked when an agent scheduled it.
- Every command line is checked, except a command the person said yes to in Pi (below). Main cannot
  tell a person's terminal from an agent running in it.
- Claude Code sessions, those of automations and Holis included, use the vault's credential.
- So do Codex sessions. Codex has its own approvals, which Holi leaves as they are, and the check of
  the vault's files applies as well. A Codex job reaches no `holi` command
  ([ADR 0061](0061-a-run-is-told-only-the-commands-its-agent-reaches.md)).
- An agent that does not declare `asksFirst` in `provider.ts`, which is Pi and any agent a person
  added, gets a second credential in a folder of its own (`unasked`). Main refuses these commands
  from it whatever the vault's files say. It can prepare a draft, and the person sends it. In a Pi
  terminal session Holi asks in Pi itself, and main accepts the one command the person said yes to
  ([ADR 0084](0084-pi-asks-through-holis-extension.md)).

**The refusal is the command's error.** It says what is missing, names the file, gives the step that
puts it right and says that the person can send from Mail. Nothing appears on screen.

**The script carries its revision** (`holi-revision`), which `pnpm --filter @holi/desktop
shipped-history` sets when it adds a changed version. A script main does not know, with a higher
revision than its own, counts as one from a newer Holi. It is refused as well, and the step is to
update Holi, or to bring back Holi's file when Holi is up to date. The number only chooses that step; it never makes a script count as shipped.

**Holi's terminal tabs have Holi's own Node last on the `PATH`**, as its sessions do, for the hooks an
agent runs there. In zsh and bash, on macOS and Linux, it stays last after the person's own shell
files have run. In other shells a folder those files append comes after it.

## Consequences

A vault created by an earlier Holi keeps sending with the script it has, when that version asks about
the command. When it does not, the refusal says to run `holi skills update`, which brings the current
one. The update also wires the hook again where a person took it out.

In a vault people share, the first of them to get a Holi with a new hook brings it to the others. An
agent of someone on the earlier Holi is refused until that person updates.

An agent someone starts outside Holi sends only from the vault's own folder. Reading and drafting
work from everywhere, as before.

A new kind of value that Claude Code starts to accept costs one run of `claude doctor`, and then
counts. When Claude Code gives no answer the refusal names the key, and updating Holi is one of its
steps.

A script a person changed is refused, since Holi cannot tell what it asks. So is a hook entry with
other options. A script that this machine recorded and a person deleted stays deleted on update
(ADR 0010); it comes back from the vault's git history.

A Holi's run or an automation on Pi leaves mail as a draft.

Known limits:

- The check reads files. It covers the files named above, and not an answer given in the agent,
  settings an organisation manages, or a value inside a key that the check does not look at.
- The check comes before the command runs, so a file changed while it runs is not seen.
- The check covers the folder of the command and the files above, whichever session it is.
- The check does not look at how a terminal outside Holi is set up.
- The check covers Claude Code's settings. Codex's approvals are Codex's own.
- The credential guides a cooperating agent, as the hook does. It is not a sandbox.
