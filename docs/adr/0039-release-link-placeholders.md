# 0039: Release link placeholders

- Status: Proposed
- Date: 2026-12-18

## Context

A community plugin's skills may hold git symlinks, such as a `references` link shared by
several skills. Pinning, updating or refreshing a release verifies the skill files against
the release's git objects, then walks the checkout as a second check that the clone matches
the release: an edited, missing or extra file is refused. Where git cannot or may not create
a link it checks the link out as a small regular file holding the link's path: on Windows by
default, and on any platform with `core.symlinks=false` (set in a person's git config, or by
git itself on a file system without symlinks). The walk saw such a file where the release has
a link and refused the release as `undeclared file in skill source`, so a plugin with links in
its skills could not be pinned on Windows at all.

## Options considered

- Publish a release's skills from the verified git objects only and drop the checkout walk
  for releases: removes the special case, but also the refusal of an edited checkout, and
  changes where published file modes come from.
- Follow placeholders on Windows only: keeps every other platform exactly as before, at the
  cost of a platform condition and a plain refusal for the rare POSIX clone without symlinks.
- Follow a placeholder wherever one appears, but only when it is the exact link text the
  verified release records at that path, and follow it to its target in the checkout as a
  real symlink is followed.

## Decision

Follow placeholders wherever they appear. The release side records, for every link a skill
reaches, its path in the plugin folder and its link text. In the checkout, a regular file at
one of those paths whose bytes equal that link text is followed to its target, every link
along the path included, with the same escape, cycle and canonical-path checks a real symlink
gets; the target is then compared with the release like any other entry. Any other file is
still refused. The bytes published to the vault are the release's own, as before, with the
modes git would check out. A checkout with real symlinks never reaches this code.

## Consequences

A plugin whose skills hold links can be pinned, updated and refreshed on Windows, and on a
POSIX clone with `core.symlinks=false`, which was refused before. The checkout check keeps
refusing an edited, missing or extra file behind a link. Link resolution exists twice, once
against the git tree and once against the checkout, coupled through the optional `links`
field of a skill snapshot; a rule changed on one side only could let one platform accept or
refuse a shape another does not. A folder install has no release to read a placeholder
against, so its placeholders still reach the vault as small files ([not built](../not-built.md)).
Whether to keep following placeholders off Windows is open for the maintainers.
