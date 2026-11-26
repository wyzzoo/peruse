import { useEffect, useState } from 'react'
import { CodeEditor } from './editor/CodeEditor'
import monaco from './editor/monaco'
import { DEFAULT_LANGUAGE, loadDraft, saveDraft, type Draft } from './draft'

const EMPTY_DRAFT: Draft = { code: '', language: DEFAULT_LANGUAGE }
const LANGUAGE_IDS = monaco.languages
  .getLanguages()
  .map(({ id }) => id)
  .sort()

export default function App() {
  // 编辑器是代码的唯一事实来源，这里的 draft 只用于持久化和派生展示。
  const [draft, setDraft] = useState<Draft>(() => loadDraft(localStorage) ?? EMPTY_DRAFT)

  useEffect(() => {
    saveDraft(localStorage, draft)
  }, [draft])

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
      </footer>
    </div>
  )
}
