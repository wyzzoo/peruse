import type { Page } from '@playwright/test'
import {
  CHUNK_GAP_MS,
  expect,
  sse,
  STREAM_END,
  test,
  textDelta,
  type UpstreamRequest,
} from './peruse'

const CODE = 'fn main() {\n    println!("hi");\n}\n'

test.beforeEach(async ({ page }) => {
  // 先种入草稿再加载，保证每个用例的代码完全一致。
  await page.addInitScript((code) => {
    localStorage.setItem('peruse.draft', JSON.stringify({ code }))
  }, CODE)
})

test('选中代码按 Ctrl+I 提问，回答逐段出现，上游收到行号和完整代码', async ({ page, peruse, mockLlm }) => {
  await page.goto(peruse.url)
  // 令牌只在启动地址里出现一次，交给页面后就从地址栏抹掉。
  await expect(page).not.toHaveURL(/#t=/)

  // 选中第 2 行：点在行上后先回到行首，再选到行尾。
  await page.locator('.view-line').nth(1).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Control+i')

  const panel = page.getByTestId('ask-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('选中 第 2 行')
  await expect(panel).toContainText('附带完整代码')

  await page.getByTestId('question-input').fill('这行在做什么？')
  await page.keyboard.press('Enter')

  const answer = panel.getByTestId('answer')
  await expect(answer).toContainText('这是回答的第一段。')
  await expect(answer).not.toContainText('第二段。')
  await expect(answer).toContainText('第二段。')

  expect(mockLlm.requests).toHaveLength(1)
  const request = mockLlm.requests[0] as UpstreamRequest
  expect(request.model).toBe('test-model')
  expect(request.stream).toBe(true)
  const asked = request.messages.at(-1)?.content ?? ''
  // 工具只支持 Rust：整份代码用 rust 代码块标给模型。
  expect(asked).toContain('```rust\n   1| fn main() {')
  expect(asked).toContain('   2|     println!("hi");')
  expect(asked).toContain('【焦点】选中的是第 2 行。')
  expect(asked.endsWith('【问题】这行在做什么？')).toBe(true)
})

test('追问时不再重复发送整份代码，并带上之前的问答', async ({ page, peruse, mockLlm }) => {
  await page.goto(peruse.url)
  // 点在第 1 行上，这一会话的焦点就是“光标停在第 1 行”。
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')

  await page.getByTestId('question-input').fill('整体在做什么？')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('answer')).toContainText('第二段。')
  // 文字到齐不等于流结束：等“停止”按钮收起，这一问才算归档。
  await expect(page.getByTestId('stop-asking')).toHaveCount(0)

  await page.getByTestId('question-input').fill('那第 1 行呢？')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('answer')).toHaveCount(2)

  expect(mockLlm.requests).toHaveLength(2)
  const followUp = mockLlm.requests[1] as UpstreamRequest
  expect(followUp.messages.map((message) => message.role)).toEqual([
    'system',
    'user',
    'assistant',
    'user',
  ])
  expect(followUp.messages[2].content).toBe('这是回答的第一段。第二段。')
  expect(followUp.messages[3].content).toBe('【焦点】光标停在第 1 行。\n【问题】那第 1 行呢？')
})

test('回答中途可以停止，已经到的内容保留', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta('先到的一段。'), textDelta('不该出现的后一段。'), STREAM_END],
  })
  await page.goto(peruse.url)
  await page.locator('.view-lines').click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('讲讲')
  await page.keyboard.press('Enter')

  const answer = page.getByTestId('answer')
  await expect(answer).toContainText('先到的一段。')
  await page.getByTestId('stop-asking').click()

  // 等过第二块本来该到达的时间，确认没有继续追加。
  await page.waitForTimeout(CHUNK_GAP_MS * 2)
  await expect(answer).toHaveText('先到的一段。')
  await expect(page.getByTestId('stop-asking')).toHaveCount(0)
  // 读者停止后，peruse 也应该随之断开与上游的连接，而不是让模型继续白算。
  await expect.poll(() => mockLlm.aborted, { timeout: 5000 }).toBe(1)
})

