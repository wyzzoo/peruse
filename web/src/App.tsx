import { useCallback, useEffect, useRef, useState } from 'react'
import monaco from './editor/monaco'
import { CodeEditor, type CodeEditorHandle } from './editor/CodeEditor'
import { AskPanel } from './chat/AskPanel'
import { ChatError, streamChat } from './chat/chat'
import { needsSnapshot, type Focus, type Turn } from './chat/request'
import { currentToken } from './chat/token'
import {
  DEFAULT_LANGUAGE,
  loadDraft,
  openStorage,
  saveDraft,
  type Draft,
} from './draft'

const EMPTY_DRAFT: Draft = { code: '', language: DEFAULT_LANGUAGE }
const LANGUAGE_IDS = monaco.languages
  .getLanguages()
  .map(({ id }) => id)
  .sort()

/** Ctrl+I（不带 Shift/Alt）：呼出或收起 AI 面板。 */
function isAskShortcut(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'i'
}

export default function App() {
  // 存储只在挂载时取一次；取不到（浏览器禁用站点存储）时照常编辑，只是不持久化。
  const [storage] = useState(() => openStorage())
  // 编辑器是代码的唯一事实来源，这里的 draft 只用于持久化和派生展示。
  const [draft, setDraft] = useState<Draft>(() => loadDraft(storage) ?? EMPTY_DRAFT)
  const [saveFailed, setSaveFailed] = useState(false)

  const editorRef = useRef<CodeEditorHandle>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [focus, setFocus] = useState<Focus | null>(null)
  const [turns, setTurns] = useState<Turn[]>([])
  const [pending, setPending] = useState<Turn | null>(null)
  const [reasoning, setReasoning] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // 每次都整体赋值：保存恢复后提示要能消失，所以不能只在失败时置位。
    setSaveFailed(!saveDraft(storage, draft))
  }, [storage, draft])

  const openPanel = useCallback(() => {
    // 焦点在打开面板的那一刻从编辑器取：读者按 Ctrl+I 时选中的就是想问的。
    setFocus(editorRef.current?.getFocus() ?? null)
    setError(null)
    setPanelOpen(true)
  }, [])

  // 在捕获阶段拦下 Ctrl+I，Monaco 自己的快捷键不会先吃到它。
  // 面板已经开着时再按，是把焦点换成当前选中的位置，而不是把面板关掉：
  // “换一处代码接着问”是高频动作，关闭交给 Esc 和 ✕。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isAskShortcut(event)) return
      event.preventDefault()
      event.stopPropagation()
      openPanel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [openPanel])

  const ask = useCallback(
    async (question: string) => {
      const code = editorRef.current?.getCode() ?? ''
      const language = editorRef.current?.getLanguage() ?? DEFAULT_LANGUAGE
      const turn: Turn = {
        question,
        focus,
        code: needsSnapshot(turns, code) ? { language, text: code } : null,
      }
      const controller = new AbortController()
      abortRef.current = controller
      setError(null)
      setReasoning('')
      setPending({ ...turn, answer: '' })

      // 流式内容攒在局部变量里：归档以它为准，不依赖异步过程中的 state 快照。
      let answer = ''
      let thought = ''
      try {
        await streamChat(
          { url: '/api/chat', token: currentToken() },
          { history: turns, turn },
          controller.signal,
          (event) => {
            if (event.type === 'text') {
              answer += event.text
              setPending({ ...turn, answer })
            } else if (event.type === 'reasoning') {
              thought += event.text
              setReasoning(thought)
            }
          },
        )
      } catch (failure) {
        // 读者主动点停止不算错误。
        if (!controller.signal.aborted) {
          setError(failure instanceof ChatError ? failure.message : `请求失败：${String(failure)}`)
        }
      } finally {
        abortRef.current = null
        // 没有任何正文的轮次（立刻出错或被停止）不进历史，免得后面的对话带着一个空回答。
        if (answer !== '') setTurns((previous) => [...previous, { ...turn, answer }])
        setPending(null)
      }
    },
    [focus, turns],
  )

  const closePanel = () => {
    setPanelOpen(false)
    editorRef.current?.focus()
  }

  const lines = draft.code.split('\n').length

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">peruse</span>
        <label className="language">
          语言
          <select
            value={draft.language}
            onChange={(event) => setDraft({ ...draft, language: event.target.value })}
          >
            {LANGUAGE_IDS.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="ask-toggle"
          onClick={panelOpen ? () => setPanelOpen(false) : openPanel}
        >
          问 AI · Ctrl+I
        </button>
      </header>
      <CodeEditor
        ref={editorRef}
        initialCode={draft.code}
        language={draft.language}
        onCodeChange={(code) => setDraft((prev) => ({ ...prev, code }))}
      />
      <footer className="status" data-testid="status">
        {draft.language} · {lines} 行 · {draft.code.length} 字符
        {saveFailed && <span className="status-warning">草稿未保存</span>}
      </footer>
      {panelOpen && (
        <AskPanel
          turns={turns}
          pending={pending}
          reasoning={reasoning}
          focus={focus}
          willAttachCode={needsSnapshot(turns, draft.code)}
          codeLines={lines}
          error={error}
          onClose={closePanel}
          onClearFocus={() => setFocus(null)}
          onAsk={ask}
          onStop={() => abortRef.current?.abort()}
          onNewConversation={() => {
            setTurns([])
            setError(null)
          }}
        />
      )}
    </div>
  )
}
