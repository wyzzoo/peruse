import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import monaco from './monaco'
import { focusFromSelection, LANGUAGE, type Focus } from '../chat/request'

/** App 用来向编辑器要“当前代码、当前焦点”，以及应用和撤销 AI 修改的把手。 */
export interface CodeEditorHandle {
  /** 有选区是选中的整行，否则是光标所在行。 */
  getFocus(): Focus | null
  getCode(): string
  /**
   * 用 AI 给出的代码替换编辑器里的一部分：lines 是要替换的整行，null 表示整份代码。
   * 这是一次独立的编辑，和读者之前的输入分开，所以撤销时一步就能撤掉。
   */
  applyEdit(text: string, lines: { startLine: number; endLine: number } | null): void
  /** 撤销编辑器里最近的一次编辑。 */
  undo(): void
  focus(): void
}

interface CodeEditorProps {
  ref?: Ref<CodeEditorHandle>
  /** 只在挂载时读取一次；之后编辑器是代码的唯一事实来源。 */
  initialCode: string
  /** byAi 区分这次改动是读者做的还是 applyEdit 做的。 */
  onCodeChange: (code: string, byAi: boolean) => void
}

export function CodeEditor({ ref, initialCode, onCodeChange }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  // 编辑器只在挂载时创建一次，通过 ref 取最新的回调，避免实例持有过期的闭包。
  const onCodeChangeRef = useRef(onCodeChange)
  useEffect(() => {
    onCodeChangeRef.current = onCodeChange
  }, [onCodeChange])
  // applyEdit 触发的内容变化是同步通知的，用这个标记把它和读者的输入区分开。
  const applyingRef = useRef(false)

  // 上层每次输入都会传入新的 props，这里冻结成挂载时的值。
  const [mountCode] = useState(initialCode)

  useEffect(() => {
    const model = monaco.editor.createModel(mountCode, LANGUAGE)
    const instance = monaco.editor.create(hostRef.current!, {
      model,
      theme: 'vs-dark',
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 14,
      placeholder: '把 Rust 代码粘贴到这里',
    })
    editorRef.current = instance
    const subscription = instance.onDidChangeModelContent(() => {
      onCodeChangeRef.current(instance.getValue(), applyingRef.current)
    })
    return () => {
      subscription.dispose()
      instance.dispose()
      // 编辑器不会替我们释放单独创建的 model。
      model.dispose()
      editorRef.current = null
    }
  }, [mountCode])

  useImperativeHandle(ref, () => ({
    getFocus: () => focusFromSelection(editorRef.current?.getSelection() ?? null),
    getCode: () => editorRef.current?.getValue() ?? '',
    applyEdit: (text, lines) => {
      const instance = editorRef.current
      const model = instance?.getModel()
      if (!instance || !model) return
      const range = lines
        ? new monaco.Range(lines.startLine, 1, lines.endLine, model.getLineMaxColumn(lines.endLine))
        : model.getFullModelRange()
      // 前后各加一个撤销点，保证这次修改在撤销栈里是独立的一步。
      instance.pushUndoStop()
      applyingRef.current = true
      instance.executeEdits('peruse-ai', [{ range, text, forceMoveMarkers: true }])
      applyingRef.current = false
      instance.pushUndoStop()
    },
    undo: () => editorRef.current?.trigger('peruse-ai', 'undo', null),
    focus: () => editorRef.current?.focus(),
  }))

  return <div ref={hostRef} className="editor-host" />
}
