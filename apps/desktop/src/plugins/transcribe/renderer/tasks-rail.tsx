import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Card, MeetingState } from '../shared/meeting'
import { useAgentName } from './agent-name'
import { CustomRangeDialog } from './custom-range-dialog'
import { TASKS_NAME } from './names'
import { TaskRow } from './task-row'

function CustomRangeButton({ meeting }: { meeting: MeetingState }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        disabled={meeting.segments.length === 0}
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden />
        Custom range
      </Button>
      <CustomRangeDialog meeting={meeting} open={open} onOpenChange={setOpen} />
    </>
  )
}

const tasksOf = (meeting: MeetingState): Card[] =>
  meeting.cards
    .filter((c) => c.status === 'building' || c.status === 'accepted')
    .sort((a, b) => a.createdAt - b.createdAt)

export function TasksRail({ meeting }: { meeting: MeetingState }): React.JSX.Element {
  const tasks = tasksOf(meeting)
  const agent = useAgentName()
  return (
    <section aria-label={TASKS_NAME} className="flex flex-col gap-2">
      <div className="flex items-center gap-2 ps-2">
        <h2 className="type-eyebrow">{TASKS_NAME}</h2>
        {tasks.length > 0 && <span className="type-caption tabular-nums">{tasks.length}</span>}
        <div className="ms-auto">
          <CustomRangeButton meeting={meeting} />
        </div>
      </div>
      {tasks.length === 0 ? (
        <p className="px-2 type-label">Send a topic to {agent} to start.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-divider">
          {tasks.map((c) => (
            <li key={c.id}>
              <TaskRow meeting={meeting} card={c} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
