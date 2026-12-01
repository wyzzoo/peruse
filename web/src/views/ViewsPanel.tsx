import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { currentToken } from '../chat/token'
import { VIEWS, fetchView, type ViewName, type ViewOutcome } from './rustc'

/** 一份缓存下来的视图结果，连同它对应的代码。 */
interface Entry extends ViewOutcome {
  code: string
}

interface ViewsPanelProps {
  /** 编辑器里的当前代码；改了之后切到某个视图会重新编译。 */
  code: string
  onClose: () => void
}

export function ViewsPanel({ code, onClose }: ViewsPanelProps) {
  const [selected, setSelected] = useState<ViewName>('expanded')
  const [entries, setEntries] = useState<Partial<Record<ViewName, Entry>>>({})
  // 正在编译的视图；只有选中的那个才显示为“编译中”。
  const [busyView, setBusyView] = useState<ViewName | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  useEffect(() => {
    const entry = entries[selected]
    if (entry && entry.code === code) {
      // 缓存命中：上一个请求的收尾被取消跳过了，这里把状态复位，
      // 不然“编译中”会一直挂着，“刷新”也点不了；顺带清掉属于别的视图的失败提示。
      // 用函数式更新拿当前值：这两个 state 不能进依赖数组——这个 effect 自己会写它们，
      // 进了依赖就会自我重触发（每次编译发两个请求，失败时无限重试）。
      setBusyView((busy) => (busy === selected ? null : busy))
      setFailure((current) => (current === null ? current : null))
      return
    }
    let cancelled = false
    // 面板开着时读者会连续打字：防抖合并，别每个键都跑一次 rustc。
    const timer = setTimeout(() => {
      setBusyView(selected)
      setFailure(null)
      fetchView(code, selected, currentToken())
        .then((outcome) => {
          if (!cancelled) setEntries((prev) => ({ ...prev, [selected]: { code, ...outcome } }))
        })
        .catch((error: unknown) => {
          if (!cancelled) setFailure(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          if (!cancelled) setBusyView(null)
        })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [selected, code, entries])

  const refresh = () => {
    // 丢掉全部缓存：选中的视图会重新编译，别的视图切到时再编。
    setEntries({})
    setFailure(null)
  }

  // 面板打开时把键盘焦点接过来：Esc 才收得掉，Tab 顺序也从这里开始。
  const sectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    sectionRef.current?.focus()
  }, [])

  const onPanelKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onClose()
  }

  const entry = entries[selected]
  const busy = busyView === selected

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="views-panel"
      data-testid="views-panel"
      onKeyDown={onPanelKeyDown}
    >
      <header className="ask-panel-header">
        <span className="ask-title">编译器视图</span>
        <button type="button" className="ask-ghost" onClick={onClose} aria-label="关闭面板">
          ✕
        </button>
      </header>

      <div className="views-tabs" role="tablist" aria-label="编译器视图">
        {VIEWS.map((view) => (
          <button
            key={view.name}
            type="button"
            role="tab"
            aria-selected={view.name === selected}
            className="views-tab"
            onClick={() => setSelected(view.name)}
          >
            {view.label}
          </button>
        ))}
        <button type="button" className="views-refresh" onClick={refresh} disabled={busy}>
          刷新
        </button>
      </div>

      <div className="views-body">
        {failure && (
          <p className="views-failure" data-testid="views-failure">
            {failure}
          </p>
        )}
        {busy && <p data-testid="views-busy">编译中…</p>}
        {entry && !busy && (
          <>
            {!entry.ok && (
              <p className="views-error-note" data-testid="views-error-note">
                编译不过；修好代码再看，或者直接问 AI。
              </p>
            )}
            <pre
              className={entry.ok ? 'views-output' : 'views-output views-output-error'}
              data-testid="view-output"
            >
              {entry.output}
            </pre>
          </>
        )}
      </div>
    </section>
  )
}
