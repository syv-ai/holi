import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, test } from 'vitest'

const cwd = fileURLToPath(new URL('..', import.meta.url))
const G = 'test/fixtures/gate'

type Message = { ruleId: string | null; message: string; line: number }
const results = new Map<string, Message[]>()

beforeAll(async () => {
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: `${cwd}/eslint.config.mjs`,
    overrideConfig: {
      settings: {
        'import/resolver': {
          typescript: { alwaysTryTypes: true, project: `${cwd}/test/fixtures/gate/tsconfig.json` },
          node: true,
        },
      },
    },
  })
  for (const r of await eslint.lintFiles([`${G}/**/*.{ts,tsx}`])) {
    results.set(
      r.filePath.slice(r.filePath.indexOf(`${G}/`) + G.length + 1),
      r.messages as Message[],
    )
  }
  const suite = await eslint.lintText(
    "import './other.test.ts'\nexport * from './another-suite.spec'\nvoid import('./lazy-suite.test.js')\nrequire('./required-suite.spec.ts')\nvoid import(`./template.test.ts`)",
    { filePath: `${cwd}/test/example.test.ts` },
  )
  results.set('test/virtual-suite.test.ts', suite[0].messages as Message[])
}, 30_000)

const msgs = (file: string): Message[] => {
  const m = results.get(file)
  if (!m) throw new Error(`fixture not linted: ${file}`)
  return m
}
const gateRules = (file: string): string[] =>
  [
    ...new Set(
      msgs(file)
        .map((m) => m.ruleId ?? 'PARSE-ERROR')
        .filter((id) => !id.startsWith('shadcn/')),
    ),
  ].sort()

describe('layers and the plugin seam', () => {
  const expected: Record<string, string[]> = {
    'renderer/components/ui/vendored.tsx': [],
    'renderer/components/ui/vendored-imports.tsx': ['holi-policy/browser-import'],
    'renderer/main.tsx': ['holi-policy/browser-import'],
    'plugins/p/renderer/test-cap.ts': ['holi-policy/browser-import'],
    'renderer/components/ui/imports-composite.tsx': ['boundaries/element-types'],
    'renderer/composites/imports-feature.tsx': ['boundaries/element-types'],
    'renderer/lib/imports-state.ts': ['boundaries/element-types'],
    'renderer/state/count.ts': [],
    'renderer/features/b/empty-jsx.tsx': ['no-restricted-syntax'],
    'renderer/features/b/browser-imports.ts': ['holi-policy/browser-import'],
    'renderer/features/b/browser-imports-ok.ts': [],
    'plugins/p/renderer/cap-bypass.ts': ['holi-policy/capability-seam'],
    'plugins/p/renderer/cap-bypass-ok.ts': [],
    'renderer/composites/radix.tsx': ['boundaries/external'],
    'renderer/composites/sonner.tsx': ['boundaries/external'],
    'renderer/features/a/uses-feature-b.tsx': [],
    'renderer/features/a/imports-plugin.tsx': ['boundaries/element-types', 'no-restricted-imports'],
    'plugins/p/renderer/ok.tsx': [],
    'plugins/p/renderer/reaches-core.ts': ['boundaries/element-types', 'no-restricted-imports'],
    'plugins/p/renderer/reaches-plugin.tsx': ['boundaries/element-types'],
    'plugins/p/renderer/main-by-value.ts': ['@typescript-eslint/no-restricted-imports'],
    'plugins/q/renderer/other.tsx': [],
  }
  test.each(Object.entries(expected))('%s trips exactly %j', (file, rules) => {
    expect(gateRules(file)).toEqual(rules)
  })

  test('no fixture fails to parse', () => {
    for (const [file, m] of results) {
      expect(
        m.filter((x) => x.ruleId === null),
        file,
      ).toEqual([])
    }
  })
})

test('browser and capability policies cover supported load forms without matching unrelated properties', () => {
  expect(
    msgs('renderer/features/b/browser-imports.ts')
      .filter((m) => m.ruleId === 'holi-policy/browser-import')
      .map((m) => m.line),
  ).toEqual([1, 2, 3, 4, 5, 7, 8])
  expect(
    msgs('plugins/p/renderer/cap-bypass.ts')
      .filter((m) => m.ruleId === 'holi-policy/capability-seam')
      .map((m) => m.line),
  ).toEqual([1, 1, 4, 6, 7, 8, 9, 10, 11])
  expect(msgs('plugins/p/renderer/cap-bypass.ts').filter((m) => m.line >= 12)).toEqual([])
})

