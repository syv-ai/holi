import { useAtomValue, useSetAtom } from 'jotai'
import {
  VAULT_SETTING_DEFAULTS,
  VAULT_SETTING_DESCRIPTORS,
  formatRepoSize,
  localFaultMessage,
  REPO_SIZE_LIMIT_KB,
  repoUsagePercent,
  syncLabel,
  type SyncLabel,
} from '@holi/shared'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useAgentService } from '@/state/agent-service'
import { claudeFirstRunAtom } from '@/state/claude-first-run'
import { useRepoSize } from '@/state/repo-usage'
import { activeRemoteAtom, retrySyncAtom, syncStateAtom, vaultsAtom } from '@/state/vaults'
import { ExternalLinkIcon, FolderOpenIcon, ShieldCheckIcon } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { activeVaultSettingsAtom } from '@/state/settings'
import { useSettingsWrite, useVaultSettings } from '../use-vault-settings'
import { SettingsGroup, SettingsFieldRow, SettingsRowsLoading } from '../settings-kit'
import { AgentsCard } from './agents-card'
import { FrontPageRows } from './front-page-rows'
import { openExternal } from '@/lib/open-external'
import { useSettingsVisible } from '../settings-visibility'

const githubUrl = (path: string) => `https://github.com/${path}`

const SYNC_BADGE: Record<SyncLabel['tone'], 'success' | 'info' | 'warning'> = {
  quiet: 'success',
  busy: 'info',
  warn: 'warning',
}

function RepoSizeRow({ remote }: { remote: string }) {
  const visible = useSettingsVisible()
  const sizeKb = useRepoSize(visible ? remote : null)
  const percent = sizeKb === null ? null : repoUsagePercent(sizeKb)
  return (
    <SettingsFieldRow
      title="Size on GitHub"
      description={`GitHub recommends keeping a repository under ${formatRepoSize(REPO_SIZE_LIMIT_KB)}. It updates the size on its own schedule.`}
    >
      {sizeKb === null || percent === null ? (
        <span className="type-label">Asking GitHub…</span>
      ) : (
        <div className="flex w-full max-w-56 flex-col items-end gap-1.5">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium tabular-nums">{formatRepoSize(sizeKb)}</span>
            {percent >= 60 ? (
              <Badge variant={percent >= 90 ? 'destructive' : 'warning'}>{percent}%</Badge>
            ) : (
              <span className="type-caption tabular-nums">{percent}%</span>
            )}
          </div>
          <Progress
            value={Math.min(percent, 100)}
            aria-label="Share of GitHub's recommended size"
          />
        </div>
      )}
    </SettingsFieldRow>
  )
}

const START_LOCAL = VAULT_SETTING_DESCRIPTORS.find((row) => row.key === 'newFilesStartLocal')!

function NewFilesRow() {
  const settings = useAtomValue(activeVaultSettingsAtom)
  const write = useSettingsWrite()
  return (
    <>
      {settings?.localFault !== undefined && (
        <Alert variant="destructive" className="my-3">
          <AlertTitle>This machine’s settings file is broken</AlertTitle>
          <AlertDescription>
            {localFaultMessage(settings.localFault)} Until then Holi creates no new documents and
            copies no files into this vault.
          </AlertDescription>
        </Alert>
      )}
      <SettingsFieldRow
        title={START_LOCAL.label}
        description={START_LOCAL.explanation}
        htmlFor="settings-newFilesStartLocal"
      >
        <Switch
          id="settings-newFilesStartLocal"
          checked={settings?.newFilesStartLocal ?? VAULT_SETTING_DEFAULTS.newFilesStartLocal}
          disabled={settings === null}
          onCheckedChange={(on) => void write('newFilesStartLocal', on)}
        />
      </SettingsFieldRow>
    </>
  )
}

