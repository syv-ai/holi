# 0091: Plugin commands live in Holi's data folder

- Status: Accepted
- Date: 2026-12-26

## Context

A community plugin can give the vault's agent commands. Holi links each to a file in the plugin,
which is installed on this machine, and puts the folder of links last on the agent's `PATH`. The
folder was in the vault, `.holi/state/commands.local.d/`. What it holds is not vault content: the
links are absolute paths on one machine, they follow what that person has installed and agreed to,
and Holi rebuilds them by itself. Holi's other machine state of this kind, the vault's `holi` command
and its Claude Code settings, is already in Holi's data folder.

## Options considered

- Keep the folder in the vault. An agent started in the vault from a plain terminal could add it to
  its `PATH` by itself, but machine state stays among the vault's files.
- One folder in the data folder for all vaults. A plugin is turned on per vault, so one vault's
  agent would find another vault's commands.
- One folder per vault in the data folder.

## Decision

A plugin's commands are this machine's, not the vault's; Holi keeps them in its own data folder, one
folder per vault, `plugin-commands` beside the vault's `holi` command. It stays last on the `PATH`,
for the same sessions as before.

Holi no longer uses the folder in the vault, and leaves plugin command folders out of a `PATH` it
inherits. It removes from the old folder only links it recognises as its own, and leaves the rest.

## Consequences

- An agent started outside Holi no longer finds these commands. This is accepted.
- A session that was running when Holi was updated can miss the commands until it is started again.
- Two vaults open at once keep separate commands, and a vault's files say nothing about what is
  linked on a machine.
- A link in the old folder that Holi cannot recognise, such as one to a plugin folder that has since
  been moved, stays there unused.
