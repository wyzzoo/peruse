import type { Page } from '@playwright/test'
import { expect, sse, STREAM_END, test, textDelta, type UpstreamRequest } from './peruse'

const CODE = 'fn main() {\n    println!("hi");\n}\n'
const CODE_VISIBLE = CODE.trimEnd()

/** 模型在改代码模式下的回答：只有一个 rust 代码块。 */
function codeAnswer(code: string) {
  return {
    status: 200,
    chunks: [textDelta('```rust\n'), textDelta(code), textDelta('\n```'), STREAM_END],
  }
}

/** 编辑器里显示的代码。Monaco 用不换行空格表示缩进，这里换回普通空格。 */
async function editorText(page: Page): Promise<string> {
  const text = await page.locator('.view-lines').innerText()
  return text.replaceAll('\u00a0', ' ').trimEnd()
}

/** 上游最后一次收到的用户消息。 */
function lastUserMessage(mockLlm: { requests: unknown[] }): string | undefined {
  const request = mockLlm.requests.at(-1) as UpstreamRequest | undefined
  return request?.messages.findLast((message) => message.role === 'user')?.content
}

/** 打开面板、切到“改代码”、发出要求。调用前先把光标或选区放在编辑器里。 */
async function requestEdit(page: Page, instruction: string) {
  await page.keyboard.press('Control+i')
  await page.getByRole('radio', { name: '改代码' }).click()
  await page.getByTestId('question-input').fill(instruction)
  await page.keyboard.press('Enter')
}

/** 等回答结束：“停止”按钮收起，说明这一轮已经归档。 */
async function waitForAnswer(page: Page) {
  await expect(page.getByTestId('stop-asking')).toHaveCount(0)
}

test.beforeEach(async ({ page }) => {
  // 先种入草稿再加载，保证每个用例的起始代码完全一致。
  await page.addInitScript((code) => {
    localStorage.setItem('peruse.draft', JSON.stringify({ code }))
  }, CODE)
})

test('改代码：没选中时用生成的代码替换整份代码，Ctrl+Z 一步撤销', async ({
  page,
  peruse,
  mockLlm,
}) => {
  const generated = 'fn main() {\n    println!("hello");\n}\n'
  mockLlm.respond = () => codeAnswer(generated)
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '生成一个最简的 hello world')

  // 发给模型的是“改代码”的要求，不是提问。首轮会带上完整代码，要求在消息末尾。
  await expect.poll(() => lastUserMessage(mockLlm) ?? '').toContain('```rust\n   1| fn main() {')
  expect(lastUserMessage(mockLlm)?.endsWith('【改代码要求】输出完整的文件：生成一个最简的 hello world')).toBe(
    true,
  )
  await expect.poll(() => editorText(page)).toBe(generated.trimEnd())
  await expect(page.getByTestId('edit-state')).toHaveText('已修改代码')

  // 读者回到编辑器按 Ctrl+Z，一步回到修改前。
  await page.locator('.view-lines').click({ position: { x: 20, y: 10 } })
  await page.keyboard.press('Control+z')
  await expect.poll(() => editorText(page)).toBe(CODE_VISIBLE)
})

test('改代码：选中一部分时只替换选中的行', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => codeAnswer('    println!("replaced");\n')
  await page.goto(peruse.url)

  // 选中第 2 行：点在行上后先回到行首，再选到行尾。
  await page.locator('.view-line').nth(1).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')

  await requestEdit(page, '这一行改成打印 replaced')
  await waitForAnswer(page)

  // 代码在消息开头，替换要求在末尾。
  expect((lastUserMessage(mockLlm) ?? '').endsWith(
    '【改代码要求】只输出替换第 2 行的代码：这一行改成打印 replaced',
  )).toBe(true)
  await expect.poll(() => editorText(page)).toBe(
    'fn main() {\n    println!("replaced");\n}',
  )
})

test('改代码：面板里可以撤销最近一次修改', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => codeAnswer('fn main() {}\n')
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)
  await expect.poll(() => editorText(page)).toBe('fn main() {}')
  // 文件以换行结尾，Monaco 把它算作末尾的一个空行。
  await expect(page.getByTestId('status')).toContainText('2 行')

  await page.getByRole('button', { name: '撤销这次修改' }).click()

  await expect.poll(() => editorText(page)).toBe(CODE_VISIBLE)
  await expect(page.getByTestId('edit-state')).toHaveText('已撤销这次修改')
})

