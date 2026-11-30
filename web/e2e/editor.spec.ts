import { expect, test } from './peruse'

test('粘贴的代码按 Rust 处理，并在刷新后保留', async ({ page, peruse }) => {
  await page.goto(peruse.url)

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('fn main() {\n    println!("hi");\n}')

  // 没有语言选择：贴进来的代码一律按 Rust 处理。
  const status = page.getByTestId('status')
  const beforeReload = await status.textContent()
  expect(beforeReload).toMatch(/^rust · \d+ 行 · \d+ 字符/)

  await page.reload()

  await expect(status).toHaveText(beforeReload ?? '')
  await expect(page.locator('.view-line', { hasText: 'fn main()' })).toBeVisible()
})

test('升级前存的草稿（带别的语言）照常读出，并一律按 Rust 处理', async ({ page, peruse }) => {
  // 旧版本支持多种语言，草稿里存着当时的语言；现在只支持 Rust。
  await page.addInitScript((code) => {
    localStorage.setItem(
      'peruse.draft',
      JSON.stringify({ code, language: 'typescript' }),
    )
  }, 'fn main() {\n    println!("hi");\n}')
  await page.goto(peruse.url)

  await expect(page.locator('.view-line', { hasText: 'fn main()' })).toBeVisible()
  await expect(page.getByTestId('status')).toContainText('rust · 3 行')
})

test('浏览器禁用站点存储时页面照常可用，并提示草稿未保存', async ({ page, peruse }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Access is denied for this document.', 'SecurityError')
      },
    })
  })
  await page.goto(peruse.url)

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('let a = 1')

  await expect(page.locator('.view-line', { hasText: 'let a = 1' })).toBeVisible()
  await expect(page.getByTestId('status')).toContainText('草稿未保存')
})

test('草稿写不进存储时提示未保存', async ({ page, peruse }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'peruse.draft') throw new DOMException('Quota exceeded.', 'QuotaExceededError')
      setItem.call(this, key, value)
    }
  })
  await page.goto(peruse.url)

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('let a = 1')

  await expect(page.locator('.view-line', { hasText: 'let a = 1' })).toBeVisible()
  await expect(page.getByTestId('status')).toContainText('草稿未保存')
})

test('保存恢复后“草稿未保存”的提示会消失', async ({ page, peruse }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem
    // 只在草稿超过 60 个字符时写不进去，模拟配额临界。
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'peruse.draft' && value.length > 60) {
        throw new DOMException('Quota exceeded.', 'QuotaExceededError')
      }
      setItem.call(this, key, value)
    }
  })
  await page.goto(peruse.url)

  await page.locator('.view-lines').click()
  await page.keyboard.insertText('x'.repeat(80))
  await expect(page.getByTestId('status')).toContainText('草稿未保存')

  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('let a = 1')

  await expect(page.locator('.view-line', { hasText: 'let a = 1' })).toBeVisible()
  await expect(page.getByTestId('status')).not.toContainText('草稿未保存')
})
