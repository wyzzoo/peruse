import { describe, expect, it } from 'vitest'
import { describeFailure, toChatEvent } from './chat'

describe('toChatEvent', () => {
  it('[DONE] 结束符变成 done 事件', () => {
    expect(toChatEvent({ data: '[DONE]' })).toEqual({ type: 'done' })
  })

  it('正文增量变成 text 事件', () => {
    const data = JSON.stringify({ choices: [{ delta: { content: '你好' } }] })

    expect(toChatEvent({ data })).toEqual({ type: 'text', text: '你好' })
  })

  it('思考过程增量变成 reasoning 事件', () => {
    const data = JSON.stringify({ choices: [{ delta: { reasoning_content: '先想想' } }] })

    expect(toChatEvent({ data })).toEqual({ type: 'reasoning', text: '先想想' })
  })

  it('只有角色、没有内容的开头块不产生事件', () => {
    const data = JSON.stringify({ choices: [{ delta: { role: 'assistant' }, finish_reason: null }] })

    expect(toChatEvent({ data })).toBeNull()
  })

  it('流中途的上游错误变成 error 事件', () => {
    const data = JSON.stringify({ error: { code: '1302', message: '并发超限' } })

    expect(toChatEvent({ data })).toEqual({ type: 'error', message: '并发超限' })
  })
})

describe('describeFailure', () => {
  it('从 OpenAI 风格的错误 JSON 里取出 message', async () => {
    const response = new Response('{"error":{"code":"1113","message":"余额不足"}}', { status: 401 })

    expect(await describeFailure(response)).toBe('余额不足')
  })

  it('正文不是 JSON 时原样返回', async () => {
    const response = new Response('upstream connect error', { status: 502 })

    expect(await describeFailure(response)).toBe('upstream connect error')
  })
})