export function GeneralPage() {
  const remote = useAtomValue(activeRemoteAtom)
  const entry = useAtomValue(vaultsAtom).find((v) => v.remote === remote)
  const sync = syncLabel(useAtomValue(syncStateAtom))
  const retrySync = useSetAtom(retrySyncAtom)
  const agent = useAgentService()
  const firstRun = useSetAtom(claudeFirstRunAtom)
  const { resolved, write } = useVaultSettings()

  if (entry === undefined) {
    return (
      <SettingsGroup title="Vault" description="The vault open in this window.">
        <SettingsRowsLoading rows={3} label="Reading the vault" />
      </SettingsGroup>
    )
  }

  return (
    <>
      <SettingsGroup
        title="Vault"
        description="A vault is a GitHub repository, kept in step with a copy on this machine."
      >
        <SettingsFieldRow title="Name" description="The repository's name.">
          <span className="text-sm font-medium">{entry.name}</span>
        </SettingsFieldRow>
        <SettingsFieldRow
          title="Repository"
          description="Where the vault lives, and who it is shared with."
        >
          <Button variant="outline" size="sm" onClick={() => openExternal(githubUrl(entry.remote))}>
            {entry.remote}
            <ExternalLinkIcon data-icon="inline-end" aria-hidden="true" />
          </Button>
        </SettingsFieldRow>
        <SettingsFieldRow
          title="On this machine"
          description={<span className="break-all">{entry.path}</span>}
        >
          <Button variant="outline" size="sm" onClick={() => void window.holi.openPath(entry.path)}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden="true" />
            Show folder
          </Button>
        </SettingsFieldRow>
        <RepoSizeRow remote={entry.remote} />
        <SettingsFieldRow
          title="Sync"
          description="Your edits are committed and pushed as you work, and others' are pulled in."
        >
          <div className="flex items-center gap-2">
            <Badge variant={SYNC_BADGE[sync.tone]}>{sync.text}</Badge>
            {sync.tone === 'warn' ? (
              <Button variant="outline" size="sm" onClick={() => void retrySync()}>
                Retry
              </Button>
            ) : null}
          </div>
        </SettingsFieldRow>
        <NewFilesRow />
        {}
        <SettingsFieldRow
          title="Claude Code"
          description={
            agent === null
              ? 'Turn on the agent plugin to use Claude Code in this vault.'
              : 'Trust this vault and sign in, once on each machine. Until then the agent cannot work in the background here.'
          }
        >
          <Button
            variant="outline"
            size="sm"
            disabled={agent === null || remote === null}
            onClick={() => remote !== null && firstRun(remote)}
          >
            <ShieldCheckIcon data-icon="inline-start" aria-hidden="true" />
            Trust and sign in
          </Button>
        </SettingsFieldRow>
      </SettingsGroup>
      <SettingsGroup
        title="Front page"
        description="What this vault opens on: a note, a file, the daily note, the board or an app."
      >
        {resolved === null ? (
          <SettingsRowsLoading rows={2} label="Reading the settings" />
        ) : (
          <FrontPageRows layers={resolved.frontPage} write={write} />
        )}
      </SettingsGroup>
      <AgentsCard />
      <SettingsGroup
        title="Agent sessions"
        description="Closing an agent tab or the window stops its session. Background sessions without tabs are unaffected."
      >
        {resolved === null ? (
          <SettingsRowsLoading rows={1} label="Reading the settings" />
        ) : (
          <SettingsFieldRow
            title="Kill agent session when closing"
            settingKey="killAgentSessionWhenClosing"
            htmlFor="settings-killAgentSessionWhenClosing"
          >
            <Switch
              id="settings-killAgentSessionWhenClosing"
              checked={resolved.killAgentSessionWhenClosing}
              onCheckedChange={(on) => void write('killAgentSessionWhenClosing', on)}
            />
          </SettingsFieldRow>
        )}
      </SettingsGroup>
      <SettingsGroup
        title="Vault tools"
        description="Optional agent features available in this vault. Each can be turned off independently."
      >
        {resolved === null ? (
          <SettingsRowsLoading rows={3} label="Reading the settings" />
        ) : (
          (['agentInbox', 'agentHistory', 'agentMemory'] as const).map((key) => {
            const descriptor = VAULT_SETTING_DESCRIPTORS.find((row) => row.key === key)!
            return (
              <SettingsFieldRow
                key={key}
                settingKey={key}
                title={descriptor.label}
                description={descriptor.explanation}
                htmlFor={`settings-${key}`}
              >
                <Switch
                  id={`settings-${key}`}
                  checked={resolved[key]}
                  onCheckedChange={(on) => void write(key, on)}
                />
              </SettingsFieldRow>
            )
          })
        )}
      </SettingsGroup>
    </>
  )
}
