import { describe, expect, it } from 'vitest'
import {
  shownPathOrNull,
  AGENT_SURFACE_FILES,
  GITKEEP,
  LOCAL_ONLY_IGNORE_LINES,
  PathSafetyError,
  VAULT_CONFIG_FILES,
  isAgentSurfacePath,
  isHiddenPath,
  isKeepFile,
  isLocalOnlyPath,
  keptInVaultPath,
  keptLocalPath,
  movesThatShare,
  isSecretPath,
  isVaultConfigPath,
  isVaultPath,
  vaultRelPath,
} from '../src/path-safety'

describe('isHiddenPath (explorer show/hide)', () => {
  it('hides a dot-prefixed file or dir at the root', () => {
    expect(isHiddenPath('.gitignore')).toBe(true)
    expect(isHiddenPath('.holi/vault')).toBe(true)
    expect(isHiddenPath('.claude/settings.json')).toBe(true)
  })

  it('hides a dot-prefixed segment at any depth', () => {
    expect(isHiddenPath('projects/.secret/notes.md')).toBe(true)
    expect(isHiddenPath('a/b/.foo')).toBe(true)
  })

  it('does not hide ordinary content', () => {
    expect(isHiddenPath('notes/plan.md')).toBe(false)
    expect(isHiddenPath('projects/q2/roadmap.md')).toBe(false)
  })

  it('always surfaces the managed markdown files (they are not dot-prefixed)', () => {
    for (const p of ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md']) {
      expect(isHiddenPath(p)).toBe(false)
    }
  })
})

describe('isKeepFile (folder marker)', () => {
  it('matches a .gitkeep by basename at any depth', () => {
    expect(isKeepFile(GITKEEP)).toBe(true)
    expect(isKeepFile('bolig/.gitkeep')).toBe(true)
    expect(isKeepFile('a/b/c/.gitkeep')).toBe(true)
  })

  it('does not match ordinary files (including other dotfiles)', () => {
    expect(isKeepFile('bolig/note.md')).toBe(false)
    expect(isKeepFile('.gitignore')).toBe(false)
    expect(isKeepFile('.gitkeep.md')).toBe(false)
  })
})

describe('isVaultConfigPath (config-conflict prominence)', () => {
  it('matches exactly the shared, committed config files', () => {
    for (const p of VAULT_CONFIG_FILES) {
      expect(isVaultConfigPath(p)).toBe(true)
    }
    expect(isVaultConfigPath('.holi/settings/app.yaml')).toBe(true)
    expect(isVaultConfigPath('.claude/settings.json')).toBe(true)
  })

  it('does not match machine-local overrides (they never sync, so never conflict)', () => {
    expect(isVaultConfigPath('.holi/settings/app.local.yaml')).toBe(false)
  })

  it('does not match other files in the config dirs, or ordinary content', () => {
    for (const p of [
      '.holi/settings/theme.yaml',
      '.holi/vault',
      '.claude/agents/foo.md',
      'settings.json',
      'notes/settings.json',
      'projects/plan.md',
    ]) {
      expect(isVaultConfigPath(p)).toBe(false)
    }
  })
})

describe('vaultRelPath (pure lexical validation)', () => {
  it('accepts a plain relative path and returns it unchanged', () => {
    expect(vaultRelPath('projects/q2/roadmap.md')).toBe('projects/q2/roadmap.md')
  })

  it('rejects `..` traversal anywhere in the path', () => {
    expect(() => vaultRelPath('../etc/passwd')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('a/../b')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('a/b/..')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('..')).toThrow(PathSafetyError)
  })

  it('rejects absolute paths in every flavor (POSIX, drive letter, UNC) and backslashes', () => {
    expect(() => vaultRelPath('/etc/passwd')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('C:/windows/system32')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('C:\\windows')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('\\\\server\\share')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('notes\\draft.md')).toThrow(PathSafetyError)
  })

  it('rejects empty paths and NUL bytes', () => {
    expect(() => vaultRelPath('')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('a/b\0.md')).toThrow(PathSafetyError)
  })

  it('normalizes ./ segments, doubled slashes, and trailing slashes', () => {
    expect(vaultRelPath('./a/b.md')).toBe('a/b.md')
    expect(vaultRelPath('a//b.md')).toBe('a/b.md')
    expect(vaultRelPath('a/b/')).toBe('a/b')
    expect(vaultRelPath('a/./b.md')).toBe('a/b.md')
  })

  it('rejects paths that normalize to nothing', () => {
    expect(() => vaultRelPath('.')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('./')).toThrow(PathSafetyError)
    expect(() => vaultRelPath('//')).toThrow(PathSafetyError)
  })

  it('keeps dotfiles and unicode names legal', () => {
    expect(vaultRelPath('.claude/settings.json')).toBe('.claude/settings.json')
    expect(vaultRelPath('AGENTS.md')).toBe('AGENTS.md')
    expect(vaultRelPath('nøter/æøå.md')).toBe('nøter/æøå.md')
  })
})

