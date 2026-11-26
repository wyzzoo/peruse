import { describe, expect, it } from 'vitest'
import { parseSseStream, type SseMessage } from './sse'

const encoder = new TextEncoder()

function streamOf(...chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

async function collect(body: ReadableStream<Uint8Array>): Promise<SseMessage[]> {
  const messages: SseMessage[] = []
  for await (const message of parseSseStream(body)) messages.push(message)
  return messages
}

describe('parseSseStream', () => {
  it('把一帧里的 data 作为一条消息给出', async () => {
    const body = streamOf(encoder.encode('data: hello\n\n'))

    expect(await collect(body)).toEqual([{ data: 'hello' }])
  })

  it('一帧被切在两个数据块里（甚至切在多字节字符中间）也能拼回来', async () => {
    const bytes = encoder.encode('data: 你好\n\n')
    const body = streamOf(bytes.slice(0, 7), bytes.slice(7))

    expect(await collect(body)).toEqual([{ data: '你好' }])
  })

  it('一个数据块里有多帧时逐条给出', async () => {
    const body = streamOf(encoder.encode('data: a\n\ndata: b\n\n'))

    expect(await collect(body)).toEqual([{ data: 'a' }, { data: 'b' }])
  })

  it('同一帧的多行 data 用换行拼接，注释行被忽略', async () => {
    const body = streamOf(encoder.encode(': keep-alive\ndata: {\ndata: }\n\n'))

    expect(await collect(body)).toEqual([{ data: '{\n}' }])
  })

  it('CR LF 换行（包括 CR 和 LF 分属两个数据块）也能识别', async () => {
    const body = streamOf(encoder.encode('data: a\r'), encoder.encode('\n\r\n'))

    expect(await collect(body)).toEqual([{ data: 'a' }])
  })

  it('流结束时没有空行收尾的最后一帧也会给出', async () => {
    const body = streamOf(encoder.encode('data: a\n\ndata: b'))

    expect(await collect(body)).toEqual([{ data: 'a' }, { data: 'b' }])
  })
})
