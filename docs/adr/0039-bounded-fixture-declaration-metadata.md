# 0039: Bounded fixture declaration metadata

- Status: Accepted
- Date: 2026-12-18

## Context

The production Codex fixture transport can admit only a small, isolated, loopback
request for fixed synthetic text. Its request declarations describe the native
client's metadata shape, but the fixture does not execute tools or produce tool
outputs. A hardcoded declaration-name inventory duplicates native tool inventories
and is not an execution security boundary. The harness independently verifies the
native executable, process profile, descendants, and network ownership.

## Options considered

- Maintain an allowlist of native declaration names: fragile as native inventory
  changes and incorrectly treats names as execution authority.
- Accept arbitrary declaration payloads: unnecessarily broad and risks unbounded
  parsing and accidental data exposure.

## Decision

Treat declarations as opaque bounded metadata. Accept function declarations and
`apply_patch` custom grammar declarations with ASCII identifiers, and one-level
namespaces with identifier names and declaration arrays. Reject nested namespaces,
unsupported declaration types, invalid identifiers, and more than 32 entries.
Bound the entire request to 1 MiB and retain existing input, metadata, model, marker,
and two-request constraints. The fixture continues to return only its fixed synthetic
text over SSE and never emits function/custom calls or outputs. No raw request body or
declaration name is logged. This validation is a shape and resource limit, not a
permission grant; native execution/profile containment remains the harness's
responsibility, and native permissions and kernel containment are unchanged.

## Consequences

New native namespaces and built-in tool names do not require fixture inventory edits.
The fixture may accept valid declaration metadata it could not execute, but it has no
execution path for that metadata. Keep regression coverage at the public HTTP seam for
bounded parsing, refusal, privacy, and fixed-text-only responses.
