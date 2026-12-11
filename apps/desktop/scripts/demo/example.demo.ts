import { expect, openFile, openView, test } from 'holi-demo'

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
