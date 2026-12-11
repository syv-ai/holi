export function vaultReadme(name: string, purpose = ''): string {
  const answer = purpose.trim()
  return [
    `# ${name}`,
    ...(answer === '' ? [] : ['', answer]),
    '',
    '## Folders',
    '',
    'What each top-level folder holds, one line each.',
    '',
  ].join('\n')
}
