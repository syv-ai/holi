import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { runProbe, type RunProbe } from '../run-probe'
import { LOCAL_SETTINGS, SETTINGS } from './settings'

export type AcceptsSettings = (file: string, text: string) => Promise<boolean>

const DOCTOR_TIMEOUT_MS = 8_000
const VERSION_TIMEOUT_MS = 5_000

const KNOWN_TO_BE_REJECTED = '{"permissions":{"ask":null}}'

const ONLY_THAT_ENTRY_LEFT_OUT = /\b(was|is) (skipped|ignored|removed)\b|; entry ignored\./

const WINDOWS_NEEDS = ['SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']

function bareEnv(folder: string, nodeDir: string): NodeJS.ProcessEnv {
  const home = join(folder, 'home')
  const env: NodeJS.ProcessEnv = {
    PATH: nodeDir,
    HOME: home,
    TMPDIR: folder,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  }
  if (process.platform !== 'win32') return env
  const kept = Object.entries(process.env).filter(([key]) =>
    WINDOWS_NEEDS.includes(key.toUpperCase()),
  )
  return {
    ...Object.fromEntries(kept),
    ...env,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: folder,
    TMP: folder,
  }
}

function verdictIn(report: string, folder: string, file: string, control: string): boolean | null {
  const lines = report.replaceAll('\\', '/').split('\n')
  const about = (rel: string) =>
    lines.filter((line) => line.includes(`${basename(folder)}/vault/${rel}`))
  if (about(control).length === 0) return null
  return about(file).every((line) => ONLY_THAT_ENTRY_LEFT_OUT.test(line))
}

export function claudeDoctor(deps: {
  resolveBin: () => string | null
  nodeDir: () => string
  run?: RunProbe
}): AcceptsSettings {
  const run = deps.run ?? runProbe
  const answers = new Map<string, Promise<boolean | null>>()

  async function inBareFolder<T>(
    work: (folder: string, env: NodeJS.ProcessEnv) => Promise<T>,
  ): Promise<T> {
    const folder = await mkdtemp(join(tmpdir(), 'holi-doctor-'))
    try {
      await mkdir(join(folder, 'home', '.claude'), { recursive: true })
      await mkdir(join(folder, 'vault', '.claude'), { recursive: true })
      return await work(folder, bareEnv(folder, deps.nodeDir()))
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {})
    }
  }

  const ask = (bin: string, file: string, text: string): Promise<boolean | null> =>
    inBareFolder(async (folder, env) => {
      const control = file === SETTINGS ? LOCAL_SETTINGS : SETTINGS
      const cwd = join(folder, 'vault')
      await writeFile(join(cwd, file), text, { mode: 0o600 })
      await writeFile(join(cwd, control), KNOWN_TO_BE_REJECTED)
      const report = await run(bin, ['doctor'], { cwd, env, timeoutMs: DOCTOR_TIMEOUT_MS })
      return verdictIn(report, folder, file, control)
    })

  return async (file, text) => {
    const bin = deps.resolveBin()
    if (bin === null) return false
    const version = await inBareFolder((folder, env) =>
      run(bin, ['--version'], { cwd: folder, env, timeoutMs: VERSION_TIMEOUT_MS }),
    )
    const key = createHash('sha256')
      .update(JSON.stringify([bin, version, file, text]))
      .digest('hex')
    let answer = answers.get(key)
    if (answer === undefined) {
      answer = ask(bin, file, text)
      answers.set(key, answer)
      const forget = () => answers.delete(key)
      void answer.then((verdict) => verdict === null && forget(), forget)
    }
    return (await answer) === true
  }
}
