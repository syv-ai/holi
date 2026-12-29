import { useAtomValue } from 'jotai'
import { Pencil, Plus, StickyNote, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn, DiffView } from '@/plugin-api'
import {
  MEMORY_MAX_BYTES,
  MEMORY_MAX_LINES,
  loadedMemory,
  memoryDate,
  memoryEntry,
  memoryLines,
  withLineEdited,
  withoutLine,
} from '@holi/shared'
import { memoryWords } from './agent-run-words'
import { holiCap } from './holis-cap'
import { failed, type HoliSummary } from './state'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/composites/icon-button'
import { Input } from '@/components/ui/input'
import { useFiles } from './use-holi-files'
import { FileIssue, Loading, ReadError } from './holi-settings-parts'
import { holisEpochAtom } from './state'
import type { DreamState } from './holis-cap'

function DreamReview({
  holi,
  remote,
  onError,
}: {
  holi: HoliSummary
  remote: string | null
  onError: (message: string) => void
}) {
  const epoch = useAtomValue(holisEpochAtom)
  const [dream, setDream] = useState<DreamState | null>(null)
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  useEffect(() => {
    const request = ++generation.current
    let current = true
    setBusy(false)
    setDream(null)
    if (remote !== null) {
      void holiCap.dreamState(remote, { holi: holi.path }).then(
        (next) => {
          if (current && request === generation.current) setDream(next)
        },
        (error: unknown) => {
          if (current && request === generation.current) onError(failed(error).message)
        },
      )
    }
    return () => {
      current = false
    }
  }, [holi.path, remote, epoch, onError])
  const act = async (action: 'dreamEnable' | 'dreamDisable' | 'dreamApply' | 'dreamDrop') => {
    if (remote === null) return
    const request = generation.current
    const selected = proposal?.id
    setBusy(true)
    try {
      if (action === 'dreamApply' || action === 'dreamDrop') {
        if (selected === undefined) return
        const next = await holiCap[action](remote, { holi: holi.path, id: selected })
        if (request === generation.current) setDream(next)
      } else {
        const next = await holiCap[action](remote, { holi: holi.path })
        if (request === generation.current) setDream(next)
      }
    } catch (error) {
      onError(failed(error).message)
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }
  const eligible =
    holi.status === 'approved' && (holi.provider === 'pi' || holi.provider === 'claude')
  if (!eligible && !dream?.enabled) return null
  const proposal = dream?.proposal
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
      aria-label="Daily memory review"
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="type-label">Daily memory review</p>
          <p className="type-caption">
            Automations sends memory, archive and recent reports to{' '}
            {holi.provider === 'pi' ? 'Pi' : 'Claude Code'} when idle. Usage may cost. You approve
            each edit.
          </p>
        </div>
        {dream?.enabled ? (
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => void act('dreamDisable')}
          >
            Turn off
          </Button>
        ) : (
          <Button
            size="xs"
            variant="secondary"
            disabled={busy || dream === null || dream.blocked}
            onClick={() => void act('dreamEnable')}
          >
            Turn on
          </Button>
        )}
      </div>
      {dream?.blocked && (
        <p className="type-caption">
          Daily reviews run on another computer. Turn them off there to switch.
        </p>
      )}
      {proposal && (
        <>
          <div className="h-40 min-w-0 overflow-auto rounded-md border border-border/60">
            <DiffView before={proposal.before} after={proposal.after} />
          </div>
          {proposal.archived.length > 0 && (
            <div className="max-h-20 overflow-auto rounded-md bg-muted/40 p-2 type-caption">
              <p>Archived lines</p>
              <ul className="list-inside list-disc">
                {proposal.archived.map((line, index) => (
                  <li key={`${index}-${line}`}>{line}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex gap-2">
            <Button size="xs" disabled={busy || !eligible} onClick={() => void act('dreamApply')}>
              Apply proposal
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => void act('dreamDrop')}
            >
              Drop proposal
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

export function Memory({ holi, onError }: { holi: HoliSummary; onError: (m: string) => void }) {
  const { files, error, retry, remote } = useFiles(holi)
  const [adding, setAdding] = useState<string | null>(null)
  const [editing, setEditing] = useState<{
    index: number
    text: string
    original: string
    memory: string
    hash: string
  } | null>(null)

  if (files === null) return error ? <ReadError retry={retry} /> : <Loading />
  const typing = editing !== null || (adding ?? '') !== ''
  if (error && !typing) return <ReadError retry={retry} />
  const words = memoryWords(holi.agentRun)
  const lines = files.memoryIssue ? [] : memoryLines(files.memory)
  const detached =
    editing !== null && (files.memoryIssue !== undefined || editing.hash !== files.memoryHash)
  const today = memoryDate()
  const { text: loaded, dropped } = loadedMemory(files.memory, today)
  const count = loaded === '' ? 0 : loaded.split('\n').length - 1
  const bytes = new TextEncoder().encode(loaded).length
  const overBudget = dropped > 0

  const write = (next: string, expected = files.memoryHash) => {
    if (remote === null || files.memoryIssue) return Promise.resolve(false)
    return holiCap.save(remote, { holi: holi.path, file: 'memory', text: next, expected }).then(
      (res) => {
        if (!res.ok) {
          onError('Its memory changed meanwhile. Check again, then keep or discard your edit.')
          return false
        }
        retry()
        return true
      },
      (err: unknown) => {
        onError(failed(err).message)
        return false
      },
    )
  }
  const tryWrite = (f: () => string) => {
    try {
      write(f())
    } catch (err) {
      onError(failed(err).message)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {error && <ReadError retry={retry} />}
      {files.memoryIssue && <FileIssue issue={files.memoryIssue} retry={retry} />}
      {files.topicsIssue && <FileIssue issue={files.topicsIssue} retry={retry} />}
      {holi.folder && <DreamReview holi={holi} remote={remote} onError={onError} />}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 type-caption" role={words.readOnly ? 'note' : undefined}>
          {words.page}
        </p>
        <IconButton
          label="Remember something"
          size="icon-xs"
          disabled={files.memoryIssue !== undefined || adding !== null}
          onClick={() => setAdding('')}
        >
          <Plus />
        </IconButton>
      </div>
      {detached && (
        <div className="flex flex-col gap-2">
          <span className="type-caption">Unsaved edit. Copy it before discarding.</span>
          <Input aria-label="Edit fact" value={editing.text} readOnly />
          <Button size="xs" variant="secondary" onClick={() => setEditing(null)}>
            Discard edit
          </Button>
        </div>
      )}
      {adding !== null && (
        <Input
          autoFocus
          aria-label="Something it should remember"
          placeholder="Something it should remember"
          readOnly={!!files.memoryIssue}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAdding(null)
            if (e.key === 'Enter' && adding.trim() !== '') {
              const fact = adding
              try {
                const entry = memoryEntry(fact, memoryDate())
                const next = `${files.memory.replace(/\s*$/, '')}${files.memory.trim() === '' ? '' : '\n'}${entry}\n`
                void write(next).then((saved) => {
                  if (saved) setAdding((current) => (current === fact ? null : current))
                })
              } catch (err) {
                onError(failed(err).message)
              }
            }
          }}
          onBlur={() => {
            if (adding.trim() === '') setAdding(null)
          }}
        />
      )}
      {files.memoryIssue ? null : lines.length === 0 && adding === null ? (
        <p className="py-6 text-center type-label">Nothing remembered yet</p>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain">
          {lines.map((line) => (
            <li
              key={line.index}
              className="group/fact flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-foreground/[0.04]"
            >
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06]">
                <StickyNote className="size-3.5 text-muted-foreground" />
              </span>
              {!detached && editing?.index === line.index ? (
                <Input
                  autoFocus
                  aria-label="Edit fact"
                  value={editing.text}
                  onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setEditing(null)
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                  onBlur={() => {
                    const draft = editing
                    if (draft.text.trim() === '' || draft.text === draft.original) {
                      setEditing(null)
                      return
                    }
                    try {
                      const next = withLineEdited(
                        draft.memory,
                        draft.index,
                        draft.text,
                        memoryDate(),
                      )
                      void write(next, draft.hash).then((saved) => {
                        if (saved) {
                          setEditing((current) =>
                            current?.text === draft.text && current.hash === draft.hash
                              ? null
                              : current,
                          )
                        }
                      })
                    } catch (err) {
                      onError(failed(err).message)
                    }
                  }}
                />
              ) : (
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={cn(
                      'truncate text-sm',
                      line.struck || (line.until !== undefined && line.until < memoryDate())
                        ? 'text-muted-foreground line-through'
                        : 'text-foreground',
                    )}
                  >
                    {line.text}
                  </span>
                  {line.date !== undefined && (
                    <span className="type-caption tabular-nums">
                      {line.date}
                      {line.until === undefined ? '' : ` · until ${line.until}`}
                      {line.until !== undefined && line.until < memoryDate() ? ' · expired' : ''}
                      {line.struck ? ' · superseded' : ''}
                    </span>
                  )}
                </span>
              )}
              {!detached && editing?.index !== line.index && (
                <span className="flex shrink-0 gap-0.5 opacity-0 group-focus-within/fact:opacity-100 group-hover/fact:opacity-100">
                  <IconButton
                    label="Edit"
                    size="icon-xs"
                    onClick={() =>
                      setEditing({
                        index: line.index,
                        text: line.text,
                        original: line.text,
                        memory: files.memory,
                        hash: files.memoryHash,
                      })
                    }
                  >
                    <Pencil />
                  </IconButton>
                  <IconButton
                    label="Forget"
                    size="icon-xs"
                    onClick={() => tryWrite(() => withoutLine(files.memory, line.index))}
                  >
                    <Trash2 />
                  </IconButton>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {files.memoryIssue ? (
        files.topics.length > 0 && (
          <span className="type-caption">Topics: {files.topics.join(', ')}</span>
        )
      ) : (
        <div className="flex flex-col gap-1">
          <div className="h-px overflow-hidden rounded-full bg-foreground/[0.08]">
            <div
              className={cn(
                'h-full w-(--fill)',
                overBudget
                  ? 'bg-destructive'
                  : count >= MEMORY_MAX_LINES * 0.8 || bytes >= MEMORY_MAX_BYTES * 0.8
                    ? 'bg-amber-500 dark:bg-amber-400'
                    : 'bg-foreground/40',
              )}
              style={
                {
                  '--fill': `${Math.min(100, Math.max((count / MEMORY_MAX_LINES) * 100, (bytes / MEMORY_MAX_BYTES) * 100))}%`,
                } as React.CSSProperties
              }
            />
          </div>
          <span className="type-caption tabular-nums">
            {dropped > 0 ? `${dropped} lines not loading · ` : ''}
            {count} / {MEMORY_MAX_LINES} lines · {bytes.toLocaleString()} /{' '}
            {MEMORY_MAX_BYTES.toLocaleString()} bytes
            {files.topics.length > 0 && ` · topics: ${files.topics.join(', ')}`}
          </span>
        </div>
      )}
    </div>
  )
}
