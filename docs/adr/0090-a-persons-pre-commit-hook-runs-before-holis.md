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
- Name the kept file `pre-commit-` and something. A common script runs every `pre-commit-*` beside
  it, and would then find and start itself without end.
- Recognise an older Holi hook by a list of checksums, or by how it starts. Every hook Holi has
  written starts with the same two lines up to the settings path, so the start is enough and also
  covers builds nobody listed.

## Decision

`placeHook` (`apps/desktop/src/main/vault/git-hook.ts`) decides, each time Holi would write its
hook. [Vaults and sync](../features/vaults-sync.md) lists what is kept and what is left alone.

A file that starts as Holi's hooks start is Holi's and is replaced. From now on the hook carries a
checksum of itself. When that no longer fits, a person changed the file, and it is left alone.

Any other hook is the person's. When it can be called, Holi keeps it beside its own as
`before-holi-pre-commit`, and Holi's hook runs it first with the same arguments, input,
environment and folder. If it fails, the commit is refused with its exit code, in autosave too. If
it passes, Holi's checks follow, on what it staged as well. The name has no extension, because
some interpreters choose how to read a file by it. When the name is taken by another file, the
next free one is used (`-2`, `-3`), and Holi's hook names the one it runs, so a file that merely
has the name never runs.

The second name is made before the first is replaced, and the replacement is a rename, so a stop
halfway leaves the person's hook running.

The search for a hook's own path reads text and does not understand it. A few harmless forms are
let through: `$0` in an awk program, the arguments of a python or node script, and a `cd` from the
hook's folder to the top of the clone, which is the same from the new name. Any other mention
leaves the hook alone, which costs Holi's part and never the person's.

Holi's hook reads the size limit from the clone's git configuration
(`holi.maxCommittedFileBytes`) at each commit, and Holi writes it there at every open and change of
the setting. A copy of the hook that Holi may not rewrite then has the same limit as autosave.
With the limit only in the script, raising it let autosave stage a file that such a copy refused,
and with it every other edit, at each try.

Every git command Holi runs gets the `PATH` its other tools get (`toolPath`). An app opened from
the Finder has a short one, and a hook that needs `node` would pass in the person's terminal and
refuse every autosave. Giving it to commits alone could run them with another git than the rest.

`installGitHook` returns what it did and, when it installed nothing, why. A later change can offer
to have the vault's agent combine the two.

## Consequences

A person's hook that fails now stops autosave until it passes. Before, Holi removed it at the next
open. **Commit anyway** and `git commit --no-verify` skip both hooks.

Where a hook is left alone, Holi's size check and transforms run at a commit only if that hook
still has or calls Holi's. Autosave holds large files back by itself in every case. Only the
console says that a hook was left alone.

A copy of Holi's hook from before this change has its limit written in it. Holi replaces it where
it is the hook. Where a person built it into theirs, or the pre-commit framework moved it aside,
since the last open, the old limit stays until they change the number in it or remove that copy.

When a person puts a new pre-commit hook in place of Holi's, the new one is kept and run, and the
earlier one stays on disk and no longer runs. When a person deletes Holi's hook, the next open
writes one that does not run the kept hook; moving the kept file back to `pre-commit` brings it
back in.

A hook that reads in another script with `.`, where that script looks at its own path, is not
recognised unless it mentions its own path itself, and that script sees the new name.

A person's change to a hook an older Holi wrote is still replaced once, because that hook has no
checksum.

Known and left:

- An older Holi that opens the vault writes its hook without the call to the kept one, which then
  stays on disk and no longer runs.
- Two opens of a vault at the same moment can keep a copy of Holi's own hook and run it first.
- A hook that never ends holds autosave for good, because its commit has no time limit.
