# 0114: Host-owned provider account registry

- Status: Accepted
- Date: 2026-12-29

## Context

Provider contracts are vault-scoped, but credentials and identities must be reusable
across vaults without sharing service selections. Plugin activation and account
connection are separate lifecycles; unlinking a vault must not sign out an identity
used elsewhere.

## Options considered

- Keep account secrets and bindings in each provider plugin's stores.
- Store provider accounts in vault files, which would sync secrets and selections.
- Keep one encrypted machine-local registry owned by the plugin host, with explicit
  vault, service, provider and account bindings.

## Decision

The host stores versioned encrypted account records under `userData`, using injected
Electron safe storage and an atomic serialized update. The main-only `PluginCtx` scopes
account operations to the owning plugin and vault. Account secrets are returned only
when that account has a service binding for the calling vault. Unlink removes only that
binding; account removal removes all bindings for the account. Storage unavailable or
invalid fails closed. The registry rejects the plaintext fallback and checks the file
revision and activation before replacing the encrypted document.

Discovery and execution check the exact binding and current grant, independently of
handler registration. Disabling a plugin withdraws its operations only in that vault.
Revocation clears the secret but preserves selections. It must name the observed grant
revision so a delayed rejection cannot clear a replacement grant. Providers verify the authenticated
identity before reconnecting its existing record; neither restarting nor re-enabling a
plugin chooses an alternative account.

## Consequences

Vault selections remain independent while credentials can be shared. Provider account
operations do not cross IPC and secret values never enter renderer state, vault files or
logs. Providers must bind each service explicitly and must not infer a replacement
identity when a binding is absent. Registry migration and provider-specific reconnect
flows remain the provider's responsibility.
