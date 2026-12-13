# 0023: Maintained browser consent rules in isolated documents

- Status: Accepted
- Date: 2026-12-13

## Context

The Browser plugin serves both a person and the vault’s agent. Cookie banners should
not require either to accept optional cookies to continue. Pages remain sandboxed,
without a preload, Node or Holi IPC. A hidden banner is not a recorded refusal and
does not stop a site’s tracking.

## Options considered

- Guess consent choices from page text: unauditable across languages and liable to
  select an acceptance control.
- Embed the complete AutoConsent engine: broader compatibility, but its dynamic
  evaluation and mixed action vocabulary require a larger execution and cancellation
  surface than this policy needs.
- Bundle maintained declarative rules and interpret a conservative subset in an
  isolated world: less coverage, with an explicit action and lifetime boundary.

## Decision

Pin DuckDuckGo AutoConsent 18.23.0 as rule data, with its MPL-2.0 notice and source
location packaged with the app. Updates arrive through reviewed dependency updates,
not network requests when a page opens. Interpret compatible CMP and visible-popup
detection, including upstream frame and URL restrictions. Execute only an entire
single-step explicit reject or essential-only action. Never evaluate upstream code,
execute opt-in actions or partially run an unsupported rejection sequence.

Require positive cookie-specific detection rather than generic warning markup. For a
recognized, active banner without an executable rejection, apply only its maintained
cosmetic selectors related to the active popup, excluding the document root, body and
article/main content. Leave modal dialogs and inert backgrounds visible for a person
to resolve safely. Unknown markup remains untouched. Restore owned cosmetic changes on disposal;
hiding records no consent result and is not a tracking guarantee.

Install through Browser’s shared native frame-session owner. Native new-document
registrations create the isolated consent world in root and child targets, including
already-live documents. The handler belongs to the page, not its visible tab or Vim
mode: hiding a tab and same-document navigation retain it; closing a page or disposing
the plugin releases it. Native probe consumers keep ownership of debugger pauses;
a background-only consumer resumes ordinary page debugger statements. Initialization
failure must not take over a foreign debugger or prevent ordinary navigation. A failed
consumer releases its own lease; loss of the actual native connection invalidates all
consumers.

## Consequences

Maintained rules improve coverage without an allow-all consent path or page-to-host
bridge. Complex rules remain cosmetic-only or unsupported; this is deliberately not
a universal banner remover. Detection is best effort, with bounded retries and one
action per control. Unsupported selectors and changed site markup can reduce coverage,
so native fixtures verify actual rejection state separately from cosmetic hiding.
The shared owner must preserve independent cancellation, current document identities
and native child-frame controls as consumers join and leave.

See [Browser](../features/browser.md), [MDX consent](0003-mdx-executable-module-consent.md)
and [hermetic verification](0015-hermetic-verification.md).