test('上游一直不出字时停止，也会断开与上游的连接', async ({ page, peruse, mockLlm }) => {
  // 第一块之后上游保持沉默（模型在思考），并且不结束响应。
  mockLlm.respond = () => ({
    status: 200,
    chunks: [textDelta('先到的一段。')],
    holdOpen: true,
  })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('讲讲')
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('answer')).toContainText('先到的一段。')
  await page.getByTestId('stop-asking').click()

  // 上游不会再发任何数据，所以只能是 peruse 主动断开了它。
  await expect.poll(() => mockLlm.aborted, { timeout: 3000 }).toBe(1)
})

test('没配置模型时提问，得到明确的指引', async ({ page, unconfiguredPeruse }) => {
  await page.goto(unconfiguredPeruse.url)
  await page.locator('.view-lines').click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('这是什么？')
  await page.keyboard.press('Enter')

  // 提示里带着加载失败的真实原因（含配置文件路径），以及接下来该做什么。
  // “os error” 是系统 IO 错误自带的后缀，与系统语言无关。
  const error = page.getByTestId('chat-error')
  await expect(error).toContainText('模型配置不可用：')
  await expect(error).toContainText('config.toml')
  await expect(error).toContainText('os error')
  await expect(error).toContainText('[llm] 的 api_key')
  await expect(error).toContainText('重启 peruse')
})

test('上游报错时展示服务商给出的原因', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({
    status: 429,
    chunks: [JSON.stringify({ error: { code: '1302', message: '请求过于频繁，请稍后再试' } })],
  })
  await page.goto(peruse.url)
  await page.locator('.view-lines').click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('这是什么？')
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('chat-error')).toContainText('请求过于频繁，请稍后再试')
})

test('流到一半出错时，已到的内容和错误原因都留着', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({
    status: 200,
    chunks: [
      textDelta('先到的一段。'),
      sse(JSON.stringify({ error: { code: '1302', message: '并发超限' } })),
    ],
  })
  await page.goto(peruse.url)
  await page.locator('.view-lines').click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('讲讲')
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('answer')).toHaveText('先到的一段。')
  await expect(page.getByTestId('chat-error')).toContainText('并发超限')
  // 出错后连接还开着：浏览器要主动断开，别让上游继续往下算。
  await expect.poll(() => mockLlm.aborted, { timeout: 5000 }).toBe(1)
})

test('模型没有返回任何内容时给出提示，而不是让问题无声消失', async ({ page, peruse, mockLlm }) => {
  mockLlm.respond = () => ({ status: 200, chunks: [STREAM_END] })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('讲讲')
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('chat-error')).toContainText('模型没有返回内容')
  await expect(page.getByTestId('stop-asking')).toHaveCount(0)
})

test('一个字都没到就停止时，告诉读者这次没有收到回答', async ({ page, peruse, mockLlm }) => {
  // 第一块是空的，真正的正文要等到下一块才到，留出点“停止”的时间。
  mockLlm.respond = () => ({ status: 200, chunks: [sse(''), textDelta('不该出现。'), STREAM_END] })
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await page.getByTestId('question-input').fill('讲讲')
  await page.keyboard.press('Enter')

  await page.getByTestId('stop-asking').click()
  await expect(page.getByTestId('chat-error')).toContainText('已停止')
  await expect(page.getByTestId('answer')).toHaveCount(0)
})

