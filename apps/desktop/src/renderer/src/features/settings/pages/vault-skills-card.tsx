import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  dismissSkillsNoticeAtom,
  mergeSkillsConflictsAtom,
  openSkillsStatusAtom,
  openSkillsStatusErrorAtom,
  skillsNoticeAtom,
  updateSkillsAtom,
} from '@/state/skills'
import { SettingsGroup, SettingsFieldRow } from '../settings-kit'
import { useVaultSettings } from '../use-vault-settings'

export function VaultSkillsCard() {
  const status = useAtomValue(openSkillsStatusAtom)
  const statusError = useAtomValue(openSkillsStatusErrorAtom)
  const notice = useAtomValue(skillsNoticeAtom)
  const update = useSetAtom(updateSkillsAtom)
  const merge = useSetAtom(mergeSkillsConflictsAtom)
  const dismiss = useSetAtom(dismissSkillsNoticeAtom)
  const { resolved, write } = useVaultSettings()
  const [busy, setBusy] = useState(false)
  const pending = status?.pending.length ?? 0
  const linked = status?.linked.length ?? 0

  const run = async (what: () => Promise<void>) => {
    setBusy(true)
    try {
      await what()
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsGroup
      title="This vault’s skills"
      description="The skills and hooks Holi gave the vault's agent, against this release."
    >
      {statusError !== null ? (
        <SettingsFieldRow
          title="Skills status unavailable"
          description={`Could not check this vault’s skills. ${statusError}`}
        />
      ) : status === null ? (
        <SettingsFieldRow title={<Skeleton className="h-4 w-48" />} />
      ) : (
        <SettingsFieldRow
          title={
            pending === 0
              ? linked === 0
                ? 'Skills and hooks are up to date'
                : linked === 1
                  ? '1 file stays as it is'
                  : `${linked} files stay as they are`
              : `This version of Holi has ${pending} newer ${pending === 1 ? 'file' : 'files'} for this vault`
          }
          description={[
            linked === 0
              ? null
              : `${linked === 1 ? '1 file is' : `${linked} files are`} behind a link that Holi does not follow, so an update does not change ${linked === 1 ? 'it' : 'them'}.`,
            status.release === null
              ? 'Holi has not written this vault’s skills on this machine.'
              : `Last brought in by Holi ${status.release}.`,
          ]
            .filter((line) => line !== null)
            .join(' ')}
        >
          {pending > 0 ? (
            <Button size="sm" disabled={busy} onClick={() => void run(update)}>
              Update skills
            </Button>
          ) : null}
        </SettingsFieldRow>
      )}
      {notice !== null ? (
        <SettingsFieldRow
          title="Skills update"
          description={
            notice.changed.length > 0
              ? `${notice.summary} ${notice.changed.join(', ')}`
              : notice.summary
          }
        >
          <div className="flex gap-2">
            {notice.conflicts !== null ? (
              <Button size="sm" disabled={busy} onClick={() => void run(merge)}>
                Merge with the agent
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => dismiss()}>
              Done
            </Button>
          </div>
        </SettingsFieldRow>
      ) : null}
      <SettingsFieldRow
        settingKey="autoUpdateSkills"
        title="Update skills automatically"
        description="Bring a new release's skills in when the vault opens, after it has synced. Choose the vault default or override it on this machine."
        htmlFor="settings-auto-skills"
      >
        <Switch
          id="settings-auto-skills"
          disabled={resolved === null}
          checked={resolved?.autoUpdateSkills === true}
          onCheckedChange={(on) => void write('autoUpdateSkills', on)}
        />
      </SettingsFieldRow>
    </SettingsGroup>
  )
}
