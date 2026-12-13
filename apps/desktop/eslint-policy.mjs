import { builtinModules } from 'node:module'

const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]))
const forbidden = (source) =>
  typeof source === 'string' &&
  (builtins.has(source) ||
    source.startsWith('node:') ||
    source === 'electron' ||
    source.startsWith('electron/') ||
    source === '@holi/shared/path-safety-node')
const staticSource = (node) => node.source?.value
const literalLoad = (node) => {
  const arg = node.arguments?.[0]
  if (arg?.type === 'Literal') return arg.value
  if (arg?.type === 'TemplateLiteral' && arg.expressions.length === 0)
    return arg.quasis[0].value.cooked
  return undefined
}
const seam = (source) =>
  source === '@/plugin-api' || source === '@/plugin-api/index' || source === '@/plugin-api/index.ts'
const suiteSource = (source) =>
  typeof source === 'string' && /(?:^|\/)[^/]+\.(?:test|spec)(?:\.[cm]?[jt]sx?)?$/.test(source)
const report = (context, node, message) => context.report({ node, message })
const nameOf = (node) => node?.name

export default {
  rules: {
    'browser-import': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          forbidden:
            'A browser renderer module cannot load Node, Electron, or Node-only shared modules.',
        },
      },
      create(context) {
        return {
          ImportDeclaration(node) {
            if (forbidden(staticSource(node)))
              report(
                context,
                node,
                'A browser renderer module cannot load Node, Electron, or Node-only shared modules.',
              )
          },
          ExportNamedDeclaration(node) {
            if (forbidden(staticSource(node)))
              report(
                context,
                node,
                'A browser renderer module cannot load Node, Electron, or Node-only shared modules.',
              )
          },
          ExportAllDeclaration(node) {
            if (forbidden(staticSource(node)))
              report(
                context,
                node,
                'A browser renderer module cannot load Node, Electron, or Node-only shared modules.',
              )
          },
          CallExpression(node) {
            if (nameOf(node.callee) === 'require' && forbidden(literalLoad(node)))
              report(
                context,
                node,
                'A browser renderer module cannot load Node, Electron, or Node-only shared modules.',
              )
          },
          ImportExpression(node) {
            if (
              forbidden(
                node.source.type === 'Literal'
                  ? node.source.value
                  : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
                    ? node.source.quasis[0].value.cooked
                    : undefined,
              )
            )
              report(
                context,
                node,
                'A browser renderer module cannot load Node, Electron, or Node-only shared modules.',
              )
          },
        }
      },
    },
    'capability-seam': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          forbidden: 'Direct capClient and tRPC access belongs in a *-cap.ts module.',
          seam: 'Loading or re-exporting the plugin seam belongs in a *-cap.ts module.',
        },
      },
      create(context) {
        const importedNamespace = (identifier) => {
          let scope = context.sourceCode.getScope(identifier)
          while (scope) {
            const variable = scope.set.get(identifier.name)
            if (variable)
              return variable.defs.some(
                (definition) =>
                  definition.type === 'ImportBinding' &&
                  definition.node.type === 'ImportNamespaceSpecifier' &&
                  seam(definition.parent.source.value),
              )
            scope = scope.upper
          }
          return false
        }
        const hit = (node, type = 'forbidden') =>
          report(
            context,
            node,
            type === 'seam'
              ? 'Loading or re-exporting the plugin seam belongs in a *-cap.ts module.'
              : 'Direct capClient and tRPC access belongs in a *-cap.ts module.',
          )
        return {
          ImportDeclaration(node) {
            if (!seam(staticSource(node))) return
            for (const specifier of node.specifiers) {
              if (
                specifier.type === 'ImportSpecifier' &&
                ['capClient', 'trpc'].includes(specifier.imported.name)
              ) {
                hit(specifier)
              }
            }
          },
          ExportNamedDeclaration(node) {
            if (!seam(staticSource(node))) return
            for (const specifier of node.specifiers ?? []) {
              if (
                specifier.type === 'ExportNamespaceSpecifier' ||
                ['capClient', 'trpc'].includes(specifier.local.name ?? specifier.exported.name)
              )
                hit(specifier)
            }
          },
          ExportAllDeclaration(node) {
            if (seam(staticSource(node))) hit(node, 'seam')
          },
          CallExpression(node) {
            if (nameOf(node.callee) === 'require' && seam(literalLoad(node))) hit(node, 'seam')
          },
          ImportExpression(node) {
            const source =
              node.source.type === 'Literal'
                ? node.source.value
                : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
                  ? node.source.quasis[0].value.cooked
                  : undefined
            if (seam(source)) hit(node, 'seam')
          },
          MemberExpression(node) {
            if (
              node.object.type === 'Identifier' &&
              importedNamespace(node.object) &&
              ['capClient', 'trpc'].includes(
                node.computed ? node.property.value : node.property.name,
              )
            )
              hit(node)
          },
          VariableDeclarator(node) {
            if (
              node.init?.type !== 'Identifier' ||
              !importedNamespace(node.init) ||
              node.id.type !== 'ObjectPattern'
            )
              return
            for (const property of node.id.properties) {
              const key = property.key
              if (key && ['capClient', 'trpc'].includes(key.name ?? key.value)) hit(property)
            }
          },
        }
      },
    },
    'suite-import': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          forbidden:
            'Test suites must not import another test suite; move shared setup or assertions into a helper module instead.',
        },
      },
      create(context) {
        const check = (node, source) => {
          if (suiteSource(source))
            report(
              context,
              node,
              'Test suites must not import another test suite; move shared setup or assertions into a helper module instead.',
            )
        }
        return {
          ImportDeclaration(node) {
            check(node, staticSource(node))
          },
          ExportNamedDeclaration(node) {
            check(node, staticSource(node))
          },
          ExportAllDeclaration(node) {
            check(node, staticSource(node))
          },
          CallExpression(node) {
            if (nameOf(node.callee) === 'require') check(node, literalLoad(node))
          },
          ImportExpression(node) {
            check(
              node,
              node.source.type === 'Literal'
                ? node.source.value
                : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
                  ? node.source.quasis[0].value.cooked
                  : undefined,
            )
          },
        }
      },
    },
  },
}
