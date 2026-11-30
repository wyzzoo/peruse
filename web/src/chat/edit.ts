import type { EditState, Focus, Turn } from './request'

/** 从回答里取出的代码块。 */
export interface ExtractedCode {
  /** 代码块里的代码，末尾的换行已去掉。 */
  code: string
  /** 围栏是否闭合。回答被截断时围栏没有闭合，代码可能不完整。 */
  closed: boolean
}

// 一个代码块：开头的围栏和可选的语言标注，到闭合的围栏或回答末尾为止。
const CODE_BLOCK = /```([^\r\n]*)\r?\n([\s\S]*?)(```|$)/g

/**
 * 取出回答里可以写进编辑器的代码块：优先取 rust 代码块，其次是没有语言标注的代码块。
 * 其他语言的代码块（比如模型先给出的 Cargo.toml 片段）会被跳过。
 */
export function extractCode(answer: string): ExtractedCode | null {
  for (const match of answer.matchAll(CODE_BLOCK)) {
    const tagged = match[1].trim()
    if (tagged !== '' && tagged !== 'rust') continue
    // 围栏里的代码以换行结尾是常态，应用时不需要它。
    const code = match[2].replace(/(?:\r?\n)+$/, '')
    if (code !== '') return { code, closed: match[3] === '```' }
  }
  return null
}

/** 要写进编辑器的代码：替换整份代码时保留文末换行，替换选中的行时不带换行。 */
export function replacementFor(answer: string, wholeFile: boolean): string | null {
  const extracted = extractCode(answer)
  if (!extracted) return null
  return wholeFile ? `${extracted.code}\n` : extracted.code
}

export interface EditOutcome {
  state: EditState
  /** 可以写进编辑器的代码；没有可用的代码块时没有这一项。 */
  code?: string
  /** 给读者看的说明；不需要说明时是 null。 */
  message: string | null
}

/** 发完请求、回答结束时，代码和请求的状态。 */
export interface EditSituation {
  /** 请求中途出错。真正的原因已经显示在面板里。 */
  failed: boolean
  /** 读者中途点了停止。 */
  stopped: boolean
  /** 回答期间读者改过代码。 */
  codeChanged: boolean
  /** 编辑器当前的行数，用来检查选中的行还在不在。 */
  lineCount: number
  /** 要替换的行；null 表示整份代码。 */
  lines: { startLine: number; endLine: number } | null
}

/**
 * 决定一轮改代码怎么收尾。只有回答写完、代码没被动过、选区还有效时才自动应用；
 * 其余情况都不动代码，留给读者决定是否应用。
 */
export function resolveEdit(answer: string, situation: EditSituation): EditOutcome {
  const extracted = extractCode(answer)
  if (!extracted) {
    return { state: 'no-code', message: '模型没有返回代码块，代码没有改动。' }
  }
  const code = situation.lines === null ? `${extracted.code}\n` : extracted.code
  const held = (message: string | null): EditOutcome => ({ state: 'unapplied', code, message })
  if (situation.failed) return held(null)
  if (situation.stopped) return held('回答中途停止，没有自动应用。')
  if (!extracted.closed) return held('回答没有写完，没有自动应用。')
  if (situation.codeChanged) return held('回答期间代码被改动，没有自动应用。')
  const { lines, lineCount } = situation
  if (lines && (lines.startLine < 1 || lines.endLine > lineCount)) {
    return held('选中的行已经不存在，没有自动应用。')
  }
  return { state: 'applied', code, message: null }
}

/** 改代码要替换的范围：选中了就是选中的整行，否则是整份代码（返回 null）。 */
export function selectionLines(focus: Focus | null): { startLine: number; endLine: number } | null {
  return focus?.kind === 'selection'
    ? { startLine: focus.startLine, endLine: focus.endLine }
    : null
}

/**
 * 最近一次改代码没有被应用（或应用后撤销）时，模型记忆里的代码和编辑器不一致，
 * 即使代码和上次发送时相同，也要重新发送。
 */
export function needsResendAfterEdit(history: Turn[]): boolean {
  const lastEdit = history.findLast((turn) => turn.mode === 'edit')
  return lastEdit !== undefined && lastEdit.edit !== 'applied'
}
