import { render, screen } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import { describe, expect, it } from 'vitest'
import { SidebarHostsProvider, SidebarPortal, useSidebarHosted } from '../sidebar-hosts'
import { SidebarStack } from '../sidebar-stack'
import { FILES } from '../sidebar-front'

/** Stands in for an app's view: its column goes to the shell's sidebar when
 *  the shell lends one, else it stays in the view. */
function MailView() {
  const hosted = useSidebarHosted()
  return (
    <main aria-label="Mail view">
      {hosted ? (
        <SidebarPortal app="mail" header={<span>rasmus@syv.ai</span>}>
          <ul aria-label="Threads" />
        </SidebarPortal>
      ) : (
        <ul aria-label="Threads" />
      )}
      <article>Reader</article>
    </main>
  )
}

function Shell({ front, hosted = true }: { front: string; hosted?: boolean }) {
  return (
    <Provider store={createStore()}>
      <SidebarHostsProvider hosted={hosted} shown={hosted}>
        <nav aria-label="Sidebar">
          <SidebarStack
            front={front}
            apps={['mail']}
            core={{ [FILES]: { header: <span>my-vault</span>, body: <ul aria-label="Files" /> } }}
          />
        </nav>
        <MailView />
      </SidebarHostsProvider>
    </Provider>
  )
}

describe('SidebarStack', () => {
  it("puts the app's column in the shell's sidebar, and shows only the one in front", () => {
    const view = render(<Shell front="mail" />)
    const sidebar = screen.getByRole('navigation', { name: 'Sidebar' })
    expect(sidebar).toContainElement(screen.getByRole('list', { name: 'Threads' }))
    expect(screen.getByText('rasmus@syv.ai')).toBeVisible()
    expect(screen.getByText('my-vault')).not.toBeVisible()
    expect(screen.getByRole('main', { name: 'Mail view' })).not.toContainElement(
      screen.getByRole('list', { name: 'Threads' }),
    )

    view.rerender(<Shell front={FILES} />)
    expect(screen.getByText('my-vault')).toBeVisible()
    expect(screen.getByRole('list', { name: 'Files' })).toBeVisible()
  })

  it('keeps the column in the view where the shell lends no sidebar', () => {
    render(<Shell front={FILES} hosted={false} />)
    expect(screen.getByRole('main', { name: 'Mail view' })).toContainElement(
      screen.getByRole('list', { name: 'Threads' }),
    )
    expect(screen.queryByText('rasmus@syv.ai')).toBeNull()
  })
})
