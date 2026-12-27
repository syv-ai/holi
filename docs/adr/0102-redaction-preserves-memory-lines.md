# 0102: Redaction preserves memory lines

- Status: Proposed
- Date: 2026-12-27

## Context

Replacing a split private key with one marker erased intervening facts, changed which
line the budget kept and made the archive count disagree with the file. An existing
marker could interrupt detection. Different passwords of equal length can produce the
same saved text.

## Options considered

- Scanning each line separately misses a key split across lines. Treating every
  intervening line as key material loses unrelated notes.
- Comparing markers as credentials lets a different value select an entry for deletion.
  Saving the original or a stable fingerprint in the vault would let readers test
  guesses. Refusing every original spelling would prevent a run from correcting the
  multiline fact it just gave.

## Decision

This supersedes block handling in [ADR 0058][58], duplicate and attribution rules in
[ADR 0068][68] and split-key limitations in [ADR 0071][71].

Scan across markers before treating them as boundaries for other credentials. Replace
the opening and closing fragments and likely encoded body lines separately, retaining
the line breaks and memory metadata. Check changed lines for other credentials too. When
memory exceeds its budget, protect existing blocks before the archive can separate them.
Track the original positions of moved lines so a receipt can distinguish an already
marked line from one redacted before the move.

Check a fact before and after folding whitespace. If its marked text is already present,
`remember` leaves the file alone and asks for a distinct non-secret label. Literal
lookup takes precedence. For a redacted fact, the writing run can also use its original
input to revise or forget its last write. Main checks a process-local HMAC over the
vault root, file, run, written contents and original input. The key is random and the
verifier never goes to disk or to the caller. Keep at most 128 file entries and
invalidate the entry on the next write to that file.

## Consequences

After restart, eviction, another write or a change of run, quote the stored text or a
distinctive non-secret part of it. An encoded-looking note inside a block can be masked,
and fragments that look like ordinary prose may not be recognized. This does not restore
previously lost lines.

[58]: 0058-one-secret-detector-and-memory-redaction-in-main.md
[68]: 0068-a-memory-command-says-what-it-redacted.md
[71]: 0071-a-holis-memory-keeps-its-budget-and-its-dates.md
