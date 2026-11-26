import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test as base } from '@playwright/test'

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const PERUSE_EXE = join(REPO_ROOT, 'target', 'debug', process.platform === 'win32' ? 'peruse.exe' : 'peruse')

/** mock 上游收到的请求（OpenAI 兼容格式）。 */
export interface UpstreamRequest {
  model: string
  stream: boolean
  messages: { role: string; content: string }[]
}

export interface MockLlm {
  baseUrl: string
  /** 收到的请求体，按到达顺序。 */
  requests: unknown[]
  /** 回答还没发完就被对端断开的连接数：读者点“停止”后应该加一。 */
  aborted: number
  /**
   * 决定一次请求的响应：200 时 chunks 是逐块发出的 SSE 文本，否则是错误正文。
   * holdOpen 表示发完之后不结束响应，模拟上游一直不出字（比如模型在思考）。
   */
  respond: (request: unknown) => { status: number; chunks: string[]; holdOpen?: boolean }
}

export interface RunningPeruse {
  /** 带令牌的启动地址，测试里直接 goto。 */
  url: string
  stop: () => void
}

/** 每块之间隔开足够长，测试才能断言“第一段已经出现、第二段还没到”。 */
export const CHUNK_GAP_MS = 500

export function sse(data: string): string {
  return `data: ${data}\n\n`
}

export function textDelta(text: string): string {
  return sse(JSON.stringify({ choices: [{ delta: { content: text } }] }))
}

export const STREAM_END = sse('[DONE]')

const DEFAULT_ANSWER = [textDelta('这是回答的第一段。'), textDelta('第二段。'), STREAM_END]

async function startPeruse(configPath: string): Promise<RunningPeruse> {
  const child = spawn(PERUSE_EXE, ['--port', '0', '--no-open', '--config', configPath], {
    cwd: REPO_ROOT,
    // 开发机上若设了代理，不要让 peruse 访问本机假上游时也绕道代理。
    env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
  })
  const url = await startedUrl(child)
  return { url, stop: () => child.kill() }
}

/** 等进程在标准输出里打印带令牌的启动地址。 */
function startedUrl(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => {
      reject(new Error(`peruse 没有在时限内启动，输出：\n${output}`))
    }, 15_000)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      output += chunk
      const match = /peruse 已启动：(\S+)/.exec(output)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`peruse 提前退出（${code}），输出：\n${output}`))
    })
  })
}

function writeConfig(dir: string, llm: Pick<MockLlm, 'baseUrl'>): string {
  const configPath = join(dir, 'config.toml')
  writeFileSync(
    configPath,
    [
      '[llm]',
      `base_url = "${llm.baseUrl}"`,
      'api_key = "test-key"',
      'model = "test-model"',
      '',
    ].join('\n'),
  )
  return configPath
}

export const test = base.extend<{
  mockLlm: MockLlm
  /** 已指向 mock 上游的 peruse。 */
  peruse: RunningPeruse
  /** 配置文件不存在，模拟还没有配置模型。 */
  unconfiguredPeruse: RunningPeruse
}>({
  // 每个用例一个独立的 mock，用例里改 respond 不会串到别的用例。
  mockLlm: [
    async ({}, use) => {
      const llm: MockLlm = {
        baseUrl: '',
        requests: [],
        aborted: 0,
        respond: () => ({ status: 200, chunks: DEFAULT_ANSWER }),
      }
      const server = createServer((request, response) => {
        response.on('close', () => {
          if (!response.writableEnded) llm.aborted += 1
        })
        let raw = ''
        request.setEncoding('utf8')
        request.on('data', (chunk: string) => {
          raw += chunk
        })
        request.on('end', () => {
          const body: unknown = raw === '' ? null : JSON.parse(raw)
          llm.requests.push(body)
          const { status, chunks, holdOpen = false } = llm.respond(body)
          response.writeHead(status, {
            'Content-Type': status === 200 ? 'text/event-stream' : 'application/json',
          })
          if (status !== 200) {
            response.end(chunks.join(''))
            return
          }
          // 对端中途断开后连接已销毁，后续的块直接丢弃，不再往里写。
          chunks.forEach((chunk, index) => {
            setTimeout(() => {
              if (!response.destroyed) response.write(chunk)
            }, index * CHUNK_GAP_MS)
          })
          if (!holdOpen) {
            setTimeout(() => {
              if (!response.destroyed) response.end()
            }, chunks.length * CHUNK_GAP_MS)
          }
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as AddressInfo
      llm.baseUrl = `http://127.0.0.1:${port}/v1`
      await use(llm)
      // holdOpen 的响应不会自己结束，收尾时主动断掉，免得 server.close 一直等。
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
    { scope: 'test' },
  ],
  peruse: [
    async ({ mockLlm }, use) => {
      const dir = mkdtempSync(join(tmpdir(), 'peruse-e2e-'))
      const running = await startPeruse(writeConfig(dir, mockLlm))
      await use(running)
      running.stop()
      rmSync(dir, { recursive: true, force: true })
    },
    { scope: 'test' },
  ],
  unconfiguredPeruse: [
    async ({}, use) => {
      const running = await startPeruse(join(tmpdir(), 'peruse-e2e-no-such-config', 'config.toml'))
      await use(running)
      running.stop()
    },
    { scope: 'test' },
  ],
})

export { expect } from '@playwright/test'
