import { afterEach, expect, test, vi } from 'vitest'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal, type ILinkProvider } from '@xterm/xterm'
import { activateHostHint, createTerminalHintAdapter, discoverHostHintTargets } from '@/plugin-api'
import { installHintLayout } from '@/test/host-hint-layout'
import archive from './fixtures/claude-native-tui-2.1.319.json'

const terminals: Terminal[] = []
const sessions: ReturnType<typeof createTerminalHintAdapter>[] = []
afterEach(() => {
  sessions.splice(0).forEach((session) => session.dispose())
  terminals.splice(0).forEach((terminal) => terminal.dispose())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (document as Partial<Document>).elementFromPoint
})

test('actual archived Claude prefixes expose ordinary URLs, not permission or command controls, across A/B/resumed-A', async () => {
  const layout = installHintLayout()
  const output = Uint8Array.from(atob(archive.terminalOutputBase64), (char) => char.charCodeAt(0))
  const recovery = 'https://example.invalid/holi-1169-recovery'
  const documentation = 'https://code.claude.com/docs/en/permission-modes'
  const activated = vi.fn()
  let presentation = 0
  let previous: ReturnType<typeof createTerminalHintAdapter> | undefined
  const replay = async (capture: (typeof archive.captures)[number]) => {
    previous?.dispose()
    document.body.replaceChildren()
    const identity = ++presentation
    const mount = document.createElement('div')
    document.body.append(mount)
    const terminal = new Terminal({
      cols: archive.dimensions.columns,
      rows: archive.dimensions.rows,
      scrollback: 1000,
    })
    terminals.push(terminal)
    terminal.open(mount)
    const screen = mount.querySelector<HTMLElement>('.xterm-screen')!
    const width = terminal.cols * 10
    const height = terminal.rows * 20
    layout.place(screen, 0, 0, width, height)
    layout.place(mount, 0, 0, width, height)
    vi.stubGlobal('innerWidth', width)
    vi.stubGlobal('innerHeight', height)
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: () => screen,
    })
    const providers: ILinkProvider[] = []
    const register = terminal.registerLinkProvider.bind(terminal)
    terminal.registerLinkProvider = (provider) => {
      providers.push(provider)
      return register(provider)
    }
    terminal.loadAddon(new WebLinksAddon((_event, url) => activated(url)))
    terminal.registerLinkProvider = register
    const session = createTerminalHintAdapter({
      term: terminal,
      mount,
      providers,
      isVisible: () => true,
      isCurrent: () => identity === presentation,
    })
    sessions.push(session)
    previous = session
    await session.write(
      new TextDecoder('utf-8', { fatal: true }).decode(output.subarray(0, capture.bytes)),
    )
    session.adapter.capture?.()
    const screenText = Array.from(
      { length: terminal.rows },
      (_, row) =>
        terminal.buffer.active
          .getLine(terminal.buffer.active.viewportY + row)
          ?.translateToString(true) ?? '',
    ).join('\n')
    const targets = discoverHostHintTargets(mount, session.adapter)
    expect(targets.every((target) => /^https?:\/\//.test(target.label))).toBe(true)
    expect(
      targets.some((target) =>
        /Permission denied|approval required|fixture-command-name/.test(target.label),
      ),
    ).toBe(false)
    return { targets, screenText }
  }
  const a = await replay(archive.captures[0]!)
  expect(a.screenText).toContain('Permission denied; approval required.')
  expect(a.screenText).toContain('fixture-command-name')
  const oldRecovery = a.targets.find((target) => target.label === recovery)
  expect(oldRecovery).toBeDefined()
  const nativeDocumentation = a.targets.find((target) => target.label === documentation)
  expect(nativeDocumentation).toBeDefined()
  expect(activateHostHint(nativeDocumentation!)).toBe(true)
  expect(activated).toHaveBeenLastCalledWith(documentation)
  expect(activateHostHint(oldRecovery!)).toBe(true)
  expect(activated).toHaveBeenLastCalledWith(recovery)
  const b = await replay(archive.captures[1]!)
  expect(b.screenText).not.toContain(recovery)
  expect(b.targets.some((target) => target.label === recovery)).toBe(false)
  expect(activateHostHint(oldRecovery!)).toBe(false)
  const resumed = await replay(archive.captures[2]!)
  expect(resumed.screenText).toContain('Permission denied; approval required.')
  expect(resumed.screenText).toContain('fixture-command-name')
  const freshRecovery = resumed.targets.find((target) => target.label === recovery)
  expect(freshRecovery).toBeDefined()
  expect(activateHostHint(oldRecovery!)).toBe(false)
  expect(activateHostHint(freshRecovery!)).toBe(true)
  expect(activated.mock.calls.map(([url]) => url)).toEqual([documentation, recovery, recovery])
})
