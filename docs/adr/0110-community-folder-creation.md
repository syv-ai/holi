# 0110: Create community folder documents from a template

- Status: Proposed
- Date: 2026-12-28

## Context

Community plugins can open a folder as one document. Creating one from Files needs
its initial contents before the document server can start.

## Options considered

- Run a new plugin command, adding execution, consent and cleanup rules.
- Ask a running server, requiring a server before the first document exists.
- Copy a plugin-supplied entry template using the existing folder claim.

## Decision

Use a declarative template. The renderer contributes the action only for running
plugins. Main checks the installation and reads the template from the installed
plugin, never from a path supplied by the renderer. It reserves a new folder and
writes the entry exclusively. The ordinary New flow opens and names the document.

## Consequences

Setup can supply the installed default without Holi knowing a plugin’s format.
Creation needs no extra process or agent permission. The initial document is one
text file, not a directory of assets or a per-document generator.
