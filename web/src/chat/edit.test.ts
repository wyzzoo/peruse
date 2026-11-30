import { describe, expect, it } from 'vitest'
import {
  codeKnownToModel,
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

function edit(question: string, answer: string, state: Turn['edit'], focus: Turn['focus'] = null) {
  return { question, focus, code: null, answer, mode: 'edit', edit: state } as Turn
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

describe('模型认为的当前代码', () => {
  const BASE = 'fn a() {\n    1\n}\nfn b() {\n    2\n}\n'

  it('是最近一次发给模型的代码', () => {
    expect(codeKnownToModel([ask('看看', BASE), ask('追问', null)])).toBe(BASE)
  })

  it('整份替换被应用后，是替换后的代码', () => {
    const history = [ask('看看', BASE), edit('重写', '```rust\nfn main() {}\n```', 'applied')]

    expect(codeKnownToModel(history)).toBe('fn main() {}\n')
  })

  it('只替换选中的行被应用后，是替换后的代码', () => {
    const history = [
      ask('看看', BASE),
      edit('改第 2 行', '```rust\n    99\n```', 'applied', {
        kind: 'selection',
        startLine: 2,
        endLine: 2,
      }),
    ]

    expect(codeKnownToModel(history)).toBe('fn a() {\n    99\n}\nfn b() {\n    2\n}\n')
  })

  it('改代码被撤销、没有应用、或者没有代码时，模型认为的代码不变', () => {
    for (const state of ['undone', 'unapplied', 'no-code'] as const) {
      const history = [ask('看看', BASE), edit('重写', '```rust\nfn main() {}\n```', state)]

      expect(codeKnownToModel(history)).toBe(BASE)
    }
  })

  it('还没发过代码时是 undefined', () => {
    expect(codeKnownToModel([ask('看看', null)])).toBeUndefined()
  })
})

describe('needsSnapshot', () => {
  it('会话首轮要带整份代码', () => {
    expect(needsSnapshot([], 'let a = 1')).toBe(true)
  })

  it('代码和模型认为的一致时不再重复带', () => {
    expect(needsSnapshot([ask('第一问', 'let a = 1'), ask('追问', null)], 'let a = 1')).toBe(false)
  })

  it('代码和模型认为的不一致时带上：读者改过，或者把一次修改撤销了回去', () => {
    const history = [ask('第一问', 'let a = 1'), edit('改成 2', '```rust\nlet a = 2;\n```', 'applied')]

    expect(needsSnapshot(history, 'let a = 2;\n')).toBe(false)
    // 读者用 Ctrl+Z 撤销：代码回到了上次发送时的样子，但模型以为已经是改过的。
    expect(needsSnapshot(history, 'let a = 1')).toBe(true)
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
