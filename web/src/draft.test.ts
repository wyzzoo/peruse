import { describe, expect, it } from 'vitest'
import { loadDraft, openStorage, saveDraft, type Draft } from './draft'

describe('loadDraft', () => {
  it('没有存过草稿时返回 null', () => {
    const storage = { getItem: () => null }

    expect(loadDraft(storage)).toBeNull()
  })

  it('返回存过的草稿', () => {
    const stored: Draft = { code: 'let a = 1' }
    const storage = { getItem: () => JSON.stringify(stored) }

    expect(loadDraft(storage)).toEqual(stored)
  })

  it('旧版本存过的语言字段被忽略，代码照常读出', () => {
    // 工具以前支持多种语言，草稿里带有 language；现在只支持 Rust。
    const stored = { code: 'let a = 1', language: 'typescript' }
    const storage = { getItem: () => JSON.stringify(stored) }

    expect(loadDraft(storage)).toEqual({ code: 'let a = 1' })
  })

  it('存的内容不是合法 JSON 时返回 null', () => {
    const storage = { getItem: () => '{not json' }

    expect(loadDraft(storage)).toBeNull()
  })

  it('存的内容结构不对时返回 null', () => {
    const storage = { getItem: () => JSON.stringify({ code: 42 }) }

    expect(loadDraft(storage)).toBeNull()
  })

  it('读取存储本身抛异常时返回 null', () => {
    const storage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
    }

    expect(loadDraft(storage)).toBeNull()
  })

  it('没有可用存储时返回 null', () => {
    expect(loadDraft(null)).toBeNull()
  })
})

describe('saveDraft', () => {
  const draft: Draft = { code: 'fn main() {}' }

  function memoryStorage() {
    const entries = new Map<string, string>()
    return {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
    }
  }

  it('保存成功时返回 true，并且能重新读出来', () => {
    const storage = memoryStorage()

    expect(saveDraft(storage, draft)).toBe(true)
    expect(loadDraft(storage)).toEqual(draft)
  })

  it('存储写入失败时返回 false 而不是抛异常', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }

    expect(saveDraft(storage, draft)).toBe(false)
  })

  it('没有可用存储时返回 false', () => {
    expect(saveDraft(null, draft)).toBe(false)
  })
})

describe('openStorage', () => {
  it('浏览器禁用站点存储时返回 null', () => {
    const access = () => {
      throw new DOMException('Access is denied for this document.', 'SecurityError')
    }

    expect(openStorage(access)).toBeNull()
  })

  it('存储可用时原样返回', () => {
    const storage = { getItem: () => null } as unknown as Storage

    expect(openStorage(() => storage)).toBe(storage)
  })
})
