import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import monaco from './monaco'
import { focusFromSelection, type Focus } from '../chat/request'

/** App 用来向编辑器要“当前代码、当前焦点”的把手。 */
export interface CodeEditorHandle {
  /** 有选区是选中的整行，否则是光标所在行。 */
  getFocus(): Focus | null
  getCode(): string
  getLanguage(): string
  focus(): void
}

interface CodeEditorProps {
  ref?: Ref<CodeEditorHandle>
  /** 只在挂载时读取一次；之后编辑器是代码的唯一事实来源。 */
  initialCode: string
  language: string
  onCodeChange: (code: string) => void
}

export function CodeEditor({ ref, initialCode, language, onCodeChange }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  // 编辑器只在挂载时创建一次，通过 ref 取最新的回调，避免实例持有过期的闭包。
  const onCodeChangeRef = useRef(onCodeChange)
  useEffect(() => {
    onCodeChangeRef.current = onCodeChange
  }, [onCodeChange])

  // 上层每次输入、切语言都会传入新的 props，这里冻结成挂载时的值。
  const [mountCode] = useState(initialCode)
  const [mountLanguage] = useState(language)

  useEffect(() => {
    const model = monaco.editor.createModel(mountCode, mountLanguage)
    const instance = monaco.editor.create(hostRef.current!, {
      model,
      theme: 'vs-dark',
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 14,
      placeholder: '把代码粘贴到这里',
    })
    editorRef.current = instance
    const subscription = instance.onDidChangeModelContent(() => {
      onCodeChangeRef.current(instance.getValue())
    })
    return () => {
      subscription.dispose()
      instance.dispose()
      // 编辑器不会替我们释放单独创建的 model。
      model.dispose()
      editorRef.current = null
    }
  }, [mountCode, mountLanguage])

  // 切语言只换模型的语言，不重建编辑器，撤销栈和光标都保留。
  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (model) monaco.editor.setModelLanguage(model, language)
  }, [language])

  useImperativeHandle(
    ref,
    () => ({
      getFocus: () => focusFromSelection(editorRef.current?.getSelection() ?? null),
      getCode: () => editorRef.current?.getValue() ?? '',
      getLanguage: () => editorRef.current?.getModel()?.getLanguageId() ?? mountLanguage,
      focus: () => editorRef.current?.focus(),
    }),
    [mountLanguage],
  )

  return <div ref={hostRef} className="editor-host" />
}
