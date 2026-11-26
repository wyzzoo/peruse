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

test('浏览器禁用站点存储时页面照常可用，并提示草稿未保存', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Access is denied for this document.', 'SecurityError')
      },
    })
  })
  await page.goto('/')

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('let a = 1')

  await expect(page.locator('.view-line', { hasText: 'let a = 1' })).toBeVisible()
  await expect(page.getByTestId('status')).toContainText('草稿未保存')
})

test('草稿写不进存储时提示未保存', async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'peruse.draft') throw new DOMException('Quota exceeded.', 'QuotaExceededError')
      setItem.call(this, key, value)
    }
  })
  await page.goto('/')

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('let a = 1')

  await expect(page.locator('.view-line', { hasText: 'let a = 1' })).toBeVisible()
  await expect(page.getByTestId('status')).toContainText('草稿未保存')
})
