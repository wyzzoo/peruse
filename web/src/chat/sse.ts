/** 一条 SSE 消息：同一帧里的多行 `data:` 已用换行拼好。 */
export interface SseMessage {
  data: string
}

/** 按行解析 `text/event-stream`：帧以空行分隔，一行 `data:` 是一帧的一行数据。 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseMessage> {
  const reader = body.getReader()
  // stream: true 让被切在数据块中间的多字节字符等到下一块到齐后再解码。
  const decoder = new TextDecoder()
  let pending = ''
  let dataLines: string[] = []

  // 处理一行；遇到空行说明一帧结束，返回拼好的消息。CR LF 的行尾在这里统一去掉。
  const consumeLine = (line: string): SseMessage | null => {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line
    if (trimmed === '') {
      const message = dataLines.length > 0 ? { data: dataLines.join('\n') } : null
      dataLines = []
      return message
    }
    if (trimmed.startsWith('data:')) {
      dataLines.push(trimmed.slice(5).replace(/^ /, ''))
    }
    return null
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      for (let newline = pending.indexOf('\n'); newline !== -1; ) {
        const message = consumeLine(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        if (message) yield message
        newline = pending.indexOf('\n')
      }
    }
    // 流结束时，没有换行结尾的最后一行、没被空行收尾的最后一帧也要给出。
    if (pending !== '') consumeLine(pending)
    if (dataLines.length > 0) yield { data: dataLines.join('\n') }
  } finally {
    reader.releaseLock()
  }
}
