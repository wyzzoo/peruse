/** 读者这一问针对的位置。行号从 1 开始，选区按整行计。 */
export type Focus =
  | { kind: 'selection'; startLine: number; endLine: number }
  | { kind: 'line'; line: number }

/** 工具只支持 Rust：编辑器的高亮和发给服务端的代码块标注都用它。 */
export const LANGUAGE = 'rust'

/** 一轮提问时编辑器里的完整代码。 */
export interface CodeSnapshot {
  language: string
  text: string
}

export interface Turn {
  question: string
  focus: Focus | null
  /** 只在会话首轮、或代码自上一轮之后有改动时携带。 */
  code: CodeSnapshot | null
  /** 已完成轮次的回答；正在回答中的一轮还没有。 */
  answer?: string
}

/** 与服务端 `/api/chat` 的请求体一致。 */
export interface ChatRequest {
  history: Turn[]
  turn: Turn
}

/** Monaco 的选区；起点和终点重合表示只是光标。 */
export interface EditorSelection {
  startLineNumber: number
  endLineNumber: number
  startColumn: number
  endColumn: number
}

/** 整份代码只在会话首轮、或代码自上次发出后有改动时才随请求带一次：既不重复计费，行号也能和读者看到的一致。 */
export function needsSnapshot(history: Turn[], codeText: string): boolean {
  const lastSent = history.findLast((turn) => turn.code !== null)?.code?.text
  return lastSent !== codeText
}

/** 有选区就是选中的整行，否则是光标所在行。 */
export function focusFromSelection(selection: EditorSelection | null): Focus | null {
  if (!selection) return null
  const { startLineNumber, endLineNumber, startColumn, endColumn } = selection
  const isCursor = startLineNumber === endLineNumber && startColumn === endColumn
  return isCursor
    ? { kind: 'line', line: startLineNumber }
    : { kind: 'selection', startLine: startLineNumber, endLine: endLineNumber }
}
