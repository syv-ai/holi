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

Holi no longer uses the folder in the vault, and leaves plugin command folders out of the `PATH` it
passes on to the agents, terminals and plugins it starts. From the old folder it removes links into
its own plugin store and links to exactly an installed plugin's command of the same name, and leaves
the rest.

The folder outlives the vault's clone, so what it holds is settled when the vault opens: with
community plugins off, Holi empties it before it starts any session. Emptying it when a vault is removed
was the alternative. It would miss plugins turned off while Holi was closed, which the opening covers
too.

## Consequences

- An agent started outside Holi no longer finds these commands. This is accepted.
- A session that was running when Holi was updated can miss the commands until it is started again.
- Two vaults open at once keep separate commands, and a vault's files say nothing about what is
  linked on a machine.
- A link a person made in the old folder into Holi's plugin store is removed with Holi's own.
- A removed vault's folder of links stays in the data folder until the vault is added again.
- A link in the old folder that Holi cannot recognise, such as one to a plugin folder that has since
  been moved, stays there unused.
