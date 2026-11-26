/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Monaco 自带的语言 worker 体积很大（ts.worker 约 7MB），本地工具不关心首屏体积。
    chunkSizeWarningLimit: 8000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