test('suites cannot import suites, while helper imports and strings remain valid', () => {
  expect(msgs('test/virtual-suite.test.ts').map((m) => m.line)).toEqual([1, 2, 3, 4, 5])
  expect(msgs('test/suite-import-ok.ts')).toEqual([])
})

describe('native elements, colour and title', () => {
  test('native elements are flagged outside the vendored layer', () => {
    expect(gateRules('renderer/features/b/native.tsx')).toEqual(['no-restricted-syntax'])
    expect(msgs('renderer/features/b/native.tsx').some((m) => /native </.test(m.message))).toBe(
      true,
    )
  })

  test('an arbitrary colour literal is flagged', () => {
    const colour = msgs('renderer/features/b/arbitrary-color.tsx').filter(
      (m) => m.ruleId === 'no-restricted-syntax',
    )
    expect(colour).toHaveLength(1)
    expect(colour[0].message).toMatch(/colour literal/)
  })

  test('native title="" is flagged', () => {
    const m = msgs('renderer/features/b/native-title.tsx')
    expect(m.some((x) => /native title=/.test(x.message))).toBe(true)
  })

  test('an icon in a menu row is flagged, its avatar and shortcut are not', () => {
    const m = msgs('renderer/features/b/menu-icon.tsx').filter((x) => /menu row/.test(x.message))
    expect(m).toHaveLength(2)
  })
})

test('a motion number stated at the call site is flagged', () => {
  const motion = msgs('renderer/features/b/motion.tsx').filter((m) => /motion/i.test(m.message))
  const gate = motion.filter((m) => m.ruleId === 'no-restricted-syntax')
  expect(gate).toHaveLength(9)
})

test('a computed delay and the motion utilities are left alone', () => {
  expect(gateRules('renderer/features/b/motion-ok.tsx')).toEqual([])
  expect(msgs('renderer/features/b/motion-ok.tsx')).toEqual([])
})

test('type under the floor is flagged, and only that', () => {
  const type = msgs('renderer/features/b/type.tsx').filter((m) => /under the floor/.test(m.message))
  expect(type.map((m) => m.line)).toEqual([3, 5, 6])
})

test('hand-assembled type and faded ink are flagged, and only those', () => {
  const m = msgs('renderer/features/b/type-role.tsx')
  expect(m.filter((x) => /hand-assembled type/.test(x.message)).map((x) => x.line)).toEqual([
    3, 5, 6,
  ])
  expect(m.filter((x) => /opacity fade/.test(x.message)).map((x) => x.line)).toEqual([7, 8])
  expect(m.filter((x) => x.line >= 14)).toEqual([])
})

describe('@shadcn/lint', () => {
  const byLine = (file: string, rule: string): number[] => [
    ...new Set(
      msgs(file)
        .filter((m) => m.ruleId === rule)
        .map((m) => m.line),
    ),
  ]

  test('no-restyle: a caller places a component and does not restyle it', () => {
    expect(byLine('renderer/features/b/restyle.tsx', 'shadcn/no-restyle')).toEqual([
      10, 13, 18, 21, 24,
    ])
  })

  test('the token rules each catch their own violation', () => {
    const f = 'renderer/features/b/styles.tsx'
    expect(byLine(f, 'shadcn/no-arbitrary-values')).toEqual([6])
    expect(byLine(f, 'shadcn/no-inline-styles')).toEqual([7])
    expect(byLine(f, 'shadcn/no-unknown-classes')).toEqual([8])
    expect(byLine(f, 'shadcn/require-static-classes')).toEqual([9])
    expect(msgs(f).filter((m) => m.line >= 12)).toEqual([])
  })

  test('the vendored layer is exempt from no-restyle and the arbitrary-value rules', () => {
    expect(msgs('renderer/components/ui/vendored.tsx')).toEqual([])
  })
})
