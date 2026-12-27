# 0104: An allow rule has at most one pair of parentheses

- Status: Accepted
- Date: 2026-12-27

## Context

[ADR 0051](0051-one-shared-check-for-allow-rules.md) counted nested parentheses. Holi
read `Edit(a/(x),Edit,b)` as one rule. If an agent treats the first closing parenthesis
as the end of the path, it could read the next word as an unrestricted edit grant. How
Claude Code splits this argument is undocumented.

## Options considered

Refusing only commas after an inner parenthesis would still rely on how the agent
handles spaces and quotes. Removing parentheses could grant access to a different folder
or command.

## Decision

For Holis, schedules and community plugins, accept a tool name alone where allowed, or
one pair of parentheses around its argument. Refuse nested parentheses even in quoted
text. Reject the list rather than passing on a subset.

## Consequences

A folder name such as `Finance (2024)` or a shell substitution like `$(date)` can no
longer appear inside an allow rule. The owner or plugin author must remove or replace
that rule. Holi does not rewrite existing grants.
