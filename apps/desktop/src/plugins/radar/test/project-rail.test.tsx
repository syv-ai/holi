/**
 * Focus's project rail (renderer/focus/project-rail.tsx): choosing a scope,
 * cases nested under their project, walked by the keyboard, with its
 * loading, error and empty states.
 */
import { render, screen, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Scope } from '../shared/scopes'
import { ProjectRail } from '../renderer/focus/project-rail'

const CASE = 'case:Radar/cases/nationalmuseet-poc.md' as const

const SCOPES: Scope[] = [
  { id: 'all', title: 'Everything', kind: 'all', ball: 'me', count: 4 },
  {
    id: 'project:Nationalmuseet',
    title: 'Nationalmuseet',
    kind: 'project',
    parent: 'all',
    ball: 'me',
    count: 2,
  },
  {
    id: CASE,
    title: 'Nationalmuseet POC',
    kind: 'case',
    parent: 'project:Nationalmuseet',
    ball: 'me',
    count: 2,
  },
  {
    id: 'project:Syddjurs',
    title: 'Syddjurs',
    kind: 'project',
    parent: 'all',
    ball: 'other',
    count: 1,
  },
]

describe('ProjectRail', () => {
  it('nests cases under their project and marks the chosen scope', () => {
    render(<ProjectRail scopes={SCOPES} chosen={CASE} onPick={() => {}} onRetry={() => {}} />)
    const cases = screen.getByRole('list', { name: 'Cases in Nationalmuseet' })
    const poc = within(cases).getByRole('button', { name: /Nationalmuseet POC/ })
    expect(poc).toHaveAttribute('aria-current', 'true')
    expect(poc).toHaveAccessibleName(/On you/)
    expect(screen.getByRole('button', { name: /Syddjurs/ })).toHaveAccessibleName(
      'Syddjurs, With somebody else, 1 open',
    )
    // One stop in the tab order: the chosen row.
    const rows = screen.getAllByRole('button')
    expect(rows.filter((r) => r.tabIndex === 0)).toEqual([poc])
  })

  it('picks a scope by click, and by the arrows and Enter', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    render(<ProjectRail scopes={SCOPES} chosen="all" onPick={onPick} onRetry={() => {}} />)
    await user.click(screen.getByRole('button', { name: /^Syddjurs/ }))
    expect(onPick).toHaveBeenLastCalledWith('project:Syddjurs')
    screen.getByRole('button', { name: /^Everything/ }).focus()
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('button', { name: /Nationalmuseet POC/ })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onPick).toHaveBeenLastCalledWith(CASE)
    await user.keyboard('{End}')
    expect(screen.getByRole('button', { name: /^Syddjurs/ })).toHaveFocus()
  })

  it('shows loading, an error with Retry, and an empty rail with New project', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const onNewProject = vi.fn()
    const { rerender } = render(
      <ProjectRail scopes={null} chosen="all" onPick={() => {}} onRetry={onRetry} />,
    )
    expect(screen.getByRole('status', { name: 'Loading projects' })).toBeInTheDocument()
    rerender(
      <ProjectRail
        scopes={null}
        chosen="all"
        onPick={() => {}}
        onRetry={onRetry}
        error="Offline"
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Offline')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalled()
    rerender(
      <ProjectRail
        scopes={[SCOPES[0]!]}
        chosen="all"
        onPick={() => {}}
        onRetry={onRetry}
        onNewProject={onNewProject}
      />,
    )
    expect(screen.getByText('No projects yet')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'New project' }))
    expect(onNewProject).toHaveBeenCalled()
  })
})
