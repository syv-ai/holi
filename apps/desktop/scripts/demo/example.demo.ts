import { expect, openFile, openView, test } from 'holi-demo'

// An example demo spec, kept as documentation and not run by default. Copy it
// to a folder outside the repository as <name>.demo.ts, rewrite the steps for
// the change under review, and record it from the PR's branch:
//
//   pnpm demo record --dir <folder>
//
// `page` is Holi already open on a seeded vault, signed in as Ada Holm. Each
// test.step() title is the on-screen caption, so write it for the reviewer.
// Hold on what the viewer must read: a short wait is what a sleep is for here.

test('board and a note', async ({ page }) => {
  await test.step('The board shows the vault’s tasks', async () => {
    await openView(page, 'Board')
    await expect(page.getByText('Send the proposal to Acme')).toBeVisible()
    await page.waitForTimeout(1500)
  })

  await test.step('A card’s menu has its actions', async () => {
    await page
      .getByText('Send the proposal to Acme')
      .describe('Acme proposal card')
      .click({ button: 'right' })
    await expect(page.getByRole('menu')).toBeVisible()
    await page.waitForTimeout(1500)
    await page.keyboard.press('Escape')
  })

  await test.step('Notes open from the sidebar', async () => {
    await openFile(page, 'Meetings/Kickoff with Acme.md')
    await expect(page.getByRole('textbox', { name: 'Kickoff with Acme document' })).toBeVisible()
    await page.waitForTimeout(1500)
  })
})
