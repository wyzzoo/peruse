import { parseSseStream, type SseMessage } from './sse'

/** 界面关心的流式回答事件。 */
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'error'; message: string }
  | { type: 'done' }

/** 带着给用户看的说明的错误，界面直接展示 message。 */
export class ChatError extends Error {}

/** 把一条上游 SSE 消息翻译成界面事件；没有内容的消息返回 null。 */
export function toChatEvent(message: SseMessage): ChatEvent | null {
  if (message.data === '[DONE]') return { type: 'done' }
  const chunk = asRecord(parseJson(message.data))
  const failure = asRecord(chunk?.error)?.message
  if (typeof failure === 'string') return { type: 'error', message: failure }
  const choices = chunk?.choices
  const first = Array.isArray(choices) ? asRecord(choices[0]) : null
  const delta = asRecord(first?.delta)
  const text = delta?.content
  if (typeof text === 'string' && text !== '') return { type: 'text', text }
  const reasoning = delta?.reasoning_content
  if (typeof reasoning === 'string' && reasoning !== '') {
    return { type: 'reasoning', text: reasoning }
  }
  return null
}

/** 请求被拒时尽量取出服务商给的 message；正文不是 JSON 就原样返回。 */
export async function describeFailure(response: Response): Promise<string> {
  const text = (await response.text()).trim()
  const message = asRecord(asRecord(parseJson(text))?.error)?.message
  if (typeof message === 'string') return message
  return text || `请求失败（HTTP ${response.status}）`
}

export interface ChatEndpoint {
  url: string
  /** peruse 启动时下发；没有它服务端会拒绝请求。 */
  token: string | null
}

/** 发起一轮提问，把回答以事件形式交给 onEvent；失败时抛出 ChatError。 */
export async function streamChat(
  endpoint: ChatEndpoint,
  body: unknown,
  signal: AbortSignal,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  if (!endpoint.token) {
    throw new ChatError('缺少访问令牌：请从 peruse 启动时打印的地址打开页面。')
  }
  const response = await fetch(endpoint.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${endpoint.token}` },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) throw new ChatError(await describeFailure(response))
  if (!response.body) throw new ChatError('模型服务没有返回内容。')
  for await (const message of parseSseStream(response.body)) {
    const event = toChatEvent(message)
    if (event?.type === 'error') throw new ChatError(event.message)
    if (event) onEvent(event)
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}
