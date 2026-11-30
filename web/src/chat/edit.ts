import type { EditState, Focus, Turn } from './request'

/** 从回答里取出的代码块。 */
export interface ExtractedCode {
  /** 代码块里的代码，末尾的换行已去掉。 */
  code: string
  /** 围栏是否闭合。回答被截断时围栏没有闭合，代码可能不完整。 */
  closed: boolean
  /** 回答里还有别的可用的代码块，说不准该用哪一个。 */
  ambiguous: boolean
}

// 一个代码块。围栏的缩进规则同 Markdown：开头和闭合的围栏都在行首，前面最多三个空格，制表符不算；
// 开头的缩进从代码里去掉。闭合围栏必须在行首：代码中间出现三个反引号（比如字符串字面量）不算结束。
// 只认三个反引号的围栏，不处理引用块和列表项里缩进四格以上的围栏：遇到时取不到代码，
// 面板会提示“模型没有返回代码块”。
const CODE_BLOCK = /^( {0,3})```([^\r\n]*)\r?\n([\s\S]*?)(^ {0,3}```[ \t]*$|(?![\s\S]))/gm

/** 围栏的语言标注是不是 rust。大小写和附加选项（如 `rust,no_run`）不影响。 */
const RUST_TAG = /^rust(?:[\s,]|$)/i

/**
 * 取出回答里可以写进编辑器的代码块：按出现顺序取第一个 rust 代码块或没有语言标注的代码块，
 * 其他语言的代码块（比如模型先给出的 Cargo.toml 片段）会被跳过。
 * 可用的代码块不止一个时说不准该用哪个，用 ambiguous 标出来。
 */
export function extractCode(answer: string): ExtractedCode | null {
  let found: ExtractedCode | null = null
  for (const match of answer.matchAll(CODE_BLOCK)) {
    const tagged = match[2].trim()
    if (tagged !== '' && !RUST_TAG.test(tagged)) continue
    // 围栏里的代码以换行结尾是常态，应用时不需要它。
    const code = withoutIndent(match[3], match[1].length).replace(/(?:\r?\n)+$/, '')
    if (code === '') continue
    if (found) return { ...found, ambiguous: true }
    found = { code, closed: match[4] !== '', ambiguous: false }
  }
  return found
}

/** 去掉代码块在回答里的缩进（比如放在列表项里时）：每行最多去掉 indent 个前导空格，同 Markdown。 */
function withoutIndent(code: string, indent: number): string {
  if (indent === 0) return code
  const leading = new RegExp(`^ {1,${indent}}`)
  return code
    .split('\n')
    .map((line) => line.replace(leading, ''))
    .join('\n')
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
  const held = (message: string | null): EditOutcome => ({
    state: 'unapplied',
    code: extracted === null ? undefined : fitTarget(extracted.code, situation.lines),
    message,
  })
  // 出错或停止的原因已经显示在面板里；这时收到的多半不是完整的回答，也不说“没有返回代码块”。
  if (situation.failed) return held(null)
  if (situation.stopped) return held('回答中途停止，没有自动应用。')
  if (!extracted) return { state: 'no-code', message: '模型没有返回代码块，代码没有改动。' }
  if (!extracted.closed) return held('回答没有写完，没有自动应用。')
  if (extracted.ambiguous) return held('回答里有不止一个代码块，没有自动应用。')
  if (situation.codeChanged) return held('回答期间代码被改动，没有自动应用。')
  const { lines, lineCount } = situation
  if (lines && (lines.startLine < 1 || lines.endLine > lineCount)) {
    return held('选中的行已经不存在，没有自动应用。')
  }
  return { state: 'applied', code: fitTarget(extracted.code, lines), message: null }
}

/** 按替换范围决定代码末尾要不要换行：整份代码以换行结尾，替换几行时不带。 */
function fitTarget(code: string, lines: EditSituation['lines']): string {
  return lines === null ? `${code}\n` : code
}

/** 改代码要替换的范围：选中了就是选中的整行，否则是整份代码（返回 null）。 */
export function selectionLines(focus: Focus | null): { startLine: number; endLine: number } | null {
  return focus?.kind === 'selection'
    ? { startLine: focus.startLine, endLine: focus.endLine }
    : null
}

/**
 * 整份代码在这两种情况下随请求带上：编辑器和最近一次发送的代码不一致（读者改过代码，
 * 或者撤销修改后代码变了）；或者最近一次发送代码的那一轮或之后有一次修改仍记为已应用——
 * 修改后的代码模型只见过代码块，追问“第 N 行”需要带行号的完整版本。
 * 编辑器里的 Ctrl+Z 不改应用状态，所以撤销之后仍会带上；面板里的“撤销这次修改”把修改记为已撤销。
 */
export function needsSnapshot(history: Turn[], codeText: string): boolean {
  const lastSent = history.findLastIndex((turn) => turn.code !== null)
  if (history[lastSent]?.code?.text !== codeText) return true
  return history.slice(lastSent).some((turn) => turn.mode === 'edit' && turn.edit === 'applied')
}
