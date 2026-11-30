import { describe, expect, it } from 'vitest'
import { extractCode, selectionLines } from './edit'

describe('extractCode', () => {
  it('取出回答里第一个代码块的内容，去掉围栏', () => {
    const answer = '好的，这样改：\n\n```rust\nfn main() {}\n```\n\n这样就可以了。'

    expect(extractCode(answer)).toBe('fn main() {}')
  })

  it('围栏没有语言标注也可以', () => {
    expect(extractCode('```\nlet a = 1;\n```')).toBe('let a = 1;')
  })

  it('保留代码内部的缩进和空行，只去掉末尾多余的换行', () => {
    const answer = '```rust\nfn main() {\n    let a = 1;\n\n    println!("{a}");\n}\n\n```'

    expect(extractCode(answer)).toBe(
      'fn main() {\n    let a = 1;\n\n    println!("{a}");\n}',
    )
  })

  it('围栏没有闭合时，把开头之后的内容都当作代码', () => {
    expect(extractCode('```rust\nfn main() {\n    println!("hi");\n')).toBe(
      'fn main() {\n    println!("hi");',
    )
  })

  it('回答里没有代码块时返回 null', () => {
    expect(extractCode('抱歉，我不太明白你的意思。')).toBeNull()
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
