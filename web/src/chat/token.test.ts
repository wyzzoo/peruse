import { describe, expect, it, vi } from 'vitest'
import { adoptToken, captureLaunchToken, currentToken, loadToken, takeLaunchToken } from './token'

const TOKEN = 'a'.repeat(32)

function memoryStorage() {
  const entries = new Map<string, string>()
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  }
}

describe('takeLaunchToken', () => {
  it('从启动地址的片段里取出令牌', () => {
    expect(takeLaunchToken(`#t=${TOKEN}`)).toBe(TOKEN)
  })

  it('片段不是令牌的形状时返回 null', () => {
    expect(takeLaunchToken('')).toBeNull()
    expect(takeLaunchToken('#section')).toBeNull()
    expect(takeLaunchToken('#t=tooshort')).toBeNull()
  })
})

describe('captureLaunchToken', () => {
  it('把令牌存起来，并把片段从地址栏抹掉', () => {
    const storage = memoryStorage()
    const replaceUrl = vi.fn()

    const captured = captureLaunchToken(
      { hash: `#t=${TOKEN}`, pathname: '/', search: '?x=1' },
      storage,
      replaceUrl,
    )

    expect(captured).toBe(TOKEN)
    expect(storage.getItem('peruse.token')).toBe(TOKEN)
    expect(replaceUrl).toHaveBeenCalledExactlyOnceWith('/?x=1')
  })

  it('地址里没有令牌时什么都不做', () => {
    const setItem = vi.fn()
    const replaceUrl = vi.fn()

    const captured = captureLaunchToken({ hash: '', pathname: '/', search: '' }, { setItem }, replaceUrl)

    expect(captured).toBeNull()
    expect(setItem).not.toHaveBeenCalled()
    expect(replaceUrl).not.toHaveBeenCalled()
  })

  it('没有可用存储时仍然把令牌交给本次会话', () => {
    const captured = captureLaunchToken({ hash: `#t=${TOKEN}`, pathname: '/', search: '' }, null, vi.fn())

    expect(captured).toBe(TOKEN)
  })
})

describe('loadToken', () => {
  it('读出之前捕获的令牌', () => {
    const storage = memoryStorage()
    storage.setItem('peruse.token', TOKEN)

    expect(loadToken(storage)).toBe(TOKEN)
  })

  it('没有可用存储或没存过时返回 null', () => {
    expect(loadToken(null)).toBeNull()
    expect(loadToken(memoryStorage())).toBeNull()
  })
})

describe('adoptToken', () => {
  it('页面加载时先从地址里接下令牌，之后提问都用它', () => {
    const replaceUrl = vi.fn()

    expect(adoptToken({ hash: `#t=${TOKEN}`, pathname: '/', search: '' }, memoryStorage(), replaceUrl)).toBe(TOKEN)
    expect(currentToken()).toBe(TOKEN)
  })

  it('地址里没有令牌时（比如刷新后）退回用上次存下的', () => {
    const storage = memoryStorage()
    storage.setItem('peruse.token', TOKEN)

    expect(adoptToken({ hash: '', pathname: '/', search: '' }, storage, vi.fn())).toBe(TOKEN)
    expect(currentToken()).toBe(TOKEN)
  })
})
