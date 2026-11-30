import { describe, expect, it } from 'vitest'
import { extractCode, needsResendAfterEdit, replacementFor, resolveEdit, selectionLines } from './edit'
import type { Turn } from './request'

const ANSWER = '```rust\nfn main() {}\n```'

/** 一切正常时的情况。 */
const FINE = { failed: false, stopped: false, codeChanged: false, lineCount: 3, lines: null }

function editTurn(edit: Turn['edit']): Turn {
  return {
    question: '改一下',
    focus: null,
    code: null,
    answer: ANSWER,
    mode: 'edit',
    edit,
  }
}

describe('extractCode', () => {
  it('取出回答里第一个 rust 代码块的内容，去掉围栏', () => {
    const answer = '好的，这样改：\n\n```rust\nfn main() {}\n```\n\n这样就可以了。'

    expect(extractCode(answer)).toEqual({ code: 'fn main() {}', closed: true })
  })

  it('围栏没有语言标注也可以', () => {
    expect(extractCode('```\nlet a = 1;\n```')).toEqual({ code: 'let a = 1;', closed: true })
  })

  it('保留代码内部的缩进和空行，只去掉末尾多余的换行', () => {
    const answer = '```rust\nfn main() {\n    let a = 1;\n\n    println!("{a}");\n}\n\n```'

    expect(extractCode(answer)?.code).toBe(
      'fn main() {\n    let a = 1;\n\n    println!("{a}");\n}',
    )
  })

  it('回答用 Windows 换行时，末尾不留下孤立的回车', () => {
    expect(extractCode('```rust\r\nfn main() {}\r\n```')).toEqual({
      code: 'fn main() {}',
      closed: true,
    })
  })

  it('围栏没有闭合时，把开头之后的内容都当作代码，并标记为没有写完', () => {
    expect(extractCode('```rust\nfn main() {\n    println!("hi");\n')).toEqual({
      code: 'fn main() {\n    println!("hi");',
      closed: false,
    })
  })

  it('跳过其他语言的代码块，取 rust 代码块', () => {
    const answer = '```toml\nlibc = "0.2"\n```\n\n```rust\nuse libc::*;\n```'

    expect(extractCode(answer)).toEqual({ code: 'use libc::*;', closed: true })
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

  it('请求出错时不另外给提示：真正的原因已经显示在面板里', () => {
    expect(resolveEdit(ANSWER, { ...FINE, failed: true })).toEqual({
      state: 'unapplied',
      code: 'fn main() {}\n',
      message: null,
    })
  })
})

describe('needsResendAfterEdit', () => {
  it('最近一次改代码没有被应用，或者应用后撤销了，要重新发送代码', () => {
    expect(needsResendAfterEdit([editTurn('undone')])).toBe(true)
    expect(needsResendAfterEdit([editTurn('unapplied')])).toBe(true)
  })

  it('最近一次改代码已经应用，或者没有改过代码时，不必重发', () => {
    expect(needsResendAfterEdit([editTurn('applied')])).toBe(false)
    expect(needsResendAfterEdit([])).toBe(false)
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
