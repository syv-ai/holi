import { css } from '@codemirror/lang-css'
import { colorPicker, wrapperClassName } from '@replit/codemirror-css-color-picker'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { json, jsonParseLinter } from '@codemirror/lang-json'
import { yaml } from '@codemirror/lang-yaml'
import { StreamLanguage } from '@codemirror/language'
import { linter, type Diagnostic } from '@codemirror/lint'
import type { Extension } from '@codemirror/state'
import { EditorView, showPanel, type Panel } from '@codemirror/view'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { parse as parseYaml, YAMLParseError } from 'yaml'

type LangId = 'json' | 'yaml' | 'toml' | 'ini' | 'shell' | 'javascript' | 'html' | 'css'

interface Lang {
  cm?: LangId
  shiki?: string
}
const lang = (shiki: string | undefined, cm?: LangId): Lang => ({ shiki, cm })

const BY_EXT: Record<string, Lang> = {
  astro: lang('astro'),
  bash: lang('shell', 'shell'),
  c: lang('c'),
  cc: lang('cpp'),
  cfg: lang(undefined, 'ini'),
  cjs: lang('javascript', 'javascript'),
  conf: lang(undefined, 'ini'),
  cpp: lang('cpp'),
  cs: lang('csharp'),
  css: lang('css', 'css'),
  cts: lang('typescript'),
  diff: lang('diff'),
  env: lang(undefined, 'ini'),
  go: lang('go'),
  gql: lang('graphql'),
  graphql: lang('graphql'),
  h: lang('c'),
  hpp: lang('cpp'),
  htm: lang('html', 'html'),
  html: lang('html', 'html'),
  ini: lang('ini', 'ini'),
  java: lang('java'),
  js: lang('javascript', 'javascript'),
  json: lang('json', 'json'),
  jsonc: lang('json', 'json'),
  json5: lang('json'),
  jsx: lang('jsx'),
  kt: lang('kotlin'),
  kts: lang('kotlin'),
  less: lang('less'),
  mdx: lang('mdx'),
  mjs: lang('javascript', 'javascript'),
  mts: lang('typescript'),
  patch: lang('diff'),
  php: lang('php'),
  properties: lang(undefined, 'ini'),
  py: lang('python'),
  rb: lang('ruby'),
  rs: lang('rust'),
  scss: lang('scss'),
  sh: lang('shell', 'shell'),
  sql: lang('sql'),
  svelte: lang('svelte'),
  svg: lang('xml'),
  swift: lang('swift'),
  toml: lang('toml', 'toml'),
  ts: lang('typescript'),
  tsx: lang('tsx'),
  vue: lang('vue'),
  xml: lang('xml'),
  yaml: lang('yaml', 'yaml'),
  yml: lang('yaml', 'yaml'),
  zsh: lang('shell', 'shell'),
}

const BY_NAME: Record<string, Lang> = {
  dockerfile: lang('docker'),
  makefile: lang('makefile'),
  gnumakefile: lang('makefile'),
  '.npmrc': lang('ini'),
  '.editorconfig': lang('ini'),
  '.gitconfig': lang('ini'),
  '.zshrc': lang('shell', 'shell'),
  '.bashrc': lang('shell', 'shell'),
  '.profile': lang('shell'),
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1).toLowerCase()

function langOf(path: string): Lang {
  const base = baseName(path)
  const named = BY_NAME[base]
  if (named !== undefined) return named
  if (base === '.env' || base.startsWith('.env.')) return lang('dotenv', 'ini')
  if (base.endsWith('.dockerfile')) return lang('docker')
  if (base.startsWith('.')) {
    return base.endsWith('rc') &&
      (base.includes('bash') || base.includes('zsh') || base.includes('sh'))
      ? lang(undefined, 'shell')
      : {}
  }
  const dot = base.lastIndexOf('.')
  return dot > 0 ? (BY_EXT[base.slice(dot + 1)] ?? {}) : {}
}

/** @public */
export function languageIdForPath(path: string): LangId | null {
  return langOf(path).cm ?? null
}

export function codeLanguage(path: string): string | undefined {
  return langOf(path).shiki
}

const LEGACY: Record<'toml' | 'ini' | 'shell', StreamLanguage<unknown>> = {
  toml: StreamLanguage.define(toml),
  ini: StreamLanguage.define(properties),
  shell: StreamLanguage.define(shell),
}

function yamlLinter(): Extension {
  return linter((view): Diagnostic[] => {
    const text = view.state.doc.toString()
    if (text.trim() === '') return []
    try {
      parseYaml(text)
      return []
    } catch (err) {
      const len = view.state.doc.length
      if (err instanceof YAMLParseError) {
        const [from, to] = err.pos
        return [
          {
            from: Math.min(from, len),
            to: Math.min(Math.max(to, from + 1), len),
            severity: 'error',
            message: err.message,
          },
        ]
      }
      return [
        {
          from: 0,
          to: len,
          severity: 'error',
          message: err instanceof Error ? err.message : 'Invalid YAML',
        },
      ]
    }
  })
}

const colorSwatchLook = EditorView.theme({
  [`.${wrapperClassName}`]: { outline: 'none', borderRadius: '2px' },
})

export function languageForPath(path: string): Extension[] {
  const id = languageIdForPath(path)
  if (id === null) return []
  if (id === 'json') return [json(), linter(jsonParseLinter())]
  if (id === 'yaml') return [yaml(), yamlLinter()]
  if (id === 'javascript') return [javascript()]
  if (id === 'html') return [html(), colorPicker, colorSwatchLook]
  if (id === 'css') return [css(), colorPicker, colorSwatchLook]
  return [LEGACY[id]]
}

export function syntaxValid(path: string, text: string): boolean {
  if (text.trim() === '') return true
  const id = languageIdForPath(path)
  try {
    if (id === 'json') JSON.parse(text)
    else if (id === 'yaml') parseYaml(text)
    else return true
    return true
  } catch {
    return false
  }
}

export function validityStatus(path: string): Extension {
  const id = languageIdForPath(path)
  if (id !== 'json' && id !== 'yaml') return []
  const label = id.toUpperCase()
  return showPanel.of((view): Panel => {
    const dom = document.createElement('div')
    dom.className = 'cm-validity'
    const dot = document.createElement('span')
    dot.className = 'cm-validity-dot'
    const text = document.createElement('span')
    text.className = 'cm-validity-label'
    dom.append(dot, text)
    const paint = (v: EditorView) => {
      const ok = syntaxValid(path, v.state.doc.toString())
      dom.classList.toggle('cm-validity-invalid', !ok)
      text.textContent = ok ? label : `Invalid ${label}`
      dom.title = ok
        ? `${label} — valid`
        : `${label} does not parse — autosave paused until it is fixed`
    }
    paint(view)
    return {
      dom,
      top: false,
      update: (u) => {
        if (u.docChanged) paint(u.view)
      },
    }
  })
}
