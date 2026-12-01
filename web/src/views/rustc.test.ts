import { afterEach, describe, expect, it, vi } from 'vitest'
import { RustcError, VIEWS, fetchView, type ViewName } from './rustc'

/** 给 fetch 打桩：按序返回预设响应。 */
function stubFetch(responses: { status: number; body: string }[]) {
  const fetchMock = vi.fn()
  for (const response of responses) {
    fetchMock.mockImplementationOnce(async () =>
      new Response(response.body, { status: response.status }),
    )
  }
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VIEWS', () => {
  it('五个视图按固定顺序排列，名字和服务端一致', () => {
    expect(VIEWS.map((view) => view.name)).toEqual<ViewName[]>([
      'expanded',
      'hir',
      'ast',
      'mir',
      'llvm-ir',
    ])
    // 每个都有给读者看的中文标签。
    for (const view of VIEWS) expect(view.label).not.toBe('')
  })
})

describe('fetchView', () => {
  it('把代码和视图发给 /api/rustc，取回输出', async () => {
    const fetchMock = stubFetch([
      { status: 200, body: JSON.stringify({ output: 'pub fn f() {}', ok: true }) },
    ])

    const outcome = await fetchView('fn g() {}', 'expanded', 'the-token')

    expect(outcome).toEqual({ output: 'pub fn f() {}', ok: true })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/rustc')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer the-token')
    expect(JSON.parse(init.body as string)).toEqual({ code: 'fn g() {}', view: 'expanded' })
  })

  it('编译错误也走成功路径：output 是错误原文，ok 是 false', async () => {
    stubFetch([{ status: 200, body: JSON.stringify({ output: 'error[E0308]: ...', ok: false }) }])

    await expect(fetchView('broken', 'mir', 'the-token')).resolves.toEqual({
      output: 'error[E0308]: ...',
      ok: false,
    })
  })

  it('服务端拒绝时抛出带原因的错误', async () => {
    stubFetch([
      {
        status: 500,
        body: JSON.stringify({ error: { message: '找不到 rustc：请确认已安装。' } }),
      },
    ])

    const error: unknown = await fetchView('fn g() {}', 'hir', 'the-token').catch(
      (failure: unknown) => failure,
    )

    expect(error).toBeInstanceOf(RustcError)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('找不到 rustc')
  })

  it('没有令牌时直接抛错，不发请求', async () => {
    const fetchMock = stubFetch([])

    await expect(fetchView('fn g() {}', 'mir', null)).rejects.toThrow('缺少访问令牌')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
