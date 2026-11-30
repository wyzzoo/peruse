import { useCallback, useEffect, useRef, useState } from 'react'
import { CodeEditor, type CodeEditorHandle } from './editor/CodeEditor'
import { AskPanel } from './chat/AskPanel'
import { ChatError, streamChat } from './chat/chat'
import {
  appendConversation,
  loadConversations,
  newConversation,
  saveConversations,
  type Conversation,
  type StoredConversations,
} from './chat/conversations'
import { LANGUAGE, needsSnapshot, type Focus, type Turn } from './chat/request'
import { currentToken } from './chat/token'
import { loadDraft, openStorage, saveDraft, type Draft } from './draft'

const EMPTY_DRAFT: Draft = { code: '' }
const NO_TURNS: Turn[] = []

/** Ctrl+I（不带 Shift/Alt）：呼出 AI 面板；面板已经开着时把焦点换成当前位置。 */
function isAskShortcut(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'i'
}

export default function App() {
  // 存储只在挂载时取一次；取不到（浏览器禁用站点存储）时照常编辑，只是不持久化。
  const [storage] = useState(() => openStorage())
  // 编辑器是代码的唯一事实来源，这里的 draft 只用于持久化和派生展示。
  const [draft, setDraft] = useState<Draft>(() => loadDraft(storage) ?? EMPTY_DRAFT)
  const [draftSaveFailed, setDraftSaveFailed] = useState(false)
  // 提问过的会话，以及当前看的是哪一段。currentId 为 null 表示一段还没提问的新会话：
  // 它要到第一轮回答完成后才进入列表，所以列表里不会有空会话。
  const [history, setHistory] = useState<StoredConversations>(() =>
    loadConversations(storage),
  )
  const [conversationsSaveFailed, setConversationsSaveFailed] = useState(false)

  const editorRef = useRef<CodeEditorHandle>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  // 每呼出一次加一：面板开着时再呼出不会重新挂载，靠它让提问框重新拿到键盘焦点。
  const [openCount, setOpenCount] = useState(0)
  const [focus, setFocus] = useState<Focus | null>(null)
  // 正在回答的一轮不进会话，回答完成后才归档。
  const [pending, setPending] = useState<Turn | null>(null)
  const [reasoning, setReasoning] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // 每次都整体赋值：保存恢复后提示要能消失，所以不能只在失败时置位。
    setDraftSaveFailed(!saveDraft(storage, draft))
  }, [storage, draft])

  // 会话一有变化就落盘：切换、新建、删除、回答完成都走这里。
  const commit = useCallback(
    (items: Conversation[], id: string | null) => {
      setHistory({ currentId: id, items })
      setConversationsSaveFailed(!saveConversations(storage, { currentId: id, items }))
    },
    [storage],
  )

  const conversations = history.items
  const currentId = history.currentId
  const turns = conversations.find((conversation) => conversation.id === currentId)?.turns ?? NO_TURNS

  const openPanel = useCallback(() => {
    // 焦点在呼出的那一刻从编辑器取：读者按 Ctrl+I 时选中的就是想问的。
    setFocus(editorRef.current?.getFocus() ?? null)
    setError(null)
    setPanelOpen(true)
    setOpenCount((count) => count + 1)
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
      const turn: Turn = {
        question,
        focus,
        code: needsSnapshot(turns, code) ? { language: LANGUAGE, text: code } : null,
      }
      // 如果这是一段新会话的第一轮，回答完成后用它来建会话。id 在发请求前就生成好，
      // 归档的那一步就不会有会抛异常的步骤。
      const fresh = newConversation()
      const controller = new AbortController()
      abortRef.current = controller
      setError(null)
      setReasoning('')
      setPending({ ...turn, answer: '' })

      // 流式内容攒在局部变量里：归档以它为准，不依赖异步过程中的 state 快照。
      let answer = ''
      let thought = ''
      let failed = false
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
        // 读者主动点停止时 fetch 抛的是中止错误，不算失败。
        if (!controller.signal.aborted) {
          failed = true
          // 流中途出错时连接还开着：主动断开，别让上游继续往下算。
          controller.abort()
          setError(failure instanceof ChatError ? failure.message : `请求失败：${String(failure)}`)
        }
      } finally {
        abortRef.current = null
        if (answer !== '') {
          const completed: Turn = { ...turn, answer }
          // conversations 和 currentId 是发请求那一刻的值。它们只在 commit 里改变，
          // 而回答进行中面板禁用了切换、新建和删除，所以归档时它们没有变过。
          if (currentId === null) {
            // 这是一段新会话的第一轮：回答完成，它才进入列表。
            const conversation: Conversation = { ...fresh, turns: [completed] }
            commit(appendConversation(conversations, conversation), conversation.id)
          } else {
            commit(
              conversations.map((conversation) =>
                conversation.id === currentId
                  ? { ...conversation, turns: [...conversation.turns, completed] }
                  : conversation,
              ),
              currentId,
            )
          }
        } else if (!failed) {
          // 一个字都没到就结束：要么是读者主动停止，要么是模型没给出内容。
          // 两种都明说，不让提问无声消失；这样的轮次也不进会话。
          setError(
            controller.signal.aborted
              ? '已停止，这次还没有收到回答。'
              : '模型没有返回内容，请换个问法再试。',
          )
        }
        setPending(null)
      }
    },
    [commit, conversations, currentId, focus, turns],
  )

  const closePanel = () => {
    setPanelOpen(false)
    editorRef.current?.focus()
  }

  const startNewConversation = () => {
    commit(conversations, null)
    setError(null)
  }

  const selectConversation = (id: string) => {
    commit(conversations, id)
    setError(null)
  }

  const deleteConversation = (id: string) => {
    // 删掉的正是当前会话时，回到一段还没提问的新会话。
    const remaining = conversations.filter((conversation) => conversation.id !== id)
    commit(remaining, currentId === id ? null : currentId)
    setError(null)
  }

  const lines = draft.code.split('\n').length

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">peruse</span>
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
        onCodeChange={(code) => setDraft({ code })}
      />
      <footer className="status" data-testid="status">
        {LANGUAGE} · {lines} 行 · {draft.code.length} 字符
        {draftSaveFailed && <span className="status-warning">草稿未保存</span>}
        {conversationsSaveFailed && <span className="status-warning">会话未保存</span>}
      </footer>
      {panelOpen && (
        <AskPanel
          focusInputKey={openCount}
          conversations={conversations}
          currentId={currentId}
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
          onNewConversation={startNewConversation}
          onSelectConversation={selectConversation}
          onDeleteConversation={deleteConversation}
        />
      )}
    </div>
  )
}
