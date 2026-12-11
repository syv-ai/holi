# 0012: Renderer style and theme contract

- Status: Accepted
- Date: 2026-12-10

## Context

This record captures the existing implementation on the date above.

Holi installs shadcn and ReUI components into `components/ui`, where local
changes are necessary to preserve a coherent product interface. Without an
ownership rule, callers can independently alter component geometry, color and
motion, making upgrades and cross-view consistency costly. Vault themes are
collaborator-authored input and must not become arbitrary CSS execution.

## Options considered

- Style every use at its call site. This offers local freedom but duplicates
  design choices and makes upgrades and review inconsistent.
- Keep stock components upstream-only and permit callers to tailor them. This
  simplifies upgrades but distributes component behavior across callers.
- Own installed components centrally; expose supported variation through
  variants and sizes, and constrain theme values to an explicit token surface.

## Decision

Holi owns the installed component files and callers use their exposed variants
and sizes rather than restyling their geometry or motion. Semantic tokens are
the default paint vocabulary; raw palette colors are reserved for categorical
identity with light/dark pairing. Runtime Tailwind theme utilities reference
CSS variables, so token overrides cascade through existing utilities. Theme
parsing accepts only supported selectors and whitelisted color, length and
shadow tokens with validated values, not arbitrary CSS behavior such as external
resource loads. Motion uses the house
utilities rather than per-call-site timing.

## Consequences

The central component files and token vocabulary are the seam for design
changes, improving locality and keeping callers simple. New reusable behavior
belongs in those files as a supported variant or size. This constrains one-off
visual treatments and requires deliberate token and accessibility review when
the theme surface changes. See [the renderer](../renderer.md) and
[UI system](../ui-system.md).
