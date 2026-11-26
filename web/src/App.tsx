import { useEffect, useState } from 'react'
import monaco from './editor/monaco'
import { CodeEditor } from './editor/CodeEditor'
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

export default function App() {
  // 存储只在挂载时取一次；取不到（浏览器禁用站点存储）时照常编辑，只是不持久化。
  const [storage] = useState(() => openStorage())
  // 编辑器是代码的唯一事实来源，这里的 draft 只用于持久化和派生展示。
  const [draft, setDraft] = useState<Draft>(() => loadDraft(storage) ?? EMPTY_DRAFT)
  const [saveFailed, setSaveFailed] = useState(false)

  useEffect(() => {
    // 每次都整体赋值：保存恢复后提示要能消失，所以不能只在失败时置位。
    setSaveFailed(!saveDraft(storage, draft))
  }, [storage, draft])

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
      </header>
      <CodeEditor
        initialCode={draft.code}
        language={draft.language}
        onCodeChange={(code) => setDraft((prev) => ({ ...prev, code }))}
      />
      <footer className="status" data-testid="status">
        {draft.language} · {lines} 行 · {draft.code.length} 字符
        {saveFailed && <span className="status-warning">草稿未保存</span>}
      </footer>
    </div>
  )
}
