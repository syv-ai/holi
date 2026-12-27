import { createServer, type RequestListener, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { resolve as resolvePath } from 'node:path'
import { realpath } from 'node:fs/promises'
import type { Dispatch } from '../capabilities/dispatch'
import type { CliCommand } from '../capabilities/registry'
import { CapabilityError } from '../capabilities/error'
import { createAnswers, type AnsweredCommand } from './answers'
import { refusalText, resolveArgv, runScript } from './cli'
import { SPILL_BYTES, spillNotice, spillOutput } from './spill'
import { projectJsonFields } from './json-fields'

interface Reply {
  status: number
  body?: string
  contentType?: string
}

export interface Route {
  body: 'discard' | 'text'
  handle(
    remote: string,
    query: URLSearchParams,
    body: string,
    signal: AbortSignal,
    reportToken?: string,
  ): Reply | Promise<Reply>
}

export interface BridgeServerDeps {
  cli?: {
    dispatch: Dispatch
    commands(remote?: string): readonly CliCommand[]
    rootFor(remote: string): Promise<string | null>
    machine?: {
      token(): string
      resolveTarget(
        selector: string | null,
        cwd: string | null,
      ): Promise<{ remote: string; root: string; live: boolean } | null>
      listVaults?(): Promise<readonly { remote: string; name: string; live: boolean }[]>
    }
  }
  log?: (msg: string) => void
}

export interface PrivateRouteLease {
  url: string
  token: string
  dispose(): void
}

export type PrivateRouteHandler = (body: string, signal: AbortSignal) => Reply | Promise<Reply>

export interface BridgeServer {
  start(port?: number): Promise<void>
  stop(): Promise<void>
  port(): number | null
  tokenForVault(remote: string, asks?: boolean): string
  acceptOnce(remote: string, command: AnsweredCommand): string
  route(path: string, route: Route, remote?: string): () => void
  privateRoute(path: string, handler: PrivateRouteHandler, signal?: AbortSignal): PrivateRouteLease
}

const MAX_BODY_BYTES = 4 * 1024 * 1024

const CLI_PATH = '/cli'

const TEXT = 'text/plain; charset=utf-8'
const CLOSED_READS = new Set(['docs.list', 'docs.read', 'docs.inspect', 'docs.render'])

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function requestedVaultCandidates(argv: readonly string[]): string[] {
  const candidates: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!
    if (word.startsWith('--vault=')) candidates.push(word.slice('--vault='.length))
    else if (word === '--vault' && argv[i + 1] !== undefined) candidates.push(argv[i + 1]!)
  }
  return candidates
}

function commandSucceeded(commands: readonly CliCommand[], name: string, value: unknown): boolean {
  const predicate = commands.find((command) => command.name === name)?.succeeded
  return predicate?.(value) ?? true
}

