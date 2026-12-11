import { describe, expect, it } from 'vitest'
import { fenceLanguage, fenceLanguageId } from '../fence-languages'

describe('fenceLanguageId', () => {
  it('takes the bare name', () => {
    expect(fenceLanguageId('python')).toBe('python')
  })

  it('lowercases', () => {
    expect(fenceLanguageId('Python')).toBe('python')
    expect(fenceLanguageId('JSON')).toBe('json')
  })

  it('drops everything after the first word', () => {
    expect(fenceLanguageId('js title="app.js"')).toBe('js')
    expect(fenceLanguageId('python {1,3}')).toBe('python')
    expect(fenceLanguageId('{r setup}')).toBe('r')
  })

  it('drops a leading dot', () => {
    expect(fenceLanguageId('.ts')).toBe('ts')
  })

  it('is empty for a bare fence', () => {
    expect(fenceLanguageId('')).toBe('')
    expect(fenceLanguageId('   ')).toBe('')
  })
})

describe('fenceLanguage', () => {
  it('is null for a bare fence, so it renders as it always did', () => {
    expect(fenceLanguage('')).toBeNull()
  })

  it('is null for a language we do not carry', () => {
    expect(fenceLanguage('brainfuck')).toBeNull()
  })

  it('resolves the language the bug was reported against', () => {
    expect(fenceLanguage('python')).not.toBeNull()
  })

  it('resolves through the info-string noise', () => {
    expect(fenceLanguage('js title="app.js"')).toBe(fenceLanguage('javascript'))
  })

  it('returns the same instance for the same language', () => {
    expect(fenceLanguage('python')).toBe(fenceLanguage('py'))
    expect(fenceLanguage('ts')).toBe(fenceLanguage('typescript'))
  })

  it('keeps the dialects apart', () => {
    expect(fenceLanguage('ts')).not.toBe(fenceLanguage('js'))
    expect(fenceLanguage('tsx')).not.toBe(fenceLanguage('ts'))
    expect(fenceLanguage('r')).not.toBe(fenceLanguage('ruby'))
  })

  it('resolves every name in the table', () => {
    const names = [
      'javascript',
      'js',
      'mjs',
      'cjs',
      'node',
      'jsx',
      'typescript',
      'ts',
      'tsx',
      'html',
      'htm',
      'xml',
      'svg',
      'css',
      'json',
      'jsonc',
      'json5',
      'yaml',
      'yml',
      'markdown',
      'md',
      'python',
      'py',
      'shell',
      'sh',
      'bash',
      'zsh',
      'console',
      'shell-session',
      'sql',
      'go',
      'golang',
      'rust',
      'rs',
      'ruby',
      'rb',
      'java',
      'c',
      'c++',
      'cpp',
      'c#',
      'csharp',
      'cs',
      'objc',
      'kotlin',
      'kt',
      'scala',
      'swift',
      'dart',
      'groovy',
      'clojure',
      'erlang',
      'haskell',
      'hs',
      'julia',
      'lua',
      'perl',
      'r',
      'powershell',
      'ps1',
      'toml',
      'ini',
      'conf',
      'env',
      'dotenv',
      'properties',
      'diff',
      'patch',
      'dockerfile',
      'docker',
      'cmake',
      'nginx',
      'http',
      'protobuf',
      'proto',
      'latex',
      'tex',
    ]
    for (const name of names) {
      expect(fenceLanguage(name), name).not.toBeNull()
    }
  })
})
