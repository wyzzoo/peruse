import * as monaco from 'monaco-editor'

// 全项目只在这里 import 'monaco-editor'，其他模块写 `import monaco from './monaco'`。
// Monaco 0.58 自己用 `new URL(..., import.meta.url)` 加载 worker，Vite 会自动打包，
// 不需要再配 MonacoEnvironment。
export default monaco
