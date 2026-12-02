const credentialPattern = /(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]+/g
const urlPattern = /https?:\/\/[^\s'\"]+/g
const pathPattern = /(?:[A-Za-z]:\\|\/)[^\s'\"]+/g

function sanitize(text: string, roots: readonly string[]): string {
  const serializedRoots = roots
    .flatMap((root) => [root, JSON.stringify(root).slice(1, -1)])
    .filter(Boolean)
    .sort((left, right) => right.length - left.length)
  let safe = text
  for (const root of serializedRoots) {
    const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    safe = safe.replace(new RegExp(escapedRoot + String.raw`(?:[/\\][^\r\n"'<>]*)?`, 'g'), '[path]')
  }
  return safe
    .replace(urlPattern, '[url]')
    .replace(pathPattern, '[path]')
    .replace(credentialPattern, '[credential]')
}

/** Format a diagnostic report without exposing known fixture paths or credentials. */
export function formatDiagnosticReport(
  message: string,
  details: readonly string[],
  roots: readonly string[],
): string {
  return sanitize([message, ...details].join('\n'), roots)
}
