# Holis

A Holi is a named agent for one vault, with a soul, memory and its own
approval. It can receive a document, answer through the Agents view, or carry
out an [automation](automations.md). The plugin is enabled by default for new
vaults and can be turned off in Settings. A Holi's definition, soul and memory are
vault files under `.holi/holis/`; runs, approvals and daily-review state are
owned by this machine.

## Where to find a Holi

Open **Agents → Holis** in the sidebar, or use ⌘K to find a Holi or the Holis
view. The Agents view also lists Holi sessions and reports. Open a Holi to read
its recent activity, edit its definition and soul, and manage its memory and
approval. A Holi can be opened from a document action to send that document
with a question. For example, select a design note and ask a product Holi to
identify decisions that need follow-up; inspect the resulting session and
report in Agents.

A Holi has an identifier, name, agent provider, soul and memory. A folder Holi
stores `holi.yaml`, `SOUL.md`, and `MEMORY.md` with topic notes in `memory/`.
A legacy one-file definition is also supported. Use a short soul to describe
the role, voice and scope; memory holds facts that should carry between runs.
See [agent memory](agent-memory.md) for the format, budgets, dates and archive.

## Approval and provider limits

Creating or editing a Holi does not grant it permission to run. Approving it
records consent on this machine for its current definition and selected
provider. A change to the approved material invalidates that consent and
requires review before another run. Sending a document or starting a run uses
the Holi's approved provider, prompt, soul and memory. Removing a Holi stops
recorded unfinished runs before removing its files; a run that might still be
live prevents removal.

The provider remains the agent's real execution environment. Claude Code
retains its native permission prompts and uses the vault's Claude configuration.
Codex does not receive Holi memory-write commands, and its sandbox cannot reach
them. Pi receives no Holi allow rules; its native permission and sandbox behavior
remain in force. Holi memory commands enforce run identity and only accept writes
from the run they belong to. This is provider-dependent isolation, not a
universal sandbox or data-loss-prevention system. See
[agent sessions](agent-sessions.md) and
[ADR 0061](../adr/0061-a-run-is-told-only-the-commands-its-agent-reaches.md).

## Daily memory review

A Holi's **Daily memory review** is an explicit, per-Holi opt-in in its Memory
settings. The first machine to enable it claims the synced owner marker in that
Holi's folder. Only one machine can enable a particular Holi at a time;
turning it off releases the marker. This prevents two clones from independently
proposing changes to shared memory. The proposal and consent state are saved
locally; the owner marker is committed with the Holi so other clones can see
which machine holds the designation. Turning the review off clears its
proposal and releases its marker.

While the vault is open and Automations is enabled, an idle signal is emitted
when the machine has been idle for ten minutes. The review considers completed
Claude Code or Pi Holi runs with reports. It does not run for Codex. The review
agent gets only the Holi's `MEMORY.md`, its archive and recent successful run
reports. It gets no tools, no file-write scope and cannot modify the vault. The
review is attempted at most once per local day for an enabled Holi; a failed
review call consumes that day's attempt too. A changed memory or an existing
proposal suppresses another attempt until resolved. A proposal remains local
and has no effect on synced memory until the person applies it.

The Memory settings show the complete **Before** and **Proposed** text and the
facts that would move to the archive. **Apply proposal** rechecks that memory
has not changed and writes the reviewed diff; facts it removes are archived,
not deleted. **Drop proposal** discards the local proposal without changing
memory. Either action is for that Holi's current proposal, not a general memory
edit. If the underlying memory changed, the stale proposal cannot be applied.

The review is a convenience, not an authority: read the diff before applying it.
An idle computer and an open vault are required, so this is not a guaranteed
background or offline service. Review calls use the configured provider and
model and may incur provider usage or cost. Turning off Automations prevents
new idle review attempts; disabling Holis removes the feature from the Agents
view. See [ADR 0111](../adr/0111-daily-holi-memory-review.md).

## Skills and updates

Vault skills and hooks are shipped files, not app-global settings. An app update
does not overwrite existing vault files automatically. Use **Update skills** in
the account menu or Settings → Updates, or run `holi skills update` in the
vault, to bring the vault's skills to the current shipped versions. Check
`holi skills status` first to see pending files. Historical shipped hashes let
Holi recognize an unchanged older version of a still-shipped skill, rather
than mistake it for a user edit. An edited skill is handled as a change, not
silently replaced; conflicts stay for review or agent-assisted merge.
Once-seeded files do not update through this command.

## Rules

- Holi definitions, souls, memory and topic notes are shared vault content;
  never put personal or secret facts there. Use the `.local.` convention for
  machine-local files where appropriate.
- A daily-review proposal is local until explicitly applied. Review input
  excludes the vault's separate `.holi/memory/` system; it only reads the
  selected Holi's memory and archive.
- Memory review never deletes moved facts: applying a proposal puts them in the
  Holi's archive. The person decides whether the proposed diff is appropriate.
- A Holi folder is not followed through symbolic links. A linked or unreadable
  memory input refuses that run instead of expanding the files it reads.

## Related

- [Automations](automations.md) describes scheduled and event-driven work.
- [Agent memory](agent-memory.md) describes the separate vault-wide memory
  under `.holi/memory/`.
- [Agent configuration](agent-config.md) covers provider configuration and
  permissions.
- [ADR 0049](../adr/0049-holi-memory-reaches-a-run-as-notes.md),
  [ADR 0065](../adr/0065-holi-follows-no-link-in-a-holi-folder.md),
  [ADR 0071](../adr/0071-a-holis-memory-keeps-its-budget-and-its-dates.md),
  [ADR 0086](../adr/0086-removing-an-automation-or-a-holi-stops-its-runs.md),
  and [ADR 0102](../adr/0102-redaction-preserves-memory-lines.md) cover the
  relevant memory, file-safety and run lifecycle decisions.

## Code

- `apps/desktop/src/plugins/holis/main/`: Holi runs, memory and daily reviews
- `apps/desktop/src/plugins/holis/renderer/`: Holis view, settings and review
- `apps/desktop/src/plugins/holis/info.ts`: default enablement and description
