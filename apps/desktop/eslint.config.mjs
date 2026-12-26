import { plugin as shadcn } from '@shadcn/lint'
import boundaries from 'eslint-plugin-boundaries'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import policy from './design-system.lint.json' with { type: 'json' }
import rendererPolicies from './eslint-policy.mjs'

const RENDERER_ROOTS = ['src/renderer/src', 'test/fixtures/gate/renderer']
const PLUGIN_ROOTS = ['src/plugins', 'test/fixtures/gate/plugins']

const LINTED = [
  'src/renderer/src/**/*.{ts,tsx}',
  'src/plugins/**/*.{ts,tsx}',
  'test/fixtures/gate/**/*.{ts,tsx}',
]
const VENDORED = [
  'src/renderer/src/components/ui/**',
  'test/fixtures/gate/renderer/components/ui/**',
]
const TESTS = [
  '**/__tests__/**',
  '**/*.test.{ts,tsx}',
  'src/plugins/*/test/**',
  'src/renderer/src/test/**',
]
const DESKTOP_NODE_TESTS = ['test/**/*.test.{ts,tsx,mjs}']
const STYLED = [
  'src/renderer/src/**/*.{ts,tsx}',
  'src/plugins/*/renderer/**/*.{ts,tsx}',
  'test/fixtures/gate/**/*.{ts,tsx}',
]

const NATIVE = 'JSXOpeningElement[name.name=/^(button|input|select|textarea|dialog|form)$/]'
const nativeRule = {
  selector: NATIVE,
  message:
    'native <button>/<input>/<select>/<textarea>/<dialog>/<form> outside components/ui. Use the installed component (Button, Input, Select, Textarea, Dialog, Field) from @/components/ui, so focus, disabled and keyboard behaviour stay in one place.',
}

const COLOUR_BODY =
  '(bg|text|border|ring|fill|stroke|from|via|to|outline|decoration|shadow|caret|accent|divide)-\\[(#|rgb|hsl|oklch|oklab|color)'
const colourRules = [
  {
    selector: `Literal[value=/${COLOUR_BODY}/]`,
    message:
      'arbitrary colour literal (bg-[#…], text-[oklch(…)]). Use a semantic token (bg-background, text-primary), so light and dark themes both work.',
  },
  {
    selector: `TemplateElement[value.raw=/${COLOUR_BODY}/]`,
    message:
      'arbitrary colour literal in a template string. Use a semantic token (bg-background, text-primary), so light and dark themes both work.',
  },
]

const MOTION_BODY = '(duration|ease|delay|animate)-\\[|transition-(?!none\\b)[a-z\\[]'
const MOTION_STYLE_KEYS =
  '^(transition|transitionDuration|transitionTimingFunction|transitionDelay|animation|animationDuration|animationTimingFunction|animationDelay)$'
const MOTION_STYLE = `JSXAttribute[name.name='style'] Property[key.name=/${MOTION_STYLE_KEYS}/]`
const motionMessage =
  'motion number stated here. Use the vocabulary from index.css (motion-respond, motion-in-*, motion-out-*, motion-ack-*, motion-pulse), so durations and curves live in one place.'
const motionRules = [
  { selector: `Literal[value=/${MOTION_BODY}/]`, message: motionMessage },
  { selector: `TemplateElement[value.raw=/${MOTION_BODY}/]`, message: motionMessage },
  { selector: `${MOTION_STYLE} > Literal`, message: motionMessage },
  { selector: `${MOTION_STYLE} > TemplateLiteral`, message: motionMessage },
]

const TYPE_BODY =
  'text-\\[(?:(?:[0-9]|1[01])(?:\\.\\d+)?px|0?\\.(?:[0-6]\\d*|7(?:[0-4]\\d*)?)rem)\\]'
const typeMessage =
  'type under the floor (text-[10px], text-[11px]). Use text-xs for meta and text-sm for body, since nothing is smaller than text-xs.'
const typeRules = [
  { selector: `Literal[value=/${TYPE_BODY}/]`, message: typeMessage },
  { selector: `TemplateElement[value.raw=/${TYPE_BODY}/]`, message: typeMessage },
]

const ROLE_SIZE_INK =
  '(?=[\\s\\S]*(?:^|\\s)text-(?:xs|sm)(?:\\s|$))(?=[\\s\\S]*(?:^|\\s)text-(?:muted-)?foreground(?:\\s|$))'
const ROLE_SIZE_WEIGHT =
  '(?=[\\s\\S]*(?:^|\\s)text-(?:base|lg)(?:\\s|$))(?=[\\s\\S]*(?:^|\\s)font-semibold(?:\\s|$))'
const HAND_TYPE = `^(?:${ROLE_SIZE_INK}|${ROLE_SIZE_WEIGHT})`
const handTypeMessage =
  'hand-assembled type (text-xs text-muted-foreground, text-base font-semibold). Use a type role from index.css: type-caption, type-label, type-body, type-eyebrow, type-heading or type-title. A weight beside a role is emphasis (type-body font-medium); a colour beside one is a row that colours itself.'
