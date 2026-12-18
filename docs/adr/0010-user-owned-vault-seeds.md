# 0010: User-owned vault seeds

- Status: Accepted
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Seeded vault files have different ownership and update needs. Some are generated
settings, some are selected merged fragments, some are shipped assets with an
explicit update path, and once-seeded files become user-owned. Automatically
rewriting all of them would erase edits; never updating any would strand
maintained content.

## Options considered

- Rewrite every seed on each open: predictable for Holi, destructive to user edits.
- Freeze every seeded file permanently: preserves ownership, prevents managed
  shipped content from being updated.
- Give seed classes distinct lifecycle rules, including explicit updates where
  appropriate.

## Decision

Treat once-seeded files as frozen after creation, except files whose writers
regenerate them from schemas. Settings writers regenerate their full documents,
including current defaults and explanations. Selected merged files receive
managed fragments while retaining surrounding user content; shipped files update
through the explicit skills update flow. Clone preparation preserves safe local
exclusions while updating shipped seed content.

## Consequences

User-owned content is not silently replaced, while schema-generated settings can
acquire new entries on a later write. Comments manually inserted into regenerated
settings files are not retained. Shipped updates are deliberate and do not reach
existing vaults until their update flow runs; changing once-file text affects new
vaults only. Line-ending and content-hash history constraints apply to shipped
assets and must remain part of their update mechanism. Seed ownership is enforced
by `apps/desktop/src/main/vault/seed/` and plugin seed contributors such as
`apps/desktop/src/plugins/agent/main/claude/`; settings serialization is in
`packages/shared/src/settings-yaml.ts`, and the explicit shipped update flow is
in `apps/desktop/src/main/vault/seed/`. See [vaults and sync](../features/vaults-sync.md),
[settings](../features/settings.md), [agent config](../features/agent-config.md),
and [updates](../features/updates.md).