test('改代码：回答期间改过代码时不自动应用，可以手动应用', async ({
  page,
  peruse,
  mockLlm,
}) => {
  // 前面垫三块空内容，让真正的代码晚一点到，给“期间改代码”留出时间。
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta(''), textDelta(''), textDelta(''), ...codeAnswer('fn main() {}\n').chunks],
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  // 回答还没到，先去编辑器第 1 行末尾敲一点东西。
  await page.locator('.view-line').first().click({ position: { x: 150, y: 10 } })
  await page.keyboard.type(' // mine')
  await waitForAnswer(page)

  // 刚敲的东西不能被盖掉。
  expect(await editorText(page)).toBe('fn main() { // mine\n    println!("hi");\n}')
  await expect(page.getByTestId('edit-state')).toHaveText('没有自动应用')

  await page.getByRole('button', { name: '应用' }).click()
  await expect.poll(() => editorText(page)).toBe('fn main() {}')
})

test('改代码：模型没有返回代码块时明确说没有改动', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta('我需要更多信息。'), STREAM_END],
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '随便改改')
  await waitForAnswer(page)

  await expect(page.getByTestId('edit-state')).toHaveText('没有改动代码')
  expect(await editorText(page)).toBe(CODE_VISIBLE)
})

test('改代码：回答中途停止时不自动应用，可以手动应用', async ({ page, peruse, mockLlm }) => {
  // 只发出代码块的开头，然后一直不出字，等读者点停止。
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta('```rust\nfn main() {\n')],
    holdOpen: true,
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await page.getByRole('radio', { name: '改代码' }).click()
  await page.getByTestId('question-input').fill('精简一下')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('answer')).toContainText('fn main()')
  await page.getByTestId('stop-asking').click()

  // 收到的代码可能不完整，不能自动写进编辑器。
  await expect(page.getByTestId('edit-state')).toHaveText('没有自动应用')
  await expect(page.getByTestId('chat-error')).toHaveText('回答中途停止，没有自动应用。')
  expect(await editorText(page)).toBe(CODE_VISIBLE)

  await page.getByRole('button', { name: '应用' }).click()
  await expect.poll(() => editorText(page)).toBe('fn main() {')
  await expect(page.getByTestId('edit-state')).toHaveText('已修改代码')
})

test('改代码：读者自己改过代码后，撤销按钮不再出现', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => codeAnswer('fn main() {}\n')
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)
  await expect(page.getByRole('button', { name: '撤销这次修改' })).toBeVisible()

  // 回编辑器敲一个空格。
  await page.locator('.view-lines').click({ position: { x: 60, y: 10 } })
  await page.keyboard.type(' ')

  // 撤销栈的顶端现在是读者自己的输入，不能再一键撤销那次修改。
  await expect(page.getByRole('button', { name: '撤销这次修改' })).toHaveCount(0)
  await expect(page.getByTestId('edit-state')).toHaveText('已修改代码')
})

test('改代码：回答中途出错时保留真正的原因', async ({ page, peruse, mockLlm }) => {
  // 已经到了几个字但还没有代码块，然后上游报错。
  mockLlm.respond = () => ({
    status: 200,
    chunks: [
      textDelta('好的，'),
      sse(JSON.stringify({ error: { code: '1302', message: '并发超限' } })),
    ],
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)

  await expect(page.getByTestId('chat-error')).toHaveText('并发超限')
  await expect(page.getByTestId('edit-state')).toHaveText('没有自动应用')
  expect(await editorText(page)).toBe(CODE_VISIBLE)
})

test('改代码：回答里有不止一个代码块时不自动应用', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta('```rust\nfn a() {}\n```\n\n```rust\nfn b() {}\n```'), STREAM_END],
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '随便改改')
  await waitForAnswer(page)

  await expect(page.getByTestId('edit-state')).toHaveText('没有自动应用')
  await expect(page.getByTestId('chat-error')).toHaveText('回答里有不止一个代码块，没有自动应用。')
  expect(await editorText(page)).toBe(CODE_VISIBLE)
})

test('改代码：代码块的标注带大小写和选项时也认得出', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta('```Rust,no_run\n'), textDelta('fn main() {}\n'), textDelta('\n```'), STREAM_END],
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)

  await expect.poll(() => editorText(page)).toBe('fn main() {}')
  await expect(page.getByTestId('edit-state')).toHaveText('已修改代码')
})

