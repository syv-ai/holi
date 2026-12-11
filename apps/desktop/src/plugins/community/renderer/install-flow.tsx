/**
 * Getting a community plugin to run, wherever it starts from (the settings
 * tab, or the notice a vault's pin raises): fetch the release, show what it
 * is and what it will run, and only on "Allow" consent to that commit and run
 * its setup. Nothing of a plugin runs before the dialog is answered.
 */
import { useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import { releaseTag } from '@holi/shared'
import { activeRemoteAtom, cn, type PluginStore } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { communityCap } from './community-cap'
import { refreshRows, refreshUpdates, rowsAtom, setupLogsAtom, type PluginRow } from './state'

/** The command as a person would type it. */
const shown = (argv: readonly string[]) =>
  argv.map((a) => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a)).join(' ')

type Step =
  { kind: 'ask' } | { kind: 'setup' } | { kind: 'done' } | { kind: 'failed'; message: string }

/**
 * The dialog for one fetched release: what it is, from where, at which commit,
 * and the two commands it runs. "Allow and set up" consents and runs setup,
 * its output shown as it comes.
 */
function ConsentDialog({
  row,
  store,
  onClose,
  onReady,
}: {
  row: PluginRow
  store: PluginStore
  onClose: () => void
  /** Run once setup succeeded, such as pinning the version just allowed. */
  onReady?: () => Promise<unknown>
}): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const log = useAtomValue(setupLogsAtom)[row.id] ?? []
  // Which of its commands the agent did not get, and what its readiness check
  // said, once the rows are read again.
  const current = useAtomValue(rowsAtom)?.rows.find((r) => r.id === row.id)
  const commandsNote = current?.commandsNote ?? null
  const failedCheck = current?.check?.ok === false ? current.check.hint : null
  const [step, setStep] = useState<Step>({ kind: 'ask' })
  const logBox = useRef<HTMLPreElement>(null)
  const install = row.install

  // The log follows its newest line by scrolling itself, never with
  // scrollIntoView: that scrolls every ancestor too, the window included,
  // and slides the whole app up behind the dialog.
  useEffect(() => {
    const box = logBox.current
    if (box !== null) box.scrollTop = box.scrollHeight
  }, [log.length])

  const allow = async () => {
    if (remote === null || install === null) return
    try {
      if (install.kind === 'release')
        await communityCap.consent(remote, { id: row.id, commit: install.commit })
      setStep({ kind: 'setup' })
      const ok = await communityCap.setup(remote, { id: row.id })
      if (!ok) {
        setStep({ kind: 'failed', message: 'Setup did not finish.' })
        return
      }
      try {
        await onReady?.()
      } catch (err) {
        // Setup did finish: only the step after it, in this vault, did not.
        const why = err instanceof Error ? err.message : String(err)
        setStep({
          kind: 'failed',
          message: `${row.name} is set up, but could not be turned on in this vault: ${why}`,
        })
        return
      }
      setStep({ kind: 'done' })
    } catch (err) {
      setStep({ kind: 'failed', message: err instanceof Error ? err.message : String(err) })
    } finally {
      await refreshRows(remote, store)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {step.kind === 'ask' ? `Run ${row.name} on this machine?` : `Setting up ${row.name}`}
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        {step.kind === 'ask' ? (
          <div className="grid gap-3 type-label text-pretty">
            <p>
              {install?.kind === 'release' ? (
                <>
                  Version {install.version} of{' '}
                  <span className="font-mono text-foreground">
                    {install.path === '' ? install.repo : `${install.repo}/${install.path}`}
                  </span>
                  , at commit{' '}
                  <span className="font-mono text-foreground">{install.commit.slice(0, 12)}</span>.
                </>
              ) : (
                <>
                  The folder <span className="font-mono text-foreground">{install?.folder}</span>.
                </>
              )}{' '}
              It runs as a program on this machine, with your permissions: it can read and change
              your files, not only this vault&rsquo;s. Allow it if you trust where it comes from.
            </p>
            {row.setup !== null && (
              <div>
                <p>Once now, to set it up:</p>
                <pre className="mt-1 whitespace-pre-wrap rounded-md bg-muted p-2 font-mono type-caption text-foreground">
                  {shown(row.setup)}
                </pre>
              </div>
            )}
            {row.serve !== null && (
              <div>
                <p>
                  Each time you open{' '}
                  {[
                    ...row.opens,
                    ...(row.folder === undefined ? [] : [`a ${row.folder.suffix} folder`]),
                  ].join(' or ')}
                  :
                </p>
                <pre className="mt-1 whitespace-pre-wrap rounded-md bg-muted p-2 font-mono type-caption text-foreground">
                  {shown(row.serve)}
                </pre>
              </div>
            )}
            {row.sidebar !== undefined && (
              <div>
                <p>
                  {row.sidebar.background
                    ? 'While Holi and this vault are active, even when its view is closed:'
                    : 'Each time you open its sidebar view:'}
                </p>
                <pre className="mt-1 whitespace-pre-wrap rounded-md bg-muted p-2 font-mono type-caption text-foreground">
                  {shown(row.sidebar.serve)}
                </pre>
                {row.sidebar.background && (
                  <p>
                    Disable the plugin to stop its background server. Agent access requires separate
                    approval.
                  </p>
                )}
              </div>
            )}
            {row.apps.length > 0 && (
              <p>
                It adds {row.apps.map((a) => a.slice(a.lastIndexOf('/') + 1)).join(', ')} to the
                vault, an app that runs like any other vault app, and asks before it uses anything
                sensitive.
              </p>
            )}
            {row.bin.length > 0 && (
              <p>
                It gives the vault&rsquo;s agent{' '}
                {row.bin.length === 1 ? 'the command' : 'the commands'}{' '}
                <span className="font-mono text-foreground">{row.bin.join(', ')}</span>, which run
                as programs on this machine like the commands above.
              </p>
            )}
            {row.cli !== null && (
              <div>
                <p>
                  Each time you or the agent run{' '}
                  <span className="font-mono text-foreground">
                    holi plugin {row.id} {row.cli.verbs.join('|')}
                  </span>
                  , with what follows the verb added:
                </p>
                <pre className="mt-1 whitespace-pre-wrap rounded-md bg-muted p-2 font-mono type-caption text-foreground">
                  {shown(row.cli.run)}
                </pre>
              </div>
            )}
            <p>Holi asks again when the vault moves to another version.</p>
          </div>
        ) : (
          <div className="grid gap-2">
            <p
              role={step.kind === 'failed' ? 'alert' : 'status'}
              className={cn(
                'text-xs text-pretty break-words',
                step.kind === 'failed' ? 'text-destructive' : 'text-muted-foreground',
              )}
            >
              {step.kind === 'setup' && 'Running setup…'}
              {step.kind === 'done' &&
                (failedCheck === null
                  ? `${row.name} is ready.`
                  : `${row.name} is set up, but cannot work yet. ${failedCheck}`)}
              {step.kind === 'done' && commandsNote !== null && ` ${commandsNote}`}
              {step.kind === 'failed' && step.message}
            </p>
            {log.length > 0 && (
              <pre
                ref={logBox}
                className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 font-mono type-caption leading-relaxed"
              >
                {log.join('\n')}
              </pre>
            )}
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        {step.kind === 'ask' ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Not now
            </Button>
            <Button onClick={() => void allow()}>Allow and set up</Button>
          </>
        ) : (
          <Button disabled={step.kind === 'setup'} onClick={onClose}>
            {step.kind === 'failed' ? 'Close' : 'Done'}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

/** What the install flow needs from its caller. */
export interface InstallFlow {
  remote: string
  store: PluginStore
  openDialog(render: (close: () => void) => React.JSX.Element): void
}

/** Fetch the plugin at `path` in `repo` at `version` (the newest when
 *  absent), then ask, running `onReady` with the fetched row once it is set
 *  up. Resolves to an error message, or null when the dialog is up. */
export async function installAndAsk(
  flow: InstallFlow,
  args: { repo: string; path: string; version?: string; id?: string },
  onReady?: (row: PluginRow) => Promise<unknown>,
): Promise<string | null> {
  try {
    const version =
      args.version ??
      (await communityCap.versions(flow.remote, { repo: args.repo, path: args.path }))[0]
    if (version === undefined)
      return `${args.repo} has no released version of it (a tag like ${releaseTag(args.path, '1.0.0')}).`
    const row = await communityCap.install(flow.remote, {
      repo: args.repo,
      path: args.path,
      version,
      ...(args.id === undefined ? {} : { expectId: args.id }),
    })
    await refreshRows(flow.remote, flow.store)
    askToRun(flow, row, onReady === undefined ? undefined : () => onReady(row))
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Update a plugin to `version`: fetch it, ask, set it up, and, where the vault
 * pins the plugin, pin the new release so its members are offered it too.
 */
export function updatePlugin(flow: InstallFlow, row: PluginRow, version: string) {
  const from = row.install?.kind === 'release' ? row.install : row.pin
  if (from === null || from === undefined)
    return Promise.resolve('This plugin is not from a release.')
  const pinned = row.pin !== null
  return installAndAsk(
    flow,
    { repo: from.repo, path: from.path, version, id: row.id },
    async () => {
      if (pinned) await communityCap.pin(flow.remote, { id: row.id })
      await refreshUpdates(flow.remote, flow.store)
    },
  )
}

/** Open the consent dialog for an installed row. */
export function askToRun(
  flow: InstallFlow,
  row: PluginRow,
  onReady?: () => Promise<unknown>,
): void {
  flow.openDialog((close) => (
    <ConsentDialog
      row={row}
      store={flow.store}
      onClose={close}
      {...(onReady === undefined ? {} : { onReady })}
    />
  ))
}
