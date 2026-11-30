import { describe, expect, it } from 'vitest'
import {
  extractCode,
  needsSnapshot,
  replacementFor,
  resolveEdit,
  selectionLines,
} from './edit'
import type { Turn } from './request'

const ANSWER = '```rust\nfn main() {}\n```'

/** 一切正常时的情况。 */
const FINE = { failed: false, stopped: false, codeChanged: false, lineCount: 3, lines: null }

function ask(question: string, codeText: string | null): Turn {
  return {
    question,
    focus: null,
    code: codeText === null ? null : { language: 'rust', text: codeText },
    answer: '回答',
    mode: 'ask',
  }
}

function edit(
  question: string,
  answer: string,
  state: Turn['edit'],
  focus: Turn['focus'] = null,
  code: Turn['code'] = null,
) {
  return { question, focus, code, answer, mode: 'edit', edit: state } as Turn
}

describe('extractCode', () => {
  const closed = (code: string) => ({ code, closed: true, ambiguous: false })

  it('取出回答里 rust 代码块的内容，去掉围栏', () => {
    const answer = '好的，这样改：\n\n```rust\nfn main() {}\n```\n\n这样就可以了。'

    expect(extractCode(answer)).toEqual(closed('fn main() {}'))
  })

  it('围栏没有语言标注也可以', () => {
    expect(extractCode('```\nlet a = 1;\n```')).toEqual(closed('let a = 1;'))
  })

  it('标注的大小写和附加选项不影响识别', () => {
    expect(extractCode('```Rust,no_run\nfn main() {}\n```')).toEqual(closed('fn main() {}'))
  })

  it('保留代码内部的缩进和空行，只去掉末尾多余的换行', () => {
    const answer = '```rust\nfn main() {\n    let a = 1;\n\n    println!("{a}");\n}\n\n```'

    expect(extractCode(answer)?.code).toBe(
      'fn main() {\n    let a = 1;\n\n    println!("{a}");\n}',
    )
  })

  it('回答用 Windows 换行时，末尾不留下孤立的回车', () => {
    expect(extractCode('```rust\r\nfn main() {}\r\n```')).toEqual(closed('fn main() {}'))
  })

  it('代码中间出现三个反引号但不在行首时，不会把围栏提前闭合', () => {
    const answer = '```rust\nfn main() {\n    let s = "```";\n}\n```'

    expect(extractCode(answer)).toEqual(closed('fn main() {\n    let s = "```";\n}'))
  })

  it('围栏没有闭合时，把开头之后的内容都当作代码，并标记为没有写完', () => {
    expect(extractCode('```rust\nfn main() {\n    println!("hi");\n')).toEqual({
      code: 'fn main() {\n    println!("hi");',
      closed: false,
      ambiguous: false,
    })
  })

  it('闭合围栏前面有不超过三个空格时也算闭合，空格不进代码', () => {
    expect(extractCode('```rust\nfn main() {}\n   ```\n后面的话。')).toEqual(closed('fn main() {}'))
  })

  it('代码块放在列表项里时，去掉围栏的缩进，代码保持原来的相对缩进', () => {
    const answer = '  ```rust\n  fn main() {\n      println!("hi");\n  }\n  ```\n'

    expect(extractCode(answer)).toEqual(closed('fn main() {\n    println!("hi");\n}'))
  })

  it('闭合围栏前的制表符不算缩进：那一行是代码的一部分', () => {
    const answer = '```rust\nfn a() {}\n\t```\nfn b() {}\n```'

    expect(extractCode(answer)).toEqual(closed('fn a() {}\n\t```\nfn b() {}'))
  })

  it('开头的围栏不在行首时不算代码块，和面板按 Markdown 显示出来的代码块一致', () => {
    expect(extractCode('修改如下：```rust\nfn main() {}\n```')).toBeNull()
  })

  it('开头的围栏前有四个空格或制表符时不算代码块', () => {
    expect(extractCode('    ```rust\n    fn main() {}\n    ```')).toBeNull()
    expect(extractCode('\t```rust\nfn main() {}\n```')).toBeNull()
  })

  it('带缩进的代码块用 Windows 换行时也照样去掉缩进', () => {
    expect(extractCode('  ```rust\r\n  fn main() {}\r\n  ```')).toEqual(closed('fn main() {}'))
  })

  it('跳过其他语言的代码块，取 rust 代码块', () => {
    const answer = '```toml\nlibc = "0.2"\n```\n\n```rust\nuse libc::*;\n```'

    expect(extractCode(answer)).toEqual(closed('use libc::*;'))
  })

  it('回答里有不止一个可用的代码块时，标记为有歧义', () => {
    const answer = '```rust\nfn a() {}\n```\n\n```rust\nfn b() {}\n```'

    expect(extractCode(answer)).toEqual({ code: 'fn a() {}', closed: true, ambiguous: true })
  })

  it('只有其他语言的代码块，或者代码块是空的时，返回 null', () => {
    expect(extractCode('```toml\nlibc = "0.2"\n```')).toBeNull()
    expect(extractCode('```rust\n```')).toBeNull()
    // 只出现了一个开头的围栏：还没有任何代码。
    expect(extractCode('```rust\n')).toBeNull()
  })

  it('回答里没有代码块时返回 null', () => {
    expect(extractCode('抱歉，我不太明白你的意思。')).toBeNull()
  })
})

