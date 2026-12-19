# 0044: A vault's skills reach Pi at launch

- Status: Proposed
- Date: 2026-12-20

## Context

A vault's skills live in one folder, `.claude/skills/`: the shipped skills of the agent and
of each plugin, the skills a community plugin installs, and the ones a person writes. Claude
Code reads that folder and no other. Pi does not: it scans `.pi/skills` and the Agent Skills
location `.agents/skills`, so a Pi session in a vault saw `AGENTS.md` but no skill catalog.

Pi 1.10 can be given more skill folders at launch. `--skill <path>` loads a skill file or a
folder, scanned recursively for `SKILL.md`, and still loads under `--no-skills` (Pi's
`docs/cli.md`, `docs/skills.md`). A path given this way has the `temporary` scope and is
loaded whatever the project-trust decision is. Pi's own skill format is the Agent Skills
specification, which a Claude Code skill already follows; every skill Holi ships loads as is.

Codex reads `.agents/skills` from the working folder up to the repository root, the user's
`~/.agents/skills`, `/etc/codex/skills` and its bundled skills. Its documented
`[[skills.config]]` only turns a found skill off or on; no flag, `-c` key or variable adds a
folder (developers.openai.com/codex/skills, `codex-rs/config/src/skills_config.rs`).

Claude Code declines to read `.agents/skills` (anthropics/claude-code#31005), and a vault must
keep working in a plain Claude Code outside Holi.

## Options considered

- Move the skills to `.agents/skills` and symlink `.claude/skills` to it: one copy, but a
  symlink committed to a vault is fragile on Windows, and every live vault would need moving.
- Move them to `.agents/skills` and tell Claude Code in the instructions to look there:
  Claude Code would no longer discover them as skills, only read them when told.
- Keep both folders in step with a sync tool (`skills-sync`): a second copy that can drift,
  and a tool Holi would have to run behind every edit.
- Keep `.claude/skills/` as the one folder and have Holi point each other agent at it,
  through that agent's own launch option, when Holi starts it.
- Seed a `.pi/settings.json` listing `.claude/skills`: reaches new vaults only (a seeded file
  is frozen once written), puts the vault behind Pi's project-trust prompt, and is one more
  Holi file in the vault.

## Decision

`.claude/skills/` stays the single source. Every Pi process Holi starts in a vault, its
terminal sessions and its RPC runs alike, is given `--skill <vault>/.claude/skills` when that
folder exists. The folder is read when the process starts, so a skill added, changed or
removed reaches the next session with no step of Holi's. A run Holi starts with no tools gets
no skills. Nothing is written into the vault, copied or linked, and the path is always the
open vault's own.

Codex is left as it is: it has no launch option for another skill folder, and the only way
to reach it is a file in the vault, which this decision does not take. Custom harnesses are
commands a person defines; Holi does not know their skill mechanism and passes nothing.

## Consequences

- Pi and Claude Code see the same skills in a vault, and existing vaults need nothing.
- Pi trusts the vault's skills without asking, as Claude Code does for the clone Holi
  manages. Skills are instructions, not code Pi loads; extensions under `.pi` still need
  Pi's trust.
- A Pi session started outside Holi in a vault still sees no skills.
- Codex sessions still see no vault skills. Reaching them needs `.agents/skills` in the vault,
  which brings back the choice between a link, a copy and a move this record set aside.
- A skill written for Claude Code may name Claude Code tools or hooks Pi does not have; its
  text is the vault's to adjust.
