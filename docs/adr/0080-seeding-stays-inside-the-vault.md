# 0080: Seeding stays inside the vault

- Status: Accepted
- Date: 2026-12-24

## Context

Seeding reads and writes vault files by path: merged files, files written once, shipped files, the
seed state, and the copies an update stages. Plugins contribute paths to the same tables. Git
carries symbolic links, so any of these names, or a folder above one, can be a link.

Some people link on purpose, for example `.claude` to another folder of the same vault. What a
merged file holds is committed, so its text may only come from a file that could be committed too.

`.claude/settings.json` carries the hook that asks before an agent sends mail
([ADR 0014](0014-mail-state-and-send-consent.md)). Leaving that file alone has a cost that leaving
another file alone does not.

## Options considered

For which links seeding follows:

- None (`exactPath` alone), as [ADR 0065](0065-holi-follows-no-link-in-a-holi-folder.md) does for a
  Holi's folder. A vault whose `.claude` is a link to its own folder would stop getting its hooks.
- Every link that stays in the vault (`resolveRelative` alone). The vault also holds files that are
  never committed.
- Links that stay in the vault and lead to a place that may be committed.

For a merged file that is any other link:

- Leave the link and log it. The send hook would not be wired at `.claude/settings.json`.
- Replace the link with Holi's own text. What the person's file denied would stop applying, and at
  `.gitignore` files their lines named could be committed.
- Pass Holi's settings to the agent when Holi starts it. A session started in a terminal or by a
  teammate's tool would not get them.
- Leave the link, and put Holi's hooks and rules in the settings file the agent reads beside it.

For a shipped file that is such a link: replace it on update, stage the new version beside it, or
leave it.

For a linked folder that leads out: replace it with a real folder, or write nothing below it. A
folder can hold much that Holi knows nothing of.

## Decision

`apps/desktop/src/main/vault/seed/files.ts` holds every file call of seeding. `resolveRelative` says
whether a path stays in the vault, and `exactPath` whether the place it leads to is free of links.

**A link is followed when it leads to an ordinary place in the vault.** It is not followed when it
leads out of the vault, to a local or secret path, to `.holi/state`, into `.git` or `node_modules`, or
to nothing. A linked folder is not followed either when it leads to something other than a folder, nor
a linked file when it leads to something other than a file or when git ignores its target. The rule judges where a link leads. A file that is no link keeps its own
name's standing, so the seed state and the staged copies, which are local by name, work below a linked
folder too.

**No answer from git counts as ignored.** That covers a git command that fails and a root `.gitignore`
that git cannot use. On macOS git is asked with the name as the disk spells it and in composed form,
since git compares the composed one there. One pass over the merged files, or over the shipped ones,
asks git for its tracked files once, and about each target once.

**`.gitignore` is never followed through a link**, also not to an ordinary file in the vault. Git does
not follow it there, so autosave is paused already
([ADR 0078](0078-an-unreadable-gitignore-stops-managed-commits.md)). The link stays until a person
corrects it: merging would replace it, which is the change nobody asked for that ADR 0078 rejects, and
autosave would resume. Holi's own lines are in `.git/info/exclude` anyway.

**A write replaces the entry and never writes to a link's target.** Only the folder above is
resolved. The new file has the permissions of the one it replaces, and those of a new file when it
replaces a link. `writeAtomic` does that for every caller: none of them means to open a file to more
people by editing it.

**A merged file that is a link seeding does not follow stays as it is.** Its owner can name a second
file for that case in `besideLink`. The agent names `.claude/settings.local.json` for
`.claude/settings.json`: Holi's hooks and permission rules are merged there. Claude Code follows the
link itself and joins the lists of both files, and `deny` comes before `ask` before `allow` whichever
file a rule is in. So the person's rules and Holi's both apply. Holi never commits the local file;
each machine that opens the vault gets its own. Holi's defaults are left out, since the local file
outranks the linked one and would override the person's values. The exception is
`disableClaudeAiConnectors`: the send hook does not cover those connectors, and Claude Code goes by a
`true` in any settings file. So it also overrides a `false` in the linked file; a `false` in the local
file is kept. Holi retires none of its old rules or hooks there: earlier releases never wrote to that file,
so one that reads like an old rule is the person's own.

