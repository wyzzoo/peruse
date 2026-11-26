import { expect, test } from '@playwright/test'

test('粘贴的代码和所选语言在刷新后保留', async ({ page }) => {
  await page.goto('/')

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('fn main() {\n    println!("hi");\n}')
  await page.getByRole('combobox', { name: '语言' }).selectOption('rust')

  const status = page.getByTestId('status')
  const beforeReload = await status.textContent()
  expect(beforeReload).toMatch(/rust · \d+ 行 · \d+ 字符/)

  await page.reload()

  await expect(page.getByRole('combobox', { name: '语言' })).toHaveValue('rust')
  await expect(status).toHaveText(beforeReload ?? '')
  await expect(page.locator('.view-line', { hasText: 'fn main()' })).toBeVisible()
})