export function createBridgeServer(deps: BridgeServerDeps = {}): BridgeServer {
  const log = deps.log ?? ((msg: string) => console.log(`[bridge] ${msg}`))
  const tokens = new Map<string, { remote: string; asks: boolean }>()
  const vaultTokens = new Map<string, string>()
  const answers = createAnswers()
  type RouteLease = { route: Route }
  const routes = new Map<string, RouteLease>()
  const scopedRoutes = new Map<string, Map<string, RouteLease>>()
  type PrivateLease = {
    token: string
    handler: PrivateRouteHandler
    controller: AbortController
    active: boolean
  }
  const privateRoutes = new Map<string, PrivateLease>()
  let server: Server | null = null
  let boundPort: number | null = null

  const MACHINE_LIST: CliCommand = {
    name: 'vault.list',
    cli: { args: [], summary: 'managed vaults' },
  }

  async function runCli(
    remote: string,
    body: string,
    machine: boolean,
    asks: boolean,
    reportToken?: string,
  ): Promise<Reply> {
    const cli = deps.cli!
    const form = new URLSearchParams(body)
    const argv = form.getAll('argv')
    const globalCommands = machine ? cli.commands() : cli.commands(remote)
    const terminator = argv.indexOf('--')
    const helpArgv =
      terminator < 0
        ? argv.filter((word) => word !== '--help' && word !== '-h')
        : [
            ...argv.slice(0, terminator).filter((word) => word !== '--help' && word !== '-h'),
            ...argv.slice(terminator),
          ]
    const help =
      argv.length === 0 ||
      argv
        .slice(0, terminator < 0 ? undefined : terminator)
        .some((word) => word === '--help' || word === '-h')
    const namedGlobally =
      globalCommands.some((command) => command.name.startsWith(`${argv[0]}.`)) ||
      globalCommands.some(
        (command) =>
          command.cli.standalone === true &&
          command.name.slice(0, command.name.indexOf('.')) === argv[0],
      )
    const targetedHelp = machine && help && argv.length > 0 && !namedGlobally
    if (machine && help && !targetedHelp) {
      const request = resolveArgv(argv, globalCommands, form.get('stdin'), form.get('job'))
      if (request.kind === 'help') return { status: 200, body: request.text }
    }
    const listing = argv[0] === 'vault' && argv[1] === 'list'
    if (machine && !listing && argv[0]?.startsWith('-')) {
      const request = resolveArgv(
        help ? helpArgv : argv,
        globalCommands,
        form.get('stdin'),
        form.get('job'),
      )
      if (request.kind === 'usage') return { status: 400, body: request.text }
    }
    let targetRemote = remote
    let machineTarget: { remote: string; root: string; live: boolean } | null = null
    let targetRequest: ReturnType<typeof resolveArgv> | undefined
    let requestCwd: string | null = null
    if (machine && !listing && (!help || targetedHelp)) {
      if (!cli.machine) return { status: 403 }
      requestCwd = form.get('cwd')
      if (
        requestCwd !== null &&
        (!requestCwd || (!requestCwd.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(requestCwd)))
      ) {
        return { status: 400, body: 'holi: cwd must be an absolute physical path' }
      }
      const candidates = requestedVaultCandidates(argv)
      let targetError: unknown
      let targetUsage: Reply | undefined
      for (const candidate of candidates) {
        try {
          const target = await cli.machine.resolveTarget(candidate, requestCwd)
          if (!target) continue
          const targetCommands = [...cli.commands(target.remote), MACHINE_LIST]
          const request = resolveArgv(argv, targetCommands, form.get('stdin'), form.get('job'))
          if (request.kind === 'usage') targetUsage ??= { status: 400, body: request.text }
          const selectorRequest = request
          if (
            (selectorRequest.kind === 'run' ||
              selectorRequest.kind === 'stdin' ||
              selectorRequest.kind === 'help') &&
            selectorRequest.vault?.toLowerCase() === candidate.toLowerCase()
          ) {
            machineTarget = target
            targetRequest = request
            break
          }
        } catch (error) {
          targetError = error
        }
      }
      if (!machineTarget) {
        try {
          machineTarget = await cli.machine.resolveTarget(null, requestCwd)
        } catch (error) {
          targetError = error
        }
      }
      if (!machineTarget) {
        if (targetUsage !== undefined) return targetUsage
        if (targetError !== undefined)
          return {
            status: candidates.length === 0 ? 400 : 422,
            body: `holi: ${message(targetError)}`,
          }
        return {
          status: candidates.length === 0 ? 400 : 422,
          body:
            candidates.length === 0
              ? 'holi: target required; run inside a managed vault or pass --vault owner/repo'
              : 'holi: unknown vault target; check --vault owner/repo',
        }
      }
      targetRemote = machineTarget.remote
      if (targetedHelp) {
        const selectorRequest = resolveArgv(
          helpArgv,
          [...cli.commands(targetRemote), MACHINE_LIST],
          form.get('stdin'),
          form.get('job'),
        )
        if (
          (selectorRequest.kind === 'run' ||
            selectorRequest.kind === 'stdin' ||
            selectorRequest.kind === 'help') &&
          selectorRequest.vault !== null &&
          selectorRequest.vault.toLowerCase() !== machineTarget.remote.toLowerCase()
        ) {
          return { status: 422, body: 'holi: unknown vault target; check --vault owner/repo' }
        }
      }
    }
    const request =
      targetRequest ??
      resolveArgv(
        argv,
        machine
          ? [
              ...(listing || (help && !targetedHelp) ? globalCommands : cli.commands(targetRemote)),
              MACHINE_LIST,
            ]
          : cli.commands(remote),
        form.get('stdin'),
        form.get('job'),
      )
    if (request.kind === 'usage') return { status: 400, body: request.text }
    if (request.kind === 'help') return { status: 200, body: request.text }
    const commandName =
      request.kind === 'run' ? request.name : form.getAll('argv').slice(0, 2).join('.')
    if (machine && request.kind === 'run' && request.name === MACHINE_LIST.name) {
      if (request.vault !== null)
        return { status: 422, body: 'holi vault list: --vault is not allowed' }
      try {
        const vaults = await cli.machine!.listVaults?.()
        if (!vaults) return { status: 403, body: 'holi: machine vault listing is unavailable' }
        const value =
          request.json && request.fields !== undefined
            ? projectJsonFields(vaults, request.fields)
            : vaults
        const json = request.json
          ? JSON.stringify(value, null, 2)
          : vaults
              .map((vault) => `${vault.remote}\t${vault.name}\t${vault.live ? 'open' : 'closed'}`)
              .join('\n')
        return { status: 200, body: json }
      } catch (error) {
        return { status: 422, body: `holi vault list: ${message(error)}` }
      }
    }
    const selector = request.vault
    if (machineTarget && !machineTarget.live && !CLOSED_READS.has(commandName)) {
      return {
        status: 422,
        body: `holi ${commandName}: vault is closed; open it in Holi before running this command`,
      }
    }
    if (
      machine &&
      !listing &&
      selector !== null &&
      selector.toLowerCase() !== machineTarget?.remote.toLowerCase()
    ) {
      return { status: 422, body: 'holi: unknown vault target; check --vault owner/repo' }
    }
    if (!machine && selector !== null && selector.toLowerCase() !== remote.toLowerCase()) {
      return { status: 422, body: 'holi: a vault-local credential cannot select another vault' }
    }
    if (request.kind === 'stdin') return { status: 428 }
    const answered = !asks && answers.take(form.get('answer'), remote, argv, form.get('stdin'))
    let output: string
    try {
      const result = await cli.dispatch({
        door: 'cli',
        caller: {
          asks,
          ...(answered && { answered }),
          inHoliSession: !machine,
          cwd: form.get('cwd'),
          ...(request.name === 'holis.report' &&
          reportToken !== undefined &&
          /^[0-9a-f]{64}$/.test(reportToken)
            ? { reportToken }
            : {}),
        },
        remote: targetRemote,
        name: request.name,
        params: request.params,
        ...(machine && machineTarget
          ? {
              beforeInvoke: async (invocation) => {
                const invokedRoot =
                  invocation.root === machineTarget!.root
                    ? invocation.root
                    : await realpath(invocation.root).catch(() => null)
                if (
                  invocation.remote !== machineTarget!.remote ||
                  invokedRoot !== machineTarget!.root
                ) {
                  throw new CapabilityError(
                    'UNAVAILABLE',
                    'vault invocation does not match the resolved target',
                  )
                }
                const current = await cli.machine!.resolveTarget(machineTarget!.remote, null)
                if (
                  !current ||
                  current.remote.toLowerCase() !== machineTarget!.remote.toLowerCase() ||
                  current.root !== machineTarget!.root
                ) {
                  throw new CapabilityError(
                    'UNAVAILABLE',
                    'vault target changed or is no longer available',
                  )
                }
                if (!current.live && !CLOSED_READS.has(commandName))
                  throw new CapabilityError(
                    'UNAVAILABLE',
                    'vault is closed; open it in Holi before running this command',
                  )
              },
            }
          : {}),
      })
      if (result.run !== undefined && machineTarget && cli.machine) {
        const current = await cli.machine.resolveTarget(machineTarget.remote, null)
        if (
          !current ||
          current.remote.toLowerCase() !== machineTarget.remote.toLowerCase() ||
          current.root !== machineTarget.root ||
          !current.live
        ) {
          throw new CapabilityError('UNAVAILABLE', 'vault target changed or is no longer available')
        }
      }
      if (result.run !== undefined) {
        result.validateRun?.()
        return form.get('runFormat') === 'json'
          ? { status: 202, body: JSON.stringify(result.run) }
          : { status: 202, body: runScript(result.run) }
      }
      const succeeded = commandSucceeded(cli.commands(targetRemote), request.name, result.value)
      if (!succeeded) return { status: 422, body: JSON.stringify(result.value, null, 2) }
      const value =
        request.json && request.fields !== undefined
          ? projectJsonFields(result.value, request.fields)
          : result.value
      output = request.json ? JSON.stringify(value, null, 2) : result.text
    } catch (error) {
      return { status: 422, body: refusalText(request, error) }
    }
    if (Buffer.byteLength(output) <= SPILL_BYTES) return { status: 200, body: output }
    let root: string | null = machine ? null : await cli.rootFor(remote)
    let absoluteNotice = false
    if (machine && machineTarget) {
      try {
        const current = await cli.machine!.resolveTarget(machineTarget.remote, null)
        const valid =
          current !== null &&
          current.remote.toLowerCase() === machineTarget.remote.toLowerCase() &&
          current.root === machineTarget.root
        if (valid) {
          root = machineTarget.root
          absoluteNotice =
            selector !== null ||
            (requestCwd !== null && resolvePath(requestCwd) !== resolvePath(machineTarget.root))
        }
      } catch {
        root = null
      }
    }
    const spilled =
      root === null
        ? null
        : await spillOutput(root, request.label, output).catch((error: unknown) => {
            log(`spill failed: ${message(error)}`)
            return null
          })
    return {
      status: 200,
      body:
        spilled === null
          ? output
          : spillNotice(
              request.label,
              absoluteNotice ? { ...spilled, path: resolvePath(root!, spilled.path) } : spilled,
              request.json,
            ),
    }
  }

  const routeIsCurrent = (path: string, remote: string, lease: RouteLease): boolean =>
    path === CLI_PATH
      ? deps.cli !== undefined
      : scopedRoutes.get(remote)?.get(path) === lease || routes.get(path) === lease

  const routeFor = (
    pathname: string,
    remote: string,
    machine: boolean,
    asks: boolean,
  ): RouteLease | undefined => {
    const exact = scopedRoutes.get(remote)?.get(pathname) ?? routes.get(pathname)
    if (exact !== undefined) return exact
    if (deps.cli === undefined || pathname !== CLI_PATH) return undefined
    return {
      route: {
        body: 'text',
        handle: (remote, _query, body, _signal, reportToken) =>
          runCli(remote, body, machine, asks, reportToken),
      },
    }
  }

  const handle: RequestListener = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const privateLease = privateRoutes.get(url.pathname)
    if (privateLease !== undefined) {
      if (req.method !== 'POST' || req.headers.origin !== undefined) {
        req.resume()
        res.writeHead(403).end()
        return
      }
      if (req.headers['x-holi-plugin-token'] !== privateLease.token || !privateLease.active) {
        req.resume()
        res.writeHead(403).end()
        return
      }
      const controller = new AbortController()
      const abort = (): void => controller.abort()
      privateLease.controller.signal.addEventListener('abort', abort, { once: true })
      controller.signal.addEventListener(
        'abort',
        () => {
          if (!res.headersSent && !res.destroyed) res.writeHead(404).end()
        },
        { once: true },
      )
      res.on('close', () => {
        privateLease.controller.signal.removeEventListener('abort', abort)
        if (!res.writableFinished) controller.abort()
      })
      const chunks: Buffer[] = []
      let received = 0
      req.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received > MAX_BODY_BYTES) {
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        void Promise.resolve()
          .then(() => {
            if (!privateLease.active || controller.signal.aborted) return { status: 404 }
            return privateLease.handler(Buffer.concat(chunks).toString('utf8'), controller.signal)
          })
          .then((reply) => {
            if (
              controller.signal.aborted ||
              !privateLease.active ||
              privateRoutes.get(url.pathname) !== privateLease
            )
              return
            if (reply.body === undefined || reply.body === '') res.writeHead(reply.status).end()
            else
              res
                .writeHead(reply.status, { 'content-type': reply.contentType ?? TEXT })
                .end(reply.body)
          })
          .catch(() => {
            if (!controller.signal.aborted && privateLease.active) res.writeHead(500).end()
          })
      })
      return
    }
    if (req.method !== 'POST') {
      req.resume()
      res.writeHead(405).end()
      return
    }

    const queryToken = url.searchParams.get('t')
    const queryVault = tokens.get(queryToken ?? '')
    const headerToken = req.headers['x-holi-cli-token']
    const machineToken = deps.cli?.machine?.token()
    const hasHeader = Object.hasOwn(req.headers, 'x-holi-cli-token')
    const headerAllowed =
      req.method === 'POST' &&
      url.pathname === CLI_PATH &&
      queryToken === null &&
      typeof headerToken === 'string'
    const machineAuth =
      headerAllowed && /^[0-9a-f]{64}$/.test(headerToken) && headerToken === machineToken
    const headerVault =
      headerAllowed && /^[0-9a-f]{32}$/.test(headerToken) ? tokens.get(headerToken) : undefined
    if (hasHeader && !machineAuth && headerVault === undefined) {
      req.resume()
      res.writeHead(403).end()
      return
    }
    const vault = hasHeader ? headerVault : queryVault
    if (!machineAuth && vault === undefined) {
      req.resume()
      res.writeHead(403).end()
      return
    }
    const remote = vault?.remote ?? ''
    const route = routeFor(url.pathname, remote, machineAuth, vault?.asks ?? machineAuth)
    if (route === undefined) {
      req.resume()
      res.writeHead(404).end()
      return
    }

    const hungUp = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) hungUp.abort()
    })

    let body = ''
    let received = 0
    req.on('data', (chunk: Buffer) => {
      received += chunk.length
      if (received > MAX_BODY_BYTES) {
        req.destroy()
        return
      }
      if (route.route.body === 'text') body += chunk.toString('utf8')
    })

    req.on('end', () => {
      void Promise.resolve()
        .then(() => {
          if (!routeIsCurrent(url.pathname, remote, route)) return { status: 404 }
          return route.route.handle(
            remote,
            new URLSearchParams(url.search),
            body,
            hungUp.signal,
            typeof req.headers['x-holi-report-token'] === 'string'
              ? req.headers['x-holi-report-token']
              : undefined,
          )
        })
        .then((reply) => {
          if (hungUp.signal.aborted) return
          if (reply.body === undefined || reply.body === '') {
            res.writeHead(reply.status).end()
            return
          }
          res.writeHead(reply.status, { 'content-type': reply.contentType ?? TEXT }).end(reply.body)
        })
        .catch((error: unknown) => {
          log(`${url.pathname} failed: ${String(error)}`)
          res.writeHead(500).end()
        })
    })
  }

  return {
    tokenForVault(remote, asks = true) {
      const key = `${asks}\0${remote}`
      let token = vaultTokens.get(key)
      if (token === undefined) {
        token = randomBytes(16).toString('hex')
        vaultTokens.set(key, token)
        tokens.set(token, { remote, asks })
      }
      return token
    },
    acceptOnce: answers.accept,
    privateRoute(path, handler, signal) {
      if (path === CLI_PATH || !path.startsWith('/') || path.includes('?') || path.includes('#'))
        throw new Error(`invalid private bridge route ${path}`)
      if (
        routes.has(path) ||
        [...scopedRoutes.values()].some((scoped) => scoped.has(path)) ||
        privateRoutes.has(path)
      )
        throw new Error(`bridge route ${path} is already taken`)
      const controller = new AbortController()
      const token = randomBytes(32).toString('hex')
      const lease: PrivateLease = { token, handler, controller, active: true }
      privateRoutes.set(path, lease)
      const revoke = (): void => {
        if (!lease.active) return
        lease.active = false
        controller.abort()
        if (privateRoutes.get(path) === lease) privateRoutes.delete(path)
      }
      if (signal?.aborted) revoke()
      else signal?.addEventListener('abort', revoke, { once: true })
      return {
        url: `http://127.0.0.1:${boundPort ?? 0}${path}`,
        token,
        dispose: () => {
          signal?.removeEventListener('abort', revoke)
          revoke()
        },
      }
    },
    route(path, route, remote) {
      if (path === CLI_PATH) throw new Error(`bridge route ${path} is reserved`)
      if (remote === undefined) {
        if (
          privateRoutes.has(path) ||
          routes.has(path) ||
          [...scopedRoutes.values()].some((scoped) => scoped.has(path))
        )
          throw new Error(`bridge route ${path} is already taken`)
        const lease = { route }
        routes.set(path, lease)
        return () => {
          if (routes.get(path) === lease) routes.delete(path)
        }
      }
      if (privateRoutes.has(path) || routes.has(path))
        throw new Error(`bridge route ${path} is already taken`)
      const scoped = scopedRoutes.get(remote) ?? new Map<string, RouteLease>()
      if (scoped.has(path)) throw new Error(`bridge route ${path} is already taken for ${remote}`)
      const lease = { route }
      scoped.set(path, lease)
      scopedRoutes.set(remote, scoped)
      return () => {
        if (scoped.get(path) === lease) scoped.delete(path)
        if (scoped.size === 0 && scopedRoutes.get(remote) === scoped) scopedRoutes.delete(remote)
      }
    },
    port: () => boundPort,
    start: (port = 0) =>
      new Promise<void>((resolve, reject) => {
        const s = createServer(handle)
        s.once('error', reject)
        s.listen(port, '127.0.0.1', () => {
          const addr = s.address()
          boundPort = typeof addr === 'object' && addr ? addr.port : null
          server = s
          log(`listening on 127.0.0.1:${boundPort}`)
          resolve()
        })
      }),
    stop: () =>
      new Promise<void>((resolve) => {
        const s = server
        server = null
        boundPort = null
        if (!s) return resolve()
        s.close(() => resolve())
      }),
  }
}
