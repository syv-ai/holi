# 0090: A person's pre-commit hook is kept and runs before Holi's

- Status: Accepted
- Date: 2026-12-25

## Context

Holi writes its own pre-commit hook into a vault's clone on every open: it refuses files over the
size limit and hands the commit to Holi's transforms. Git runs one file per hook name, and Holi
wrote that file over whatever was there. A hook a person had written was gone, without a word or a
copy, and for a linked hook the script it pointed to was overwritten.

Holi's autosave commits through the same hook, so a hook that refuses also stops autosave.

## Options considered

- Leave a person's hook and install nothing. The vault then loses the size check in terminal
  commits and every transform, for a hook that in most cases could simply be called.
- Run theirs after Holi's. Whatever it stages would then not be checked for size.
- Let theirs only advise, as the transforms do. A check that cannot refuse is not the check the
  person installed.
- Call the kept hook through a folder of its own, so that it keeps its file name. Every relative
  link and every file it finds beside itself would then break instead.
- Call every hook, whatever it is. Tried with the tools people use:
  - The pre-commit framework, installed again, moves the hook it finds to `pre-commit.legacy` and
    calls that first. With its earlier copy called from Holi's hook the two call each other, the
    framework stops with an error, and every commit is refused.
  - lefthook notices during a commit that its hook is not in place, moves Holi's away and puts its
    own back.
  - A script that asks for its own path or name gets another answer once it is moved.
- Recognise an older Holi hook by a list of checksums, or by how it starts. Every hook Holi has
  written starts with the same two lines up to the settings path, so the start is enough and also
  covers builds nobody listed.

## Decision

`placeHook` (`apps/desktop/src/main/vault/git-hook.ts`) decides, each time Holi would write its
hook.

A file that starts as Holi's hooks start is Holi's and is replaced. From now on the hook carries a
checksum of itself. When that no longer fits, a person changed the file, and it is left alone.

Any other hook is the person's. When it can be called, Holi keeps it beside its own as
`pre-commit-before-holi`, and Holi's hook runs it first with the same arguments, input,
environment and folder. If it fails, the commit is refused with its exit code, in autosave too. If
it passes, Holi's checks follow, on what it staged as well. The name has no extension, because
some interpreters choose how to read a file by it. When the name is taken by another file, the
next free one is used (`-2`, `-3`), and Holi's hook names the one it runs, so a file that merely
has the name never runs.

The second name is made before the first is replaced, and the replacement is a rename. At every
moment there is a hook in place, and a stop halfway leaves the person's running.

A hook git would ignore, because it is not executable, is kept the same way and is not run.

A hook that cannot simply be called is left as it is, and Holi installs none:

- git looks for hooks somewhere else (`core.hooksPath`), or the hooks folder is a link;
- it mentions its own path or name, in any of the usual languages, or it is lefthook's;
- it already has Holi's hook in it, or calls the kept one;
- it is a compiled program or cannot be read, or, on Windows, has no `#!` line or is an `.exe`.

The text is searched, not understood. A mention that would have been harmless also leaves the hook
alone, which costs Holi's part and never the person's.

`installGitHook` returns what it did and, when it installed nothing, why. A later change can offer
to have the vault's agent combine the two.

## Consequences

A person's hook that fails now stops autosave until it passes. Before, Holi removed it at the next
open. **Commit anyway** and `git commit --no-verify` skip both hooks.

Where a hook is left alone, terminal commits have no size check and no commit runs Holi's
transforms, so links are not rewritten and the memory index is not refreshed at a commit. Autosave still holds large files back by itself. Only the console says so. The pre-commit framework installed after Holi is the exception: it goes on calling Holi's hook, which goes on calling the kept one, so all three run.

When a person puts a new pre-commit hook in place of Holi's, the new one is kept and run, and the
earlier one stays on disk and no longer runs. When a person deletes Holi's hook, the next open
writes one that does not run the kept hook; moving the kept file back to `pre-commit` brings it
back in.

A hook that only calls another script which looks at its own path is not recognised, and that
script sees the new name.

A person's change to a hook an older Holi wrote is still replaced once, because that hook has no
checksum.
