import { expect, test } from './peruse'

// 带自定义宏和 pub 函数：宏展开看得出 m!() 变成了什么，LLVM IR 里能看到导出的函数。
const CODE = 'macro_rules! m { () => { pub fn f() {} } }\nm!();\npub fn g() -> i32 { 7 }\n'

test.beforeEach(async ({ page }) => {
  await page.addInitScript((code) => {
    localStorage.setItem('peruse.draft', JSON.stringify({ code }))
  }, CODE)
})

test('编译器视图：切换五个文本视图，看到各自的输出', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()

  const panel = page.getByTestId('views-panel')
  await expect(panel).toBeVisible()
  // 默认是宏展开：m!() 展开成了 pub fn f() {}。
  await expect(page.getByTestId('view-output')).toContainText('pub fn f() {}')
  await expect(page.getByTestId('view-output')).toContainText('pub fn g() -> i32')

  // HIR：还是源码形状，但能看到脱糖后的样子。
  await page.getByRole('tab', { name: 'HIR' }).click()
  await expect(page.getByTestId('view-output')).toContainText('fn g')

  // AST：调试树，根结点是 Crate。
  await page.getByRole('tab', { name: 'AST' }).click()
  await expect(page.getByTestId('view-output')).toContainText('Crate {')

  // MIR：有基本块编号。
  await page.getByRole('tab', { name: 'MIR' }).click()
  await expect(page.getByTestId('view-output')).toContainText('bb0')

  // LLVM IR：导出的函数有 define；符号名是修饰过的，g 返回 i32。
  await page.getByRole('tab', { name: 'LLVM IR' }).click()
  await expect(page.getByTestId('view-output')).toContainText('define i32')
})

test('编译器视图：编译错误原样展示', async ({ page, peruse }) => {
  await page.addInitScript(() => {
    localStorage.setItem('peruse.draft', JSON.stringify({ code: 'pub fn g( {' }))
  })
  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()

  await expect(page.getByTestId('views-error-note')).toBeVisible()
  await expect(page.getByTestId('view-output')).toContainText('error')
  // 错误里带着行号，读者才知道改哪里。
  await expect(page.getByTestId('view-output')).toContainText('input.rs:1')
})

test('编译器视图：改了代码后自动重新编译，也可以手动刷新', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()
  await expect(page.getByTestId('view-output')).toContainText('pub fn f() {}')

  // 面板开着，回编辑器在第 3 行行尾追加一段注释。点在编辑器左侧，避开面板。
  await page.locator('.view-lines').click({ position: { x: 60, y: 55 } })
  await page.keyboard.press('End')
  await page.keyboard.type(' // eight')

  // 防抖之后输出自己更新。
  await expect(page.getByTestId('view-output')).toContainText('// eight')

  // 手动刷新仍然可用。
  await page.getByRole('button', { name: '刷新' }).click()
  await expect(page.getByTestId('view-output')).toContainText('// eight')
})

test('编译器视图：编译中把代码改回原样，视图不卡在“编译中”', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()
  // LLVM IR 编译最慢，给“编译中改回去”留出时间窗口。
  await page.getByRole('tab', { name: 'LLVM IR' }).click()
  await expect(page.getByTestId('view-output')).toContainText('define')

  // 行尾追加注释触发重新编译；等“编译中”出现，再用退格精确还原到缓存版本。
  await page.locator('.view-lines').click({ position: { x: 60, y: 55 } })
  await page.keyboard.press('End')
  await page.keyboard.type(' // x')
  await expect(page.getByTestId('views-busy')).toBeVisible()
  for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace')

  // 缓存命中：编译中消失，输出还在（而不是永远卡住、刷新也点不了）。
  await expect(page.getByTestId('views-busy')).toHaveCount(0)
  await expect(page.getByTestId('view-output')).toContainText('define')
})

test('编译器视图：和问 AI 面板互斥，打开一个收起另一个', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()
  await expect(page.getByTestId('views-panel')).toBeVisible()

  await page.getByRole('button', { name: /问 AI/ }).click()

  // 两个面板位置完全相同，同时开只会互相盖住；互斥更可预测。
  await expect(page.getByTestId('views-panel')).toHaveCount(0)
  await expect(page.getByTestId('ask-panel')).toBeVisible()

  await page.getByRole('button', { name: '编译器视图' }).click()
  await expect(page.getByTestId('ask-panel')).toHaveCount(0)
  await expect(page.getByTestId('views-panel')).toBeVisible()
})

test('编译器视图：一次编译只发一次请求', async ({ page, peruse }) => {
  // 依赖数组写错时（effect 依赖自己写的 state），每次编译会先发一个
  // 被丢弃的请求、300ms 后再发一个生效的。数一数就知道。
  let rustcRequests = 0
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/rustc')) {
      rustcRequests += 1
    }
  })

  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()
  await expect(page.getByTestId('view-output')).toContainText('pub fn f() {}')
  // 给可能晚到的重复请求留出时间，再确认没有第二个。
  await page.waitForTimeout(1000)

  expect(rustcRequests).toBe(1)
})

test('编译器视图：Esc 收起面板', async ({ page, peruse }) => {
  await page.goto(peruse.url)
  await page.getByRole('button', { name: '编译器视图' }).click()
  await expect(page.getByTestId('views-panel')).toBeVisible()

  await page.keyboard.press('Escape')

  await expect(page.getByTestId('views-panel')).toHaveCount(0)
})
