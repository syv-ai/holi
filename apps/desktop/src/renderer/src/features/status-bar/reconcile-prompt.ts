export function reconcilePrompt(paths: readonly string[]): string {
  return [
    'A sync conflict is open in this vault: a git merge is in progress, HEAD is this computer and MERGE_HEAD is what teammates pushed. Settle it.',
    'These files conflict (names as JSON strings):',
    ...paths.map((path) => `- ${JSON.stringify(path)}`),
    'Read both sides and what each of them changed, and write one text that keeps what both sides meant. Leave no conflict markers. Where a file was deleted on one side, decide from its content and its history. Ask me when keeping one side would throw away work from the other.',
    'Then stage only those files with git add, and finish with git commit --no-edit. Do not push, do not abort the merge, and do not touch other files. Holi pushes by itself afterwards.',
  ].join('\n')
}
