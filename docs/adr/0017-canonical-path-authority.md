# 0017: Canonical path authority

- Status: Accepted
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Vault paths cross filesystem, git, renderer and plugin seams. Lexical path checks
alone do not prevent aliases through symlinks or case differences from reaching
protected content. The system also distinguishes ordinary files from local, secret
and agent-surface paths; those classifications affect sync, serving and agent access.

## Options considered

- Let each consumer validate paths independently: risks inconsistent rules and
  missed protections.
- Treat normalized relative paths as sufficient: does not account for filesystem
  aliases.
- Centralize browser-safe path grammar and use Node canonicalization at filesystem
  access: separates portable validation from filesystem authority.

## Decision

Use `@holi/shared` path rules, including `vaultRelPath` and exact-path checks, as the
shared vocabulary for vault-relative paths. Where filesystem identity matters, main
uses the Node-only canonicalizing path-safety entrypoint and checks the resolved
identity before access. Secret and local-file classification follows path naming;
agent-surface restrictions remain explicit even for otherwise valid paths.

## Consequences

Renderer and shared rules stay browser-safe; filesystem-aware authority remains in
main. Every reader, writer or URL-serving path must preserve the canonical identity
and the secret/local/agent-surface fences. New path consumers should reuse the
shared rules rather than inventing a parallel grammar. The distinction adds checks
at filesystem seams but prevents path aliases from widening access. The shared
rules live in `packages/shared/src/path-safety.ts` and
`packages/shared/src/path-safety-node.ts`; main uses them at filesystem entry
points including `apps/desktop/src/main/vault/page-protocol.ts` and
`apps/desktop/src/main/mdx-trust.ts`. See [vaults and sync](../features/vaults-sync.md),
[agent config](../features/agent-config.md), and [file tree](../features/file-tree.md).
