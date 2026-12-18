# 0015: Hermetic verification and explicit tool reachability

- Status: Accepted
- Date: 2026-12-10

## Context

This record captures existing verification choices exposed by the comment migration.
Holi tests real filesystem watchers, Git repositories, native process ownership and
Electron surfaces. Parallel filesystem work can change the timing under observation;
using a person's live profile or clipboard can also damage unrelated state. Build
entries selected by filesystem paths are not always visible to an import-graph tool.

## Options considered

- Run all tests concurrently and widen waits when they flake: faster in isolation,
  but contention obscures failures and larger waits do not establish correctness.
- Substitute mocks for every operating-system interaction: cheap and predictable,
  but unable to prove native ownership or Electron integration.
- Use real dependencies in isolated fixtures, serialize the contention-sensitive
  project, and declare tool entry points that static analysis cannot discover.

## Decision

Keep desktop Node test files sequential in `apps/desktop/vitest.config.ts`. Git tests
use independent repositories through `apps/desktop/test/helpers/git-fixtures.ts`,
not imports from another test module that would register its suite again.

Demo and native acceptance runners use disposable profiles and vaults rather than a
person's active data. Native evidence must identify the owned target and observe the
real surface being checked; a backend state claim is not a substitute for UI evidence.
The rich-text Vim clipboard fixture retains a restoration guard beyond runner
termination so cleanup can still restore the prior clipboard.

`knip.jsonc` explicitly lists worker, plugin, HTML and smoke entries reached through
build configuration or filesystem paths. Its exemptions cover deliberate interfaces,
fixtures and tools that the import graph cannot represent, not a general dead-code
allowlist. Functional `@public` tags retain exports required by the plugin seam or
tests; explanatory source comments are not the mechanism for these exemptions.

## Consequences

Tests trade throughput for reliable ownership and filesystem observations. Real
native checks remain platform-dependent; an injected PTY passing a unit test does
not prove that Electron can load its native binding. Explicit static-tool entries
must track the launchers that consume them, and temporary state needs a bounded
cleanup owner even when the runner fails.

See [the renderer's test conventions](../renderer.md#tests),
[architecture](../architecture.md#9-build), `scripts/ci-test-runner.mjs`,
`apps/desktop/scripts/demo/profile.ts`, and
`apps/desktop/scripts/rich-text-vim-clipboard-guard.swift`.
