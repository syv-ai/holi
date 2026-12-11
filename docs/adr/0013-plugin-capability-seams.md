# 0013: Plugin capability seams

- Status: Accepted
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Holi combines core-owned filesystem, Git and credential work with optional
features, external community processes and multiple agent providers. Direct
access to core would couple plugins to implementation details and blur the
authority granted to each feature. Agent output is also untrusted input to
host actions.

## Options considered

- Let plugins import core internals directly, minimizing adapters at the cost
  of coupling and broad privileges.
- Give every plugin a broad host interface, making extensions easy while
  granting unrelated capabilities.
- Route through explicit plugin slots and capability-specific interfaces,
  validating bounded inputs before host effects.

## Decision

Core and plugins communicate through the plugin API and declared slots; plugin
renderers use their plugin seam rather than importing core renderer features.
Capabilities are exposed through narrow, purpose-specific doors. Vault apps
reach the app door only when the apps plugin opens it and supplies its consent
admission. Community plugins run as external processes rather than loaded code.
Agent providers retain their native terminal and permission prompts; the host
draws around the terminal rather than replacing provider interaction. Agent
answers crossing capability seams are bounded and validated before host
effects. Writing a Holi or automation configuration is not approval to run it:
approval is machine-local and bound to the current prompt, rules and provider,
so a synced edit cannot silently grant new authority. An ask into an existing
terminal is a draft paste, not an automatic submission of what the person was
already typing.

## Consequences

The plugin API and slots are locality points for shared capabilities. A
capability must be deliberately granted and its inputs validated, which can
require explicit seam changes when a feature needs new authority. Provider-
specific behavior remains with its adapter instead of being flattened into a
host-owned prompt system. See [community plugins](../features/community-plugins.md),
[vault apps](../features/vault-apps.md), [Holis](../features/holis.md) and
[scheduled agents](../features/scheduled-agents.md).