describe('replacementFor', () => {
  it('替换整份代码时保留文末换行', () => {
    expect(replacementFor(ANSWER, true)).toBe('fn main() {}\n')
  })

  it('替换选中的行时不带换行', () => {
    expect(replacementFor('```rust\n    println!("x");\n```', false)).toBe(
      '    println!("x");',
    )
  })

  it('没有可用的代码块时返回 null', () => {
    expect(replacementFor('我需要更多信息。', true)).toBeNull()
  })
})

describe('resolveEdit', () => {
  it('一切正常时应用修改', () => {
    expect(resolveEdit(ANSWER, FINE)).toEqual({
      state: 'applied',
      code: 'fn main() {}\n',
      message: null,
    })
  })

  it('只替换选中的行时，代码不带换行', () => {
    const outcome = resolveEdit(ANSWER, { ...FINE, lines: { startLine: 2, endLine: 2 } })

    expect(outcome.state).toBe('applied')
    expect(outcome.code).toBe('fn main() {}')
  })

  it('没有代码块时说明没有改动', () => {
    expect(resolveEdit('我需要更多信息。', FINE)).toEqual({
      state: 'no-code',
      code: undefined,
      message: '模型没有返回代码块，代码没有改动。',
    })
  })

  it('回答中途停止时不自动应用', () => {
    expect(resolveEdit(ANSWER, { ...FINE, stopped: true })).toEqual({
      state: 'unapplied',
      code: 'fn main() {}\n',
      message: '回答中途停止，没有自动应用。',
    })
  })

  it('回答没有写完时不自动应用', () => {
    expect(resolveEdit('```rust\nfn main() {\n', FINE)).toEqual({
      state: 'unapplied',
      code: 'fn main() {\n',
      message: '回答没有写完，没有自动应用。',
    })
  })

  it('回答里有不止一个代码块时不自动应用', () => {
    expect(resolveEdit('```rust\nfn a() {}\n```\n```rust\nfn b() {}\n```', FINE)).toEqual({
      state: 'unapplied',
      code: 'fn a() {}\n',
      message: '回答里有不止一个代码块，没有自动应用。',
    })
  })

  it('回答期间代码被改动时不自动应用', () => {
    expect(resolveEdit(ANSWER, { ...FINE, codeChanged: true })).toEqual({
      state: 'unapplied',
      code: 'fn main() {}\n',
      message: '回答期间代码被改动，没有自动应用。',
    })
  })

  it('选中的行已经不存在时不自动应用', () => {
    const outcome = resolveEdit(ANSWER, {
      ...FINE,
      lineCount: 3,
      lines: { startLine: 2, endLine: 5 },
    })

    expect(outcome.state).toBe('unapplied')
    expect(outcome.message).toBe('选中的行已经不存在，没有自动应用。')
  })

  it('请求出错时保留真正的原因，不另外给提示', () => {
    expect(resolveEdit(ANSWER, { ...FINE, failed: true })).toEqual({
      state: 'unapplied',
      code: 'fn main() {}\n',
      message: null,
    })
  })

  it('请求出错时即使还没有收到代码块，也不说“没有返回代码块”', () => {
    expect(resolveEdit('```rust\n', { ...FINE, failed: true })).toEqual({
      state: 'unapplied',
      code: undefined,
      message: null,
    })
  })

  it('中途停止时还没有收到代码，也不说“没有返回代码块”', () => {
    expect(resolveEdit('```rust\n', { ...FINE, stopped: true })).toEqual({
      state: 'unapplied',
      code: undefined,
      message: '回答中途停止，没有自动应用。',
    })
  })
})

