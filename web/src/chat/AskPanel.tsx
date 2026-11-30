import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { conversationTitle, type Conversation } from './conversations'
import { extractCode } from './edit'
import type { Focus, Mode, Turn } from './request'

interface AskPanelProps {
  /** 提问过的会话，按时间从旧到新。 */
  conversations: Conversation[]
  /** 当前看的是哪一段；null 表示一段还没提问的新会话。 */
  currentId: string | null
  /** 当前会话里已经回答完的轮次。 */
  turns: Turn[]
  /** 正在回答的一轮，answer 随流式内容增长。 */
  pending: Turn | null
  /** 正在回答的一轮到目前为止收到的思考过程。 */
  reasoning: string
  /** 下一问附带的位置；读者可以去掉。 */
  focus: Focus | null
  /** “提问”让模型解释代码，“改代码”让模型只输出代码并应用到编辑器。 */
  mode: Mode
  /** 下一问是否会把整份代码再发一次（首轮，代码和上次发送的不一致，或者之后应用了一次修改）。 */
  willAttachCode: boolean
  codeLines: number
  error: string | null
  /** 每次呼出面板都会变化，用来把键盘焦点放回提问框。 */
  focusInputKey: number
  /** 当前会话里哪一轮的修改可以撤销（它之后读者没有再改过代码）；没有就是 null。 */
  canUndoIndex: number | null
  onClose: () => void
  onClearFocus: () => void
  onModeChange: (mode: Mode) => void
  onAsk: (question: string) => void
  onStop: () => void
  onNewConversation: () => void
  onSelectConversation: (id: string) => void
  onDeleteConversation: (id: string) => void
  onApplyEdit: (index: number) => void
  onUndoEdit: (index: number) => void
}

function describeFocus(focus: Focus): string {
  switch (focus.kind) {
    case 'selection':
      return focus.startLine === focus.endLine
        ? `选中 第 ${focus.startLine} 行`
        : `选中 第 ${focus.startLine}–${focus.endLine} 行`
    case 'line':
      return `光标 第 ${focus.line} 行`
  }
}

function Markdown({ content }: { content: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]}>
      {content}
    </ReactMarkdown>
  )
}

function Question({ turn }: { turn: Turn }) {
  return (
    <div className="ask-question">
      {turn.focus && <span className="ask-focus">{describeFocus(turn.focus)}</span>}
      <p>{turn.question}</p>
    </div>
  )
}

const EDIT_STATE_TEXT: Record<string, string> = {
  applied: '已修改代码',
  undone: '已撤销这次修改',
  unapplied: '没有自动应用',
  'no-code': '没有改动代码',
}

/** 一轮改代码的结果：代码有没有改进编辑器，以及现在能做什么。 */
function EditStatus({
  turn,
  canUndo,
  disabled,
  onApply,
  onUndo,
}: {
  turn: Turn
  canUndo: boolean
  /** 回答进行中不能用这两个按钮：会改动正在归档的会话。 */
  disabled: boolean
  onApply: () => void
  onUndo: () => void
}) {
  const state = turn.edit
  if (state === undefined) return null
  // 回答里一个代码块都没有时（比如请求一出错就结束了），“应用”无从谈起。
  const applicable = state === 'unapplied' && extractCode(turn.answer ?? '') !== null
  return (
    <div className="ask-edit-state">
      <span data-testid="edit-state">{EDIT_STATE_TEXT[state]}</span>
      {state === 'applied' && canUndo && (
        <button type="button" onClick={onUndo} disabled={disabled}>
          撤销这次修改
        </button>
      )}
      {applicable && (
        <button type="button" onClick={onApply} disabled={disabled}>
          应用
        </button>
      )}
    </div>
  )
}

