import { crop, expect, openFile, openView, test } from 'holi-demo'

test('board and a note', async ({ page }) => {
  await openView(page, 'Board')
  await crop(page.locator('[data-slot=kanban-board]').first())

  await test.step('The board shows the vault’s tasks', async () => {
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

  await test.step('A note opens in the same pane', async () => {
    await openFile(page, 'Meetings/Kickoff with Acme.md')
    await expect(page.getByRole('textbox', { name: 'Kickoff with Acme document' })).toBeVisible()
    await page.waitForTimeout(1500)
  })
})