`mergedFileInUse` in `apps/desktop/src/main/vault/seed/seed.ts` answers which of the two files Holi
uses. Seeding asks it, and so does the memory setting, which adds and removes one hook. Turning memory
off removes the hook from both files, since the local one outlives the link.

**Below a linked folder that seeding does not follow, nothing is written.** The rest is seeded. When
`.holi` is such a folder, the vault counts as existing, so opening it writes no shipped file.

**A shipped file behind such a link stays as it is on update.** Holi cannot tell whether it is the
person's own. Replacing it would discard their choice for everyone who syncs the vault, and staging
the new version would have an agent merge the target's text into the vault. `holi skills status`,
Settings and the summary of an update count these files, and the release is not recorded as complete,
also for an update on open.

**A link that is not followed is logged once per run of the app for each reason**, by the topmost folder
or file that is refused. The line gives the reason. A settings file that is not a JSON object is logged
the same way. When seeding would merge into it, the line says that Holi's hooks and permission rules
are not wired there. The memory setting logs its own line, that it does not reach the file, and logs
a file it cannot read once too.

**A hook is wired when its script is there, also through a linked hooks folder.** That asks only
whether a file exists.

**The path is checked again where it is used**, as in ADR 0065: after an open and before the read,
and before the folder is made, the temporary file is written and the rename. Right before the rename the
entry itself is checked too. A link that appeared there since the write began stops it. For a merged
file and for the memory setting, the entry must still lead to the file that was read, with the same
content; the same content at another place is not enough. An update asks again whether a shipped file is
behind a link it does not follow before it writes it.

## Consequences

While `.claude/settings.json` is such a link, these defaults are missing unless the person's file sets
them: `autoMemoryEnabled`, `awaySummaryEnabled`, `promptSuggestionEnabled`, `statusLine`,
`worktree.bgIsolation` and `skillOverrides`. Without the first, Claude Code may keep its own memory
beside the vault's. Turning memory off in Holi does not reach a hook that the linked file itself has.

Once a real file is there, the next open merges into it, and what Holi wrote in the local file stays
until a person removes it, apart from the memory hook when memory is off. A rule that a later release
retires is not removed from the local file, linked or not.

With `.claude` a link out of the vault, Holi wires neither the send hook nor its `ask` rules. What
that folder's own settings say applies, and main refuses an agent's send unless they have the hook
([ADR 0083](0083-an-agents-send-waits-for-the-question.md)). The same holds when
`.claude/settings.json` and `.claude/settings.local.json` are both such links, also when the local
one leads to another local file. It holds too when `settings.json` is such a link and the local file
cannot be read or is not a JSON object, and when a real `settings.json` is damaged like that. If
only the hooks folder is such a link, the `ask` rules are in place, and the hook runs, and an agent
can send, when that folder has the script. Once a real folder is there, the next open merges the
settings and **Update skills** brings the shipped files.

With `.holi/state` such a link there is no seed state. A plugin turned on later does not get its
scripts until **Update skills** runs, and an update brings back shipped files the vault deleted.

Known limits:

- Node cannot open a file relative to an open folder, so a link that comes and goes between two
  checks is not seen, as in ADR 0065.
- Claude Code saves its own rules to the local file. One saved between Holi's read and its write is
  lost.
- A hard link is a regular file and is read like one.
- Only the root `.gitignore` is checked for being usable, not one in a folder.
- A target in a second git repository inside the vault counts as ordinary.
- Only seeding and the memory setting follow this rule. Other code that reads vault files has its own.
