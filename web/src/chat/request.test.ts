import { describe, expect, it } from 'vitest'
import { focusFromSelection, needsSnapshot, type Turn } from './request'

function answeredTurn(question: string, codeText: string | null): Turn {
  return {
    question,
    focus: null,
    code: codeText === null ? null : { language: 'rust', text: codeText },
    answer: '回答',
    mode: 'ask',
  }
}

describe('needsSnapshot', () => {
  it('会话首轮要带整份代码', () => {
    expect(needsSnapshot([], 'let a = 1')).toBe(true)
  })

  it('代码自上次发出后没有改动时不再重复带', () => {
    const history = [answeredTurn('第一问', 'let a = 1'), answeredTurn('追问', null)]

    expect(needsSnapshot(history, 'let a = 1')).toBe(false)
  })

  it('代码在追问之后有改动时重新带一次', () => {
    const history = [answeredTurn('第一问', 'let a = 1'), answeredTurn('追问', null)]

    expect(needsSnapshot(history, 'let a = 2')).toBe(true)
  })
})

describe('focusFromSelection', () => {
  it('有选区时是选中的整行', () => {
    const selection = { startLineNumber: 12, endLineNumber: 18, startColumn: 5, endColumn: 2 }

    expect(focusFromSelection(selection)).toEqual({ kind: 'selection', startLine: 12, endLine: 18 })
  })

  it('没有选区时是光标所在行', () => {
    const cursor = { startLineNumber: 3, endLineNumber: 3, startColumn: 7, endColumn: 7 }

    expect(focusFromSelection(cursor)).toEqual({ kind: 'line', line: 3 })
  })

  it('编辑器还没有位置信息时没有焦点', () => {
    expect(focusFromSelection(null)).toBeNull()
  })
})
