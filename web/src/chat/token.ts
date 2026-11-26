const TOKEN_KEY = 'peruse.token'
// peruse 启动时生成的是 32 位十六进制令牌。
const LAUNCH_HASH = /^#t=([0-9a-f]{32})$/

/** 从启动地址的 `#t=` 片段里取出令牌；不是这个形状时返回 null。 */
export function takeLaunchToken(hash: string): string | null {
  const match = LAUNCH_HASH.exec(hash)
  return match ? match[1] : null
}

/**
 * 把启动地址里的令牌交给本次会话：存进存储（刷新后还能用），并把片段从地址栏抹掉，
 * 免得被复制分享出去。返回令牌；地址里没有令牌时返回 null。
 */
export function captureLaunchToken(
  page: { hash: string; pathname: string; search: string },
  storage: Pick<Storage, 'setItem'> | null,
  replaceUrl: (url: string) => void,
): string | null {
  const token = takeLaunchToken(page.hash)
  if (token === null) return null
  try {
    storage?.setItem(TOKEN_KEY, token)
  } catch {
    // 存不下也没关系：本次会话仍然可用，只是刷新后要重新从启动地址打开。
  }
  replaceUrl(page.pathname + page.search)
  return token
}

/** 读取之前捕获的令牌（同一标签页刷新后仍然有效）。 */
export function loadToken(storage: Pick<Storage, 'getItem'> | null): string | null {
  if (!storage) return null
  try {
    return storage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

let sessionToken: string | null = null

/** 页面加载时调用一次：先从地址里接下令牌，接不到（比如刷新后）就用上次存下的。 */
export function adoptToken(
  page: { hash: string; pathname: string; search: string },
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  replaceUrl: (url: string) => void,
): string | null {
  sessionToken = captureLaunchToken(page, storage, replaceUrl) ?? loadToken(storage)
  return sessionToken
}

/** 本次会话调用 peruse 接口用的令牌；没有时为 null。 */
export function currentToken(): string | null {
  return sessionToken
}