const INK_FADE = '(?:^|[\\s:])text-(?!(?:xs|sm|base|lg|nav|[0-9]*xl)\\x2f)[a-z]+(?:-[a-z]+)*\\x2f'
const inkFadeMessage =
  'an opacity fade on text colour (text-foreground/70, text-muted-foreground/50). Use the ink token for the tier (text-foreground, text-muted-foreground), so contrast holds in both themes.'
const textRules = [
  { selector: `Literal[value=/${HAND_TYPE}/]`, message: handTypeMessage },
  { selector: `TemplateElement[value.raw=/${HAND_TYPE}/]`, message: handTypeMessage },
  { selector: `Literal[value=/${INK_FADE}/]`, message: inkFadeMessage },
  { selector: `TemplateElement[value.raw=/${INK_FADE}/]`, message: inkFadeMessage },
]

const titleRule = {
  selector: "JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name='title']",
  message:
    'native title="" tooltip. Wrap the element in <Tooltip> from @/components/ui/tooltip, so the hint is styled, delayed and reachable by keyboard (a disabled trigger is the rare exception: eslint-disable this line with a reason).',
}

const MENU_ROW = 'JSXElement[openingElement.name.name=/^(Context|Dropdown)Menu(Item|SubTrigger)$/]'
const MENU_CONTENT = '^(VaultAvatar|OwnerAvatar|PixelPersona|AgentMark|Skeleton|\\w*Shortcut)$'
const menuIconRule = {
  selector: `${MENU_ROW} > JSXElement[openingElement.selfClosing=true]:not([openingElement.name.name=/${MENU_CONTENT}/])`,
  message:
    'an icon in a menu row. A context or ⋯ menu row is its label alone; only an avatar, a mark or a shortcut belongs in one.',
}

const GATE = [
  ...colourRules,
  ...motionRules,
  titleRule,
  ...typeRules,
  ...textRules,
  menuIconRule,
  {
    selector: 'JSXEmptyExpression',
    message: 'Remove the empty JSX expression. It renders nothing.',
  },
]

const elements = [
  ...RENDERER_ROOTS.flatMap((root) => [
    { type: 'ui', pattern: `${root}/components/ui`, mode: 'folder' },
    { type: 'composites', pattern: `${root}/composites`, mode: 'folder' },
    { type: 'features', pattern: `${root}/features/*`, mode: 'folder', capture: ['feature'] },
    { type: 'editor', pattern: `${root}/editor`, mode: 'folder' },
    { type: 'state', pattern: `${root}/state`, mode: 'folder' },
    { type: 'lib', pattern: `${root}/lib`, mode: 'folder' },
    { type: 'hooks', pattern: `${root}/hooks`, mode: 'folder' },
    { type: 'plugin-api', pattern: `${root}/plugin-api`, mode: 'folder' },
  ]),
  ...PLUGIN_ROOTS.map((root) => ({
    type: 'plugins',
    pattern: `${root}/*`,
    mode: 'folder',
    capture: ['plugin'],
  })),
]
const elementTypes = {
  default: 'disallow',
  rules: [
    { from: ['ui'], allow: ['lib', 'hooks'] },
    { from: ['composites'], allow: ['ui', 'editor', 'lib', 'hooks', 'state'] },
    {
      from: ['features'],
      allow: ['ui', 'composites', 'lib', 'hooks', 'state', 'editor', 'plugin-api', 'features'],
    },
    { from: ['editor'], allow: ['lib', 'state'] },
    { from: ['state'], allow: ['lib'] },
    { from: ['hooks'], allow: ['lib', 'state'] },
    { from: ['lib'], allow: [] },
    {
      from: ['plugin-api'],
      allow: ['ui', 'composites', 'features', 'editor', 'state', 'lib', 'hooks'],
    },
    {
      from: ['plugins'],
      allow: ['ui', 'composites', 'plugin-api', ['plugins', { plugin: '${from.plugin}' }]],
    },
  ],
}
const external = {
  default: 'allow',
  rules: [
    {
      from: ['composites', 'features', 'editor', 'state', 'lib', 'hooks', 'plugin-api', 'plugins'],
      disallow: ['@radix-ui/*', 'radix-ui', 'radix-ui/*', '@base-ui/react', '@base-ui/react/*'],
      message:
        'Radix (radix-ui, @radix-ui/*) and Base UI (@base-ui/react) are imported only inside components/ui. Use the installed component, or add one with the shadcn CLI, so every overlay and control behaves the same.',
    },
    {
      from: ['composites', 'features', 'editor', 'state', 'hooks', 'plugin-api', 'plugins'],
      disallow: ['sonner'],
      message:
        'sonner is imported only by lib/toast and components/ui/sonner. Import toast from @/lib/toast (core) or @/plugin-api (plugins), so an error stays until it is closed.',
    },
  ],
}