export function AskPanel({
  conversations,
  currentId,
  turns,
  pending,
  reasoning,
  focus,
  mode,
  willAttachCode,
  codeLines,
  error,
  focusInputKey,
  canUndoIndex,
  onClose,
  onClearFocus,
  onModeChange,
  onAsk,
  onStop,
  onNewConversation,
  onSelectConversation,
  onDeleteConversation,
  onApplyEdit,
  onUndoEdit,
}: AskPanelProps) {
  const [question, setQuestion] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pendingAnswer = pending?.answer ?? ''
  // 回答进行中不许切换、新建或删除会话：进行中的这一轮要归档到它出发的那一段。
  const busy = pending !== null
  const editing = mode === 'edit'

  // 每次呼出（包括面板开着时换焦点）都把键盘焦点放回提问框：
  // 按完 Ctrl+I 可以直接打字，不会写进代码；焦点在面板里，Esc 也才关得掉。
  useEffect(() => {
    inputRef.current?.focus()
  }, [focusInputKey])

  // 新内容到达时滚到底部。
  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [turns, pending, reasoning])

  const submit = () => {
    const text = question.trim()
    if (text === '' || busy) return
    onAsk(text)
    setQuestion('')
  }

  const onPanelKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') onClose()
  }

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // 输入法组字时的回车是“确认候选词”，不是发送。
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  return (
    <section className="ask-panel" data-testid="ask-panel" onKeyDown={onPanelKeyDown}>
      {/* 左侧：历史会话。点哪段就看哪段、可以接着问；“新会话”只是切到一段空的。 */}
      <aside className="ask-rail">
        <button type="button" className="ask-new" onClick={onNewConversation} disabled={busy}>
          新会话
        </button>
        <ul className="ask-history" data-testid="conversation-list">
          {conversations.map((conversation) => {
            const title = conversationTitle(conversation)
            const active = conversation.id === currentId
            return (
              <li key={conversation.id}>
                <div
                  className={`ask-history-item${active ? ' is-active' : ''}`}
                  data-testid="conversation-item"
                >
                  <button
                    type="button"
                    className="ask-history-open"
                    title={title}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelectConversation(conversation.id)}
                    disabled={busy}
                  >
                    {title}
                  </button>
                  {/* 标签带上标题，读屏和键盘用户才分得出删的是哪一段。 */}
                  <button
                    type="button"
                    className="ask-history-delete"
                    aria-label={`删除会话“${title}”`}
                    onClick={() => onDeleteConversation(conversation.id)}
                    disabled={busy}
                  >
                    ✕
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </aside>

      <div className="ask-main">
        <header className="ask-panel-header">
          <span className="ask-title">AI</span>
          <button type="button" className="ask-ghost" onClick={onClose} aria-label="关闭面板">
            ✕
          </button>
        </header>

        {/* 上下文卡片：发问之前就让读者看见这一问会带上什么、会改动什么。 */}
        <div className="ask-context" data-testid="context-card">
          {focus && (
            <span className="chip">
              {describeFocus(focus)}
              <button
                type="button"
                className="chip-remove"
                onClick={onClearFocus}
                aria-label="不再附带位置"
              >
                ✕
              </button>
            </span>
          )}
          <span className="chip">
            {willAttachCode ? `附带完整代码（${codeLines} 行）` : '沿用之前发送的代码'}
          </span>
          {editing && (
            <span className="chip chip-edit">
              {focus?.kind === 'selection' ? '替换选中的行' : '替换整份代码'}
            </span>
          )}
        </div>

        <div className="ask-messages" ref={listRef}>
          {/* 轮次只追加、不重排，用下标做 key 足够。 */}
          {turns.map((turn, index) => (
            <div className="ask-turn" key={index}>
              <Question turn={turn} />
              <div className="ask-answer" data-testid="answer">
                <Markdown content={turn.answer ?? ''} />
              </div>
              {turn.mode === 'edit' && (
                <EditStatus
                  turn={turn}
                  canUndo={index === canUndoIndex}
                  disabled={busy}
                  onApply={() => onApplyEdit(index)}
                  onUndo={() => onUndoEdit(index)}
                />
              )}
            </div>
          ))}
          {pending && (
            <div className="ask-turn">
              <Question turn={pending} />
              {reasoning !== '' && (
                <details className="ask-reasoning" open>
                  <summary>思考过程</summary>
                  <pre>{reasoning}</pre>
                </details>
              )}
              {pendingAnswer !== '' ? (
                <div className="ask-answer" data-testid="answer">
                  <Markdown content={pendingAnswer} />
                </div>
              ) : (
                <p className="ask-waiting">正在思考…</p>
              )}
            </div>
          )}
          {error && (
            <p className="ask-error" data-testid="chat-error" role="alert">
              {error}
            </p>
          )}
          {turns.length === 0 && !pending && (
            <p className="ask-hint">
              {editing
                ? '描述想生成的代码，或者想怎么改。选中了一部分就只替换选中的行，否则替换整份代码；Ctrl+Z 可以撤销。'
                : '选中代码，或者把光标停在想知道的那一行，然后直接提问。'}
            </p>
          )}
        </div>

        <form
          className="ask-input"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="ask-modes" role="radiogroup" aria-label="回答方式">
            <button
              type="button"
              role="radio"
              aria-checked={!editing}
              className="ask-mode"
              onClick={() => onModeChange('ask')}
            >
              提问
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={editing}
              className="ask-mode"
              onClick={() => onModeChange('edit')}
            >
              改代码
            </button>
          </div>
          <div className="ask-input-row">
            <textarea
              ref={inputRef}
              data-testid="question-input"
              rows={2}
              placeholder={
                editing
                  ? '想生成或修改成什么样的代码…（Enter 发送，Shift+Enter 换行）'
                  : '问问这段代码…（Enter 发送，Shift+Enter 换行）'
              }
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={onInputKeyDown}
            />
            {busy ? (
              <button type="button" data-testid="stop-asking" onClick={onStop}>
                停止
              </button>
            ) : (
              <button type="submit" disabled={question.trim() === ''}>
                发送
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  )
}
