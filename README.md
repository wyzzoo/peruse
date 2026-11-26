# peruse

粘贴一段代码，选中或把光标停在关心的位置，让 AI 带你读。本地运行，在浏览器里打开。

## 运行

前置：Rust 1.88+（依赖的 `icu_*` 要求，edition 2024）、Node 22.12+（vitest 5 不支持 Node 20）；端到端测试用系统自带的 Edge。

```bash
cd web && npm install && npm run build   # 前端构建到 web/dist
cd .. && cargo run                       # 在仓库根目录启动，自动打开浏览器
```

可选参数：`--port <端口>`、`--no-open`（不自动打开浏览器）。

## 测试

```bash
cargo test              # Rust 单元测试
cd web && npm test      # 前端单元测试
cd web && npm run e2e   # 端到端：重新构建前后端，用系统 Edge 跑真实的 peruse 二进制
```
