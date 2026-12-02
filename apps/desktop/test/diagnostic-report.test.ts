import { describe, expect, it } from 'vitest'
import { formatDiagnosticReport } from './diagnostic-report'

describe('activity failure diagnostics', () => {
  it('redacts known roots in plain and JSON-escaped paths while preserving useful details', () => {
    const posixRoot = '/Users/Case User/Library/Application Support/Holi'
    const windowsRoot = 'C:\\Users\\Case User\\AppData\\Local\\Holi'
    const serialized = JSON.stringify({
      posix: `${posixRoot}/vault with spaces/note.md`,
      windows: `${windowsRoot}\\vault with spaces\\note.md`,
      code: 'ENOENT',
    })

    const report = formatDiagnosticReport(
      'could not inspect activity',
      [
        `working tree: ${serialized}`,
        `plain Windows root: ${windowsRoot}\\note.md`,
        `failed URL: https://example.invalid/repo?token=ghs_secretsecretsecret1`,
        'details: useful Git failure code EACCES',
      ],
      [posixRoot, windowsRoot],
    )

    expect(report).toContain('could not inspect activity')
    expect(report).toContain('ENOENT')
    expect(report).toContain('EACCES')
    expect(report).toContain('[url]')
    expect(report).not.toContain('example.invalid')
    expect(report).not.toContain('ghs_secretsecretsecret1')
    expect(report).not.toContain('User')
    expect(report).not.toContain('Support')
    expect(report).not.toContain('with spaces')
    expect(report).not.toContain('note.md')
    for (const root of [posixRoot, windowsRoot]) {
      expect(report).not.toContain(root)
      expect(report).not.toContain(JSON.stringify(root).slice(1, -1))
    }
  })
})
