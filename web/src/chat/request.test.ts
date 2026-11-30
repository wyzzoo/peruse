import { describe, expect, it } from 'vitest'
import { focusFromSelection } from './request'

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