const PLUGIN_FILES = ['src/plugins/**/*.{ts,tsx}', 'test/fixtures/gate/plugins/**/*.{ts,tsx}']
const CORE_RENDERER_FILES = [
  'src/renderer/src/**/*.{ts,tsx}',
  'test/fixtures/gate/renderer/**/*.{ts,tsx}',
]
const ROOT_FILES = ['src/renderer/src/main.tsx']
const intoPlugins = {
  regex: '^(\\.\\./)+plugins(/|$)',
  message:
    'core does not import a plugin. Only main.tsx installs the plugin list, so core stays plugin-free.',
}
const pluginImports = [
  {
    regex: '^@/(?!(components/ui|composites|plugin-api|test)(/|$))',
    message:
      'a plugin reaches core through @/plugin-api (plus components/ui and composites). Export what you need from plugin-api instead, so core can change without breaking plugins.',
  },
  {
    regex: '^(\\.\\./){2,}(?!main/plugin-api$)(main|renderer|preload)(/|$)',
    message:
      "a plugin's main side reaches core only through main/plugin-api, so core's internals stay private.",
  },
]

export default [
  { ignores: ['out/**', 'dist/**', '**/node_modules/**'] },

  {
    files: LINTED,
    plugins: { boundaries, 'react-hooks': reactHooks },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' },
    },
    settings: {
      'boundaries/include': LINTED,
      'boundaries/elements': elements,
      'import/resolver': {
        typescript: { alwaysTryTypes: true, project: 'tsconfig.json' },
        node: true,
      },
    },
  },

  {
    files: LINTED,
    rules: {
      'boundaries/element-types': ['error', elementTypes],
      'boundaries/external': ['error', external],
    },
  },
  {
    files: LINTED,
    ignores: VENDORED,
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-syntax': ['error', nativeRule, ...GATE],
    },
  },

  {
    files: TESTS,
    rules: {
      'no-restricted-syntax': 'off',
      'boundaries/element-types': 'off',
      'boundaries/external': 'off',
    },
  },

  {
    files: STYLED,
    ignores: TESTS,
    plugins: { shadcn },
    settings: {
      shadcn: {
        componentImports: ['^@/components/ui(/|$)', '^@/composites(/|$)'],
        note: 'Styling rules: docs/renderer.md. Every lint rule and its fix: .agents/skills/holi-rules/SKILL.md.',
      },
    },
    rules: { ...policy.rules },
  },
  ...policy.overrides,

  {
    files: [...CORE_RENDERER_FILES, ...PLUGIN_FILES],
    ignores: [...TESTS, 'src/plugins/*/main/**', 'src/plugins/*/shared/**'],
    plugins: { 'holi-policy': rendererPolicies },
    rules: { 'holi-policy/browser-import': 'error' },
  },
  {
    files: [
      'src/plugins/*/renderer/**/*.{ts,tsx}',
      'test/fixtures/gate/plugins/*/renderer/**/*.{ts,tsx}',
    ],
    ignores: [...TESTS, '**/*-cap.ts'],
    plugins: { 'holi-policy': rendererPolicies },
    rules: { 'holi-policy/capability-seam': 'error' },
  },
  {
    files: CORE_RENDERER_FILES,
    ignores: ROOT_FILES,
    rules: { 'no-restricted-imports': ['error', { patterns: [intoPlugins] }] },
  },
  {
    files: PLUGIN_FILES,
    rules: { 'no-restricted-imports': ['error', { patterns: pluginImports }] },
  },
  {
    files: [
      'src/plugins/*/renderer/**/*.{ts,tsx}',
      'test/fixtures/gate/plugins/*/renderer/**/*.{ts,tsx}',
    ],
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^\\.\\./main(/|$)',
              allowTypeImports: true,
              message:
                "a plugin's renderer imports its main side as types only, so main-process code never reaches the renderer bundle.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'src/plugins/*/renderer/**/*.{ts,tsx}',
      'test/fixtures/gate/plugins/*/renderer/**/*.{ts,tsx}',
    ],
    ignores: TESTS,
    rules: {
      'no-restricted-syntax': ['error', nativeRule, ...GATE],
    },
  },
  {
    files: [
      ...DESKTOP_NODE_TESTS,
      'src/renderer/src/**/*.test.{ts,tsx}',
      'src/plugins/**/*.test.{ts,tsx}',
      'test/fixtures/gate/test/**/*.{ts,tsx,mjs}',
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, 'holi-policy': rendererPolicies },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'holi-policy/suite-import': 'error' },
  },
  {
    files: ['src/plugins/*/test/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [pluginImports[0]] }] },
  },
  {
    files: ['src/plugins/*/main/**/*.{ts,tsx}', 'src/plugins/*/shared/**/*.{ts,tsx}'],
    rules: { 'no-restricted-syntax': 'off' },
  },
]