test('面板开着时再选别处按 Ctrl+I，焦点换成新位置，面板不关，打字进提问框', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  const panel = page.getByTestId('ask-panel')
  await expect(panel).toContainText('光标 第 1 行')
  const codeBefore = await page.getByTestId('status').textContent()

  // 面板盖在编辑器右侧，点在行首附近才不会被面板挡住。
  await page.locator('.view-line').nth(2).click({ position: { x: 12, y: 10 } })
  await page.keyboard.press('Control+i')

  await expect(panel).toBeVisible()
  await expect(panel).toContainText('光标 第 3 行')

  // 换完焦点直接打字：文字要进提问框，不能写进代码。
  await page.keyboard.type('这里呢')
  await expect(page.getByTestId('question-input')).toHaveValue('这里呢')
  await expect(page.getByTestId('status')).toHaveText(codeBefore ?? '')

  // 焦点在提问框里，Esc 能收起面板。
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('输入法组字时按回车是确认候选词，不会把问题发出去', async ({ page, peruse, mockLlm }) => {
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  const input = page.getByTestId('question-input')
  await input.fill('这')

  // 模拟输入法组字过程中的回车：浏览器会给 keydown 标上 isComposing。
  await input.evaluate((element) => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
    )
  })

  await page.waitForTimeout(300)
  expect(mockLlm.requests).toHaveLength(0)
  await expect(input).toHaveValue('这')

  // 组字结束后同样的回车照常发送。
  await input.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await expect(page.getByTestId('answer')).toContainText('这是回答的第一段。')
})

/** 提一个问题并等回答结束：“停止”按钮收起，说明这一轮已经归档进会话。 */
async function askAndWait(page: Page, question: string) {
  await page.getByTestId('question-input').fill(question)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('answer').last()).toContainText('第二段。')
  await expect(page.getByTestId('stop-asking')).toHaveCount(0)
}

test('新会话保留旧会话，可以随时切回去', async ({ page, peruse, mockLlm }) => {
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await askAndWait(page, '第一个问题')

  await page.getByRole('button', { name: '新会话' }).click()

  // 旧的问答留在列表里，当前是一段干净的新会话。
  const list = page.getByTestId('conversation-list')
  await expect(list).toContainText('第一个问题')
  await expect(page.locator('.ask-question')).toHaveCount(0)

  await askAndWait(page, '第二个问题')

  // 新问题是独立的一段会话，不带上一段的问答。
  expect(mockLlm.requests).toHaveLength(2)
  const second = mockLlm.requests[1] as UpstreamRequest
  expect(second.messages.map((message) => message.role)).toEqual(['system', 'user'])
  await expect(list).toContainText('第二个问题')

  await list.getByText('第一个问题').click()
  await expect(page.locator('.ask-question')).toContainText('第一个问题')
  await expect(page.getByTestId('answer')).toHaveCount(1)

  await list.getByText('第二个问题').click()
  await expect(page.locator('.ask-question')).toContainText('第二个问题')
  await expect(page.getByTestId('answer')).toHaveCount(1)
})

test('刷新之后会话和问答都还在', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await askAndWait(page, '记住这一问')

  await page.reload()
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')

  await expect(page.getByTestId('conversation-list')).toContainText('记住这一问')
  await expect(page.locator('.ask-question')).toContainText('记住这一问')
  await expect(page.getByTestId('answer')).toContainText('第二段。')
})

test('可以删除不想要的会话', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await askAndWait(page, '删掉这一问')

  await page.getByTestId('conversation-item').hover()
  await page.getByRole('button', { name: '删除会话' }).click()

  await expect(page.getByTestId('conversation-list')).not.toContainText('删掉这一问')
  await expect(page.locator('.ask-question')).toHaveCount(0)
})

test('只用键盘也能删除会话', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.locator('.view-line').first().click()
  await page.keyboard.press('Control+i')
  await askAndWait(page, '用键盘删掉')

  // 删除按钮平时藏着；键盘一路 Tab 过去时它要出现，并且能被按到。
  await page.getByRole('button', { name: '新会话' }).focus()
  await page.keyboard.press('Tab')
  await expect(page.locator('.ask-history-open')).toBeFocused()
  await page.keyboard.press('Tab')
  // 删除按钮的标签带上会话标题，读屏和这里都分得出删的是哪一段。
  await expect(page.getByRole('button', { name: '删除会话“用键盘删掉”' })).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('conversation-list')).not.toContainText('用键盘删掉')
  await expect(page.locator('.ask-question')).toHaveCount(0)
})
