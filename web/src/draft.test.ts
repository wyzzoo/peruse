import { describe, expect, it } from 'vitest'
import { loadDraft, saveDraft, type Draft } from './draft'

describe('loadDraft', () => {
  it('没有存过草稿时返回 null', () => {
    const storage = { getItem: () => null }

    expect(loadDraft(storage)).toBeNull()
  })

  it('返回存过的草稿', () => {
    const stored: Draft = { code: 'let a = 1', language: 'typescript' }
    const storage = { getItem: () => JSON.stringify(stored) }

    expect(loadDraft(storage)).toEqual(stored)
  })

  it('存的内容不是合法 JSON 时返回 null', () => {
    const storage = { getItem: () => '{not json' }

    expect(loadDraft(storage)).toBeNull()
  })

  it('存的内容结构不对时返回 null', () => {
    const storage = { getItem: () => JSON.stringify({ code: 'let a = 1' }) }

    expect(loadDraft(storage)).toBeNull()
  })
})

describe('saveDraft', () => {
  it('保存后能重新读出来', () => {
    const entries = new Map<string, string>()
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    }
    const draft: Draft = { code: 'fn main() {}', language: 'rust' }

    saveDraft(storage, draft)

    expect(loadDraft(storage)).toEqual(draft)
  })

  it('存储写入失败时不抛异常', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }

    expect(() => saveDraft(storage, { code: '', language: 'plaintext' })).not.toThrow()
  })
})
