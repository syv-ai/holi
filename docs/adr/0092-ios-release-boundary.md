# 0092: Separate iPhone verification, signing and upload

- Status: Accepted
- Date: 2026-12-27

## Context

The desktop updater cannot distribute an iPhone app. Most compatibility checks need
neither an Apple identity nor a live vault. A simulator launch alone says nothing about
upgrades, signing or model availability.

## Options considered

- Require distribution credentials for every archive, excluding unprovisioned
  developers.
- Export the unsigned archive, which lacks the production identity and profile.
- Verify locally, then archive with explicit production settings and hand the exported
  IPA to a release operator.

## Decision

Use a mobile-only pnpm workflow with NativeScript and Xcode. Test an in-place
replacement between two numbered Release simulator builds from one revision. Keep test
credentials simulator-only. Build the unsigned device archive independently of signing.
Only the separate export command uses an installed distribution identity and profile.
Generate manual export options with a local destination, never an upload. App Store
Connect access belongs to the operator outside the build.

## Consequences

The two archives use different identifiers and have independent receipts. Compare their
Git revisions, not their binary hashes. The simulator checks installation continuity,
not migrations from a previously shipped version. Physical hardware and an authorized
operator are required for first-release acceptance and subsequent real-version upgrades.