describe('isVaultPath (a path that is already a vault path)', () => {
  it('is true only for a path vaultRelPath leaves as it is', () => {
    expect(isVaultPath('kunder/a.md')).toBe(true)
    for (const path of ['kunder//a.md', './kunder/a.md', 'kunder/./a.md', 'kunder/a.md/'])
      expect(isVaultPath(path)).toBe(false)
    for (const path of ['', '../a.md', 'kunder/../a.md', '/etc/passwd', 'kunder\\a.md', 'C:a.md'])
      expect(isVaultPath(path)).toBe(false)
  })
})

describe('LOCAL_ONLY_IGNORE_LINES', () => {
  const ignoredBy = (lines: readonly string[], path: string) =>
    lines.some((line) => {
      const segments = path.split('/')
      if (!line.includes('*')) return path === line || segments.includes(line)
      const re = new RegExp(
        `^${line
          .split('*')
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')}$`,
      )
      return segments.some((s) => re.test(s))
    })

  it('ignores exactly what isLocalOnlyPath refuses to treat as vault content', () => {
    for (const path of [
      'USER.local.md',
      '.holi/settings/app.local.yaml',
      '.holi/context.local.json',
      '.holi/settings/theme.local.yaml',
      'CLAUDE.local.md',
    ]) {
      expect(isLocalOnlyPath(path)).toBe(true)
      expect(ignoredBy(LOCAL_ONLY_IGNORE_LINES, path)).toBe(true)
    }
  })

  it('treats everything under a .local. folder as local, as git does', () => {
    for (const path of ['Home.local.app', 'Home.local.app/index.html', 'a/x.local.d/y.md']) {
      expect(isLocalOnlyPath(path)).toBe(true)
      expect(ignoredBy(LOCAL_ONLY_IGNORE_LINES, path)).toBe(true)
    }
  })

  it('keeps secret files local and ignored in any folder, and nothing a note could be called', () => {
    for (const path of [
      '.env',
      '.env.local',
      'Work/.env.production',
      '.secrets',
      'a/.secrets.json',
    ]) {
      expect(isSecretPath(path)).toBe(true)
      expect(isLocalOnlyPath(path)).toBe(true)
      expect(ignoredBy(LOCAL_ONLY_IGNORE_LINES, path)).toBe(true)
    }
    for (const path of ['env.md', 'secrets.md', '.envrc', 'notes/.environment.md']) {
      expect(isSecretPath(path)).toBe(false)
      expect(ignoredBy(LOCAL_ONLY_IGNORE_LINES, path)).toBe(false)
    }
  })

  it('does not ignore ordinary vault content — incl. a bare USER.md (local-ness is read off the path)', () => {
    for (const path of [
      'AGENTS.md',
      'MEMORY.md',
      'USER.md',
      'notes/user.md',
      'projects/local-plans.md',
      'notes/local/a.md',
      'a.localx.md',
      'Home.app/index.html',
    ]) {
      expect(isLocalOnlyPath(path)).toBe(false)
      expect(ignoredBy(LOCAL_ONLY_IGNORE_LINES, path)).toBe(false)
    }
  })
})

describe('isAgentSurfacePath (what a vault app may never touch)', () => {
  it('matches the four managed instruction files', () => {
    for (const path of AGENT_SURFACE_FILES) {
      expect(isAgentSurfacePath(path)).toBe(true)
    }
    expect([...AGENT_SURFACE_FILES]).toEqual([
      'AGENTS.md',
      'CLAUDE.md',
      'MEMORY.md',
      'USER.local.md',
    ])
  })

  it('matches everything under .claude/ — settings, hooks and skills alike', () => {
    expect(isAgentSurfacePath('.claude/settings.json')).toBe(true)
    expect(isAgentSurfacePath('.claude/hooks/google-send-gate.mjs')).toBe(true)
    expect(isAgentSurfacePath('.claude/skills/theme/SKILL.md')).toBe(true)
  })

  it('matches everything under .holi/memory/ — MEMORY.md subdivided is still memory', () => {
    expect(isAgentSurfacePath('.holi/memory/shell-quirks.md')).toBe(true)
    expect(isAgentSurfacePath('.holi/memory/people/ada.md')).toBe(true)
    expect(isAgentSurfacePath('.holi/memory/index.md')).toBe(true)
    expect(isAgentSurfacePath('.holi/memory/salary.local.md')).toBe(true)
  })

  it("covers scheduled agents' prompts, which the agent runs unattended", () => {
    expect(isAgentSurfacePath('.holi/schedules/inbox-triage.md')).toBe(true)
    expect(isAgentSurfacePath('.holi/schedules/mine.local.md')).toBe(true)
    expect(isAgentSurfacePath('notes/.holi/schedules/x.md')).toBe(false)
  })

  it('is an exact match at the root, so a same-named note elsewhere is ordinary content', () => {
    expect(isAgentSurfacePath('notes/AGENTS.md')).toBe(false)
    expect(isAgentSurfacePath('agents.md')).toBe(false)
    expect(isAgentSurfacePath('inbox.md')).toBe(false)
    expect(isAgentSurfacePath('notes/memory/x.md')).toBe(false)
    expect(isAgentSurfacePath('memory.md')).toBe(false)
  })

  it('leaves the rest of .holi/ alone — that is Holi config, not the agent surface', () => {
    expect(isAgentSurfacePath('.holi/settings/app.yaml')).toBe(false)
    expect(isAgentSurfacePath('.holi/settings/theme.yaml')).toBe(false)
    expect(isAgentSurfacePath('.holi/apps/retro/index.html')).toBe(false)
  })

  it('leaves git hooks out — they are not vault content', () => {
    expect(isAgentSurfacePath('.holi/git-hooks/pre-commit')).toBe(false)
  })
})

