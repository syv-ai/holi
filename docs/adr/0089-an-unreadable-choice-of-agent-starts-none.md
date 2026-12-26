# 0089: An unreadable choice of agent starts none

- Status: Accepted
- Date: 2026-12-25

## Context

A session, an automation, a Holi and a meeting's assistant run on the default agent
(`agentProvider`) when nobody names one. This machine's `app.local.yaml` answers it, and else the
vault's `app.yaml`. Reading settings is lenient: a file that cannot be read counts as empty
([ADR 0077](0077-a-settings-file-that-cannot-be-read-refuses-the-write.md)). So a file with one
mistake in it started Claude Code on a machine that had chosen another agent, without a word.

An approval of an automation, a Holi or a community plugin is bound to an agent, so none ran on an
agent it was not approved for. But an earlier approval for Claude Code came back to life, the
others showed as changed and could be approved again for the wrong agent, and a community plugin's
grant was withdrawn for good.

## Options considered

- Keep the last choice Holi read. It is lost at a restart, and it may be older than the edit that
  broke the file.
- Keep starting Claude Code and say so. The work and its cost have then gone to an agent the person
  did not choose.
- Refuse only for this machine's file. The vault's file can hold a default too, and falling back
  past it is the same silent change for whoever relies on it.
- Where the rule lives: at each caller, or in the one function that answers which agent is the
  default.

## Decision

A default that cannot be read is unknown, not absent, and nothing starts on it.

`readDefaultAgent` (`apps/desktop/src/main/vault/default-agent.ts`) is how main reads the default
agent. It throws `DefaultAgentUnknownError`, whose one sentence names the file and the way out, when
the file that would answer cannot be opened, does not parse, or names something that is not an
agent's id. Files are asked in order: this machine's, then the vault's. A vault file that cannot be
read does not matter when this machine names its agent.

A missing file, an empty one and one that does not name an agent, which includes a blank
`agentProvider:`, are absent: the next file answers, then Claude Code. A well-formed id of an agent
this machine does not have is a known choice, and is refused where it would start.

Naming an agent does not read the default, so an agent a person picks starts.

An approval is not used while the default is unknown, and not withdrawn for that reason. What needs
no agent to decide still counts: a community plugin that is turned off, removed or changed loses its
agent access and its runs stop, and a person can revoke it or turn an automation off.

## Consequences

One mistake in `app.local.yaml` stops every start that names no agent, scheduled ones included,
until the file is corrected or deleted. An automation that comes due meanwhile runs afterwards if
its catch-up window allows it.

A mistake in the shared `app.yaml` does the same to every member who has not chosen an agent on
their own machine. Choosing one in Settings ends it for that member.

The other settings of such a file still read as their defaults.