describe('needsSnapshot', () => {
  const BASE = 'fn a() {\n    1\n}\n'

  it('会话首轮要带整份代码', () => {
    expect(needsSnapshot([], 'let a = 1')).toBe(true)
  })

  it('代码和最近一次发送的相同，期间也没有应用过修改时不再重复带', () => {
    const history = [
      ask('第一问', BASE),
      ask('追问', null),
      edit('没给代码', '我需要更多信息。', 'no-code'),
    ]

    expect(needsSnapshot(history, BASE)).toBe(false)
  })

  it('读者改过代码时带上', () => {
    expect(needsSnapshot([ask('第一问', BASE), ask('追问', null)], `${BASE}// 改过\n`)).toBe(true)
  })

  it('应用了一次修改之后带上：模型只见过代码块，需要带行号的完整代码', () => {
    const history = [ask('第一问', BASE), edit('重写', '```rust\nfn main() {}\n```', 'applied')]

    expect(needsSnapshot(history, 'fn main() {}\n')).toBe(true)
    // 发过一次之后就不用再发。
    expect(needsSnapshot([...history, ask('追问', 'fn main() {}\n')], 'fn main() {}\n')).toBe(false)
  })

  it('修改被撤销或没有应用时不带：模型从历史里就知道代码没变', () => {
    for (const state of ['undone', 'unapplied'] as const) {
      const history = [ask('第一问', BASE), edit('重写', '```rust\nfn main() {}\n```', state)]

      expect(needsSnapshot(history, BASE)).toBe(false)
    }
  })

  it('修改后提问过、再用面板撤销时会带上：模型最近收到的是改后的代码', () => {
    const history = [
      ask('第一问', BASE),
      edit('重写', '```rust\nfn main() {}\n```', 'undone'),
      ask('追问', 'fn main() {}\n'),
    ]

    expect(needsSnapshot(history, BASE)).toBe(true)
  })

  it('在编辑器里按 Ctrl+Z 撤销时带上：代码回到了上次发送的样子，但那次修改仍记为已应用', () => {
    const snapshot = { language: 'rust', text: BASE }
    const history = [ask('第一问', BASE), edit('重写', '```rust\nfn main() {}\n```', 'applied')]

    expect(needsSnapshot(history, BASE)).toBe(true)
    // 会话第一轮就是改代码时，快照和修改在同一轮。
    expect(needsSnapshot([edit('重写', '```rust\nfn main() {}\n```', 'applied', null, snapshot)], BASE)).toBe(
      true,
    )
  })
})

describe('selectionLines', () => {
  it('选中了几行就是这几行', () => {
    expect(selectionLines({ kind: 'selection', startLine: 2, endLine: 5 })).toEqual({
      startLine: 2,
      endLine: 5,
    })
  })

  it('只是光标、或者没有焦点时是整份代码', () => {
    expect(selectionLines({ kind: 'line', line: 3 })).toBeNull()
    expect(selectionLines(null)).toBeNull()
  })
})