describe('shownPathOrNull (what a person may be shown in a tab)', () => {
  it('refuses machine state, in any case macOS would open, and secret files', () => {
    for (const path of ['.holi/state/bridge.local.json', '.Holi/STATE/x', '.env', 'a/.secrets/k']) {
      expect(shownPathOrNull(path)).toBeNull()
    }
  })

  it('refuses what is not a vault path, and normalises what is', () => {
    expect(shownPathOrNull('../x.md')).toBeNull()
    expect(shownPathOrNull('/etc/passwd')).toBeNull()
    expect(shownPathOrNull('./notes//a.md')).toBe('notes/a.md')
    expect(shownPathOrNull('.holi/memory/x.md')).toBe('.holi/memory/x.md')
  })
})

describe('keptInVaultPath', () => {
  it('does not turn a marker alone into an extension-only name', () => {
    expect(keptInVaultPath('.local.md')).toBeNull()
    expect(keptInVaultPath('notes/.local.local.md')).toBeNull()
    expect(keptInVaultPath('notes/.draft.local.md')).toBe('notes/.draft.md')
  })

  it('takes the marker out of a file name', () => {
    expect(keptInVaultPath('attachments/report.local.pdf')).toBe('attachments/report.pdf')
    expect(keptInVaultPath('USER.local.md')).toBe('USER.md')
    expect(keptInVaultPath('a/notes 2.local.md')).toBe('a/notes 2.md')
  })

  it('refuses a file the marker in its name does not keep local', () => {
    expect(keptInVaultPath('attachments/report.pdf')).toBeNull()
    expect(keptInVaultPath('Home.local.app/index.html')).toBeNull()
    expect(keptInVaultPath('.env.local.txt')).toBeNull()
    expect(keptInVaultPath('config/.secrets.local.yaml')).toBeNull()
  })
})

describe('keptLocalPath', () => {
  it('puts the marker before the extension, where keptInVaultPath takes it out again', () => {
    for (const path of ['Untitled.md', 'inbox/photo 2.png', 'a/archive.tar.gz']) {
      const local = keptLocalPath(path)
      expect(local).not.toBeNull()
      expect(isLocalOnlyPath(local!)).toBe(true)
      expect(keptInVaultPath(local!)).toBe(path)
    }
  })

  it('leaves a path that is already local as it is', () => {
    expect(keptLocalPath('USER.local.md')).toBe('USER.local.md')
    expect(keptLocalPath('Home.local.app/index.html')).toBe('Home.local.app/index.html')
    expect(keptLocalPath('.env')).toBe('.env')
  })

  it('refuses a name with no extension to put the marker before', () => {
    expect(keptLocalPath('Makefile')).toBeNull()
    expect(keptLocalPath('notes/.gitkeep')).toBeNull()
    expect(keptLocalPath('trailing.')).toBeNull()
  })
})

describe('movesThatShare', () => {
  it('finds the moves that take a file out from under the local rule', () => {
    const renamed = { from: 'Untitled.local.md', to: 'Plan.md' }
    const draggedOut = { from: 'Home.local.app/notes.md', to: 'notes.md' }
    expect(
      movesThatShare([
        renamed,
        draggedOut,
        { from: 'a.local.md', to: 'inbox/a.local.md' },
        { from: 'a.md', to: 'b.md' },
        { from: 'b.md', to: 'b.local.md' },
      ]),
    ).toEqual([renamed, draggedOut])
  })
})