test('改代码：代码里出现三个反引号时不会被截断', async ({ page, peruse, mockLlm }) => {
  const generated = 'fn main() {\n    println!("```");\n}\n'
  mockLlm.respond = () => codeAnswer(generated)
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)

  await expect.poll(() => editorText(page)).toBe(generated.trimEnd())
})

test('改代码：修改应用之后继续提问，会带上带行号的新代码', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => codeAnswer('fn main() {}\n')
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)
  await expect.poll(() => editorText(page)).toBe('fn main() {}')

  // 模型只见过替换的代码块，追问“第 N 行”需要带行号的完整代码。
  await expect(page.getByTestId('context-card')).toContainText('附带完整代码')
  await page.getByRole('radio', { name: '提问' }).click()
  await page.getByTestId('question-input').fill('讲讲这段代码')
  await page.keyboard.press('Enter')
  await waitForAnswer(page)

  expect(mockLlm.requests).toHaveLength(2)
  const followUp = mockLlm.requests[1] as UpstreamRequest
  expect(followUp.messages[3].content).toContain('代码有了改动，下面是最新的完整代码，以此为准。')
  expect(followUp.messages[3].content).toContain('   1| fn main() {}')
})

test('改代码：代码块带着缩进时（比如放在列表项里），去掉缩进再应用', async ({
  page,
  peruse,
  mockLlm,
}) => {
  mockLlm.respond = () => ({
    status: 200,
    chunks: [
      textDelta('  ```rust\n'),
      textDelta('  fn main() {\n      println!("hi");\n  }\n'),
      textDelta('  ```'),
      STREAM_END,
    ],
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)

  await expect.poll(() => editorText(page)).toBe('fn main() {\n    println!("hi");\n}')
  // 去掉缩进后的代码和初始代码相同，所以还要确认这一次确实被当成修改应用了。
  await expect(page.getByTestId('edit-state')).toHaveText('已修改代码')
})

test('改代码：在面板里撤销修改后继续提问，不重复发送代码', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => codeAnswer('fn main() {}\n')
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)
  await page.getByRole('button', { name: '撤销这次修改' }).click()
  await expect.poll(() => editorText(page)).toBe(CODE_VISIBLE)

  // 代码和模型上次看到的一样；那次修改没有生效，模型从历史里就看得出来。
  await expect(page.getByTestId('context-card')).toContainText('沿用之前发送的代码')
  await page.getByRole('radio', { name: '提问' }).click()
  await page.getByTestId('question-input').fill('现在讲讲这段代码')
  await page.keyboard.press('Enter')
  await waitForAnswer(page)

  expect(mockLlm.requests).toHaveLength(2)
  const followUp = mockLlm.requests[1] as UpstreamRequest
  expect(followUp.messages[2].content).toContain('这次修改没有被应用')
  expect(followUp.messages[3].content).toBe('【焦点】光标停在第 1 行。\n【问题】现在讲讲这段代码')
})

test('改代码：在编辑器里按 Ctrl+Z 撤销修改后继续提问，重新发送代码', async ({
  page,
  peruse,
  mockLlm,
}) => {
  mockLlm.respond = () => codeAnswer('fn main() {}\n')
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()

  await requestEdit(page, '精简一下')
  await waitForAnswer(page)
  await expect.poll(() => editorText(page)).toBe('fn main() {}')

  // 回编辑器按 Ctrl+Z，一步回到修改前。面板不知道这次撤销，那一轮仍记为已应用，所以下一问会重发。
  await page.locator('.view-lines').click({ position: { x: 20, y: 10 } })
  await page.keyboard.press('Control+z')
  await expect.poll(() => editorText(page)).toBe(CODE_VISIBLE)

  await expect(page.getByTestId('context-card')).toContainText('附带完整代码')
  await page.getByRole('radio', { name: '提问' }).click()
  await page.getByTestId('question-input').fill('现在讲讲这段代码')
  await page.keyboard.press('Enter')
  await waitForAnswer(page)

  expect(mockLlm.requests).toHaveLength(2)
  const followUp = mockLlm.requests[1] as UpstreamRequest
  expect(followUp.messages[3].content).toContain('代码有了改动，下面是最新的完整代码，以此为准。')
  expect(followUp.messages[3].content).toContain('   1| fn main() {')
  expect(followUp.messages[3].content?.endsWith('【问题】现在讲讲这段代码')).toBe(true)
})
