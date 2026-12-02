# Frontmatter

A markdown file's YAML frontmatter is drawn above its text, in the same Properties section a task's fields sit in: rows for a note, the YAML itself for a file whose frontmatter is not ours to draw as rows. Metadata is editable without typing YAML, and the markdown editor never touches it.

## The design

**One section, two faces.** Above the text, on the body's column, a quiet Properties toggle folds what is under it (`composites/properties-section.tsx`, the toggle a task's properties use). Open, a note shows **rows**; a file whose frontmatter is not a note's shows the **YAML**. A task shows its own properties there instead ([editor](editor.md)), and so does a file whose claim draws a card above it (a link), so neither gets a second block. The summary the design once put on the collapsed bar (characters, last update, author, version) is the document header's now: its authors and History ([editor](editor.md)).

**What starts open.** A note starts folded. A file shown as YAML (a skill, the agent surface) starts open, because there the frontmatter is the point: a skill's `name` and `description`.

**No frontmatter still gets the section.** A note with no block shows the toggle, and opens to its schema's rows, empty. The first value given inserts the block above the text, with a blank line after it; opening alone writes nothing. A file shown as YAML with no block shows nothing.

**Rows.** `frontmatterSchema(path)` in `packages/shared` says what each key is per file kind; a note has `tags`. Every schema key is drawn whether the file has it or not, then every key the file has that the schema does not name (`frontmatterRows`), in the file's order. A row is the property row task fields use (`PropertyRow`): the key muted on the left, the value on the right, the line tinted under the pointer, an unset value reading Empty.

- A list of strings (`tags`, or any key holding one) is chips that open the task fields' searchable list (`PickList`): pick, unpick, or type a new one. A note's `tags` suggest the tags tasks use.
- Any other scalar opens a small editor: one line, or several for a value written over several. Enter saves (⌘Enter over several lines). A number stays a number and `true` stays a boolean while the text still reads as one (`scalarFromText`). Remove deletes the key: a schema key is unset and its row stays, any other key goes with its row. Emptying a schema key unsets it.
- A nested map, or a list holding anything but strings, is shown as its value and opens the YAML (`isRowEditable`).

Below the rows, Add property takes a name and a value; schema keys, keys already there, YAML-syntax names and empty values are refused (`addableKey`). Edit as YAML switches the section to the YAML; Show as properties switches back while it parses as a mapping.

**YAML.** A file with no schema (the agent surface, hidden paths), frontmatter that is not a mapping, or a note someone asked to see as YAML gets a CodeMirror field with the YAML grammar and none of the markdown stack (`frontmatterYamlExtensions`, `frontmatter-yaml.tsx`). What is typed is written back once it parses: after a pause, on leaving the field, and when the field goes away. YAML that does not parse is held, never written, and turns the toggle's chevron red until it does; folding the section away drops it rather than write a block the task and daily parsers would reject. A change on disk replaces the text unless the field is being typed in.

**Writing.** Every row write is one `editYamlMapping` edit of the YAML; the YAML field writes back its text. Either is applied to the document's head (`headYaml`, `withHeadYaml`) through the document's own save, after any pending read from disk, so it edits the frontmatter as it is on disk and goes out with the body in one write. A failed write raises a toast and turns the chevron red until a write lands.

**What survives a write.** The head is kept byte for byte until something in it is edited. An edit keeps the comments, key order, quoting, flow or block style and block scalars of every key it was not asked about, and the blank lines after the closing fence; `yaml` normalises spacing and indentation across the block (`[a, b]` comes back as `[ a, b ]`). Clearing the last key leaves the fences that were there.

**A new note is empty.** The file tree's New document creates it with no frontmatter, and nothing adds a block on commit: a note gets one when a value is first given, however it arrived. An empty block (`---` then `---`) reads as an empty mapping and draws as rows.

## Rules

- Frontmatter never goes through the markdown stack. An errant ⌘B or slash command in YAML writes a file the task and daily parsers reject.
- Nothing derivable is stored: no `created`, no `title`. Git's first commit is creation and the path is identity; a copy would drift.
- Nothing writes frontmatter the user did not give. A pre-commit transform that prepended `tags: []` to every new note was removed: it rewrote a file after the editor's save, outside `decideReload`, and the empty rows make it unnecessary.
- The agent surface is never drawn as rows. It is read verbatim as instructions, and a skill's frontmatter is Claude Code's contract, not ours.
- A key the schema does not name is never dropped: it is a row, and written back verbatim.

## Rejected

- Plain-text values only: a tag list becomes a string you can misspell into one tag.
- A summary bar of its own (characters, last update, author, version): the document header carries who wrote it and its history.
- An × beside each row: Remove sits in the row's editor, where the value is, and the row takes no extra column.
- Un-hiding the region in the rich-text editor: the markdown layers are wrong inside YAML.
- Writing frontmatter on a note's first commit (`scaffold-md`): a visible rewrite of someone's file to hold an empty list.

## Code

- `packages/shared/src/frontmatter-schema.ts`, `frontmatter.ts`, `yaml-document.ts`: the schema per file kind, the head's YAML, and the YAML edit.
- `apps/desktop/src/renderer/src/features/documents/document-frontmatter.tsx`, `frontmatter-yaml.tsx`: the rows and the YAML field.
- `apps/desktop/src/renderer/src/composites/properties-section.tsx`: the section and the row, shared with a task's properties.
- `apps/desktop/src/renderer/src/features/documents/document-view.tsx`: the head kept beside the body and saved with it (`markdown.ts` splits and joins them).
