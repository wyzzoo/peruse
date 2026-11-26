import { defineConfig } from '@playwright/test'

// 端到端测试专用的固定端口，避免和日常使用的 8787 冲突。
const PORT = 48787
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './e2e',
  // 用系统自带的 Edge，省去下载浏览器。
  use: { baseURL: BASE_URL, channel: 'msedge' },
  webServer: {
    // 测的是真实的 peruse 二进制 + 构建产物，所以每次先重新构建。
    command: `cd .. && cargo build && target\\debug\\peruse.exe --port ${PORT} --no-open`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
