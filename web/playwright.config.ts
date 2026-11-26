import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  // 用系统自带的 Edge，省去下载浏览器。
  use: { channel: 'msedge' },
})
