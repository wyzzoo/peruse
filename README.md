# peruse

帮你学 Rust 的本地工具。把一段 Rust 代码贴进来，选中或把光标停在关心的位置，让 AI 带你读。在浏览器里打开。

## 运行

前置：Rust 1.88+（依赖的 `icu_*` 要求，edition 2024）、Node 22.12+（vitest 5 不支持 Node 20）；端到端测试用系统自带的 Edge。

```bash
cd web && npm install && npm run build   # 前端构建到 web/dist
cd .. && cargo run                       # 在仓库根目录启动，自动打开浏览器
```

可选参数：`--port <端口>`、`--no-open`（不自动打开浏览器）、`--config <配置文件路径>`。

## 用法

把 Rust 代码贴进编辑器（只支持 Rust）。选中一段代码，或者把光标停在想知道的那一行，按 `Ctrl+I` 呼出 AI 面板直接提问。面板开着时换一处再按 `Ctrl+I`，焦点就换成新位置；按 `Esc` 收起。

面板顶部的卡片写明这一问会带上什么：位置，以及是否附带整份代码。首轮会带，之后追问不再重复发；代码改过才会再发一次。回答可以中途停止，已经到的内容会保留。

一段连续的问答就是一个会话，列在面板左侧。想另起一个问题就点“新会话”：之前的会话留在列表里，随时可以点回去接着问，新问题不会带上旧会话的问答。会话和草稿一样存在浏览器里，刷新后还在；鼠标移到某段会话上点 ✕ 可以删除。最多保留 100 段，超出后最早的那段会被丢掉。

## 配置模型

AI 问答需要一个 OpenAI 兼容接口的 key，写在 `peruse/config.toml` 里（Windows 在 `%APPDATA%` 下，Linux 在 `~/.config` 下，macOS 在 `~/Library/Application Support` 下）：

```toml
[llm]
base_url = "https://open.bigmodel.cn/api/paas/v4"  # 可省略，这是默认值
api_key = "<你的 key>"                              # 必填
model = "glm-4.7-flash"                            # 可省略，这是默认值
```

key 只留在本机进程里，不会下发到页面。没有配置时编辑器照常可用，提问会提示去哪里补。换服务商只改这三项。

## 测试

```bash
cargo test              # Rust 单元测试
cd web && npm test      # 前端单元测试
cd web && npm run e2e   # 端到端：重新构建前后端，用系统 Edge 跑真实的 peruse 进程
```

端到端用例每次都会启动一个新的 `peruse`，并把模型上游换成进程内的假服务，不需要 key。
