import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import type { Focus, Turn } from './request'

interface AskPanelProps {
  /** 已经回答完的轮次。 */
  turns: Turn[]
  /** 正在回答的一轮，answer 随流式内容增长。 */
  pending: Turn | null
  /** 正在回答的一轮到目前为止收到的思考过程。 */
  reasoning: string
  /** 下一问附带的位置；读者可以去掉。 */
  focus: Focus | null
  /** 下一问是否会把整份代码再发一次（首轮，或代码改过）。 */
  willAttachCode: boolean
  codeLines: number
  error: string | null
  /** 每次呼出面板都会变化，用来把键盘焦点放回提问框。 */
  focusInputKey: number
  onClose: () => void
  onClearFocus: () => void
  onAsk: (question: string) => void
  onStop: () => void
  onNewConversation: () => void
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

export function AskPanel({
  turns,
  pending,
  reasoning,
  focus,
  willAttachCode,
  codeLines,
  error,
  focusInputKey,
  onClose,
  onClearFocus,
  onAsk,
  onStop,
  onNewConversation,
}: AskPanelProps) {
  const [question, setQuestion] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pendingAnswer = pending?.answer ?? ''
  const busy = pending !== null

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
      <header className="ask-panel-header">
        <span className="ask-title">AI</span>
        <button
          type="button"
          className="ask-ghost"
          onClick={onNewConversation}
          disabled={busy || turns.length === 0}
        >
          新会话
        </button>
        <button type="button" className="ask-ghost" onClick={onClose} aria-label="关闭面板">
          ✕
        </button>
      </header>

      {/* 上下文卡片：发问之前就让读者看见这一问会带上什么。 */}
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
      </div>

      <div className="ask-messages" ref={listRef}>
        {/* 轮次只追加、不重排，用下标做 key 足够。 */}
        {turns.map((turn, index) => (
          <div className="ask-turn" key={index}>
            <Question turn={turn} />
            <div className="ask-answer" data-testid="answer">
              <Markdown content={turn.answer ?? ''} />
            </div>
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
          <p className="ask-hint">选中代码，或者把光标停在想知道的那一行，然后直接提问。</p>
        )}
      </div>

      <form
        className="ask-input"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <textarea
          ref={inputRef}
          data-testid="question-input"
          rows={2}
          placeholder="问问这段代码…（Enter 发送，Shift+Enter 换行）"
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
      </form>
    </section>
  )
}
