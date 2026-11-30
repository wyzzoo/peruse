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

// 一个代码块：开头的围栏和可选的语言标注，到行首的闭合围栏或回答末尾为止。
// 闭合围栏必须在行首：代码中间出现三个反引号（比如字符串字面量）不算结束。
const CODE_BLOCK = /```([^\r\n]*)\r?\n([\s\S]*?)(^```[ \t]*$|(?![\s\S]))/gm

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
    const tagged = match[1].trim()
    if (tagged !== '' && !RUST_TAG.test(tagged)) continue
    // 围栏里的代码以换行结尾是常态，应用时不需要它。
    const code = match[2].replace(/(?:\r?\n)+$/, '')
    if (code === '') continue
    if (found) return { ...found, ambiguous: true }
    found = { code, closed: match[3] !== '', ambiguous: false }
  }
  return found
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
 * 模型认为的当前代码：最近一次发给它的代码，加上之后应用了的每一次修改。
 * 被撤销、没有应用、没有代码的修改不改变它。
 */
export function codeKnownToModel(history: Turn[]): string | undefined {
  let known: string | undefined
  for (const turn of history) {
    if (turn.code !== null) known = turn.code.text
    if (turn.mode !== 'edit' || turn.edit !== 'applied') continue
    const lines = selectionLines(turn.focus)
    const replacement = replacementFor(turn.answer ?? '', lines === null)
    if (replacement === null) continue
    known = lines === null ? replacement : replaceLines(known, lines, replacement)
  }
  return known
}

/** 把 `lines` 指定的几行换成 `replacement`；没有代码可改或行号越界时原样返回。 */
function replaceLines(
  code: string | undefined,
  lines: { startLine: number; endLine: number },
  replacement: string,
): string | undefined {
  if (code === undefined) return undefined
  const rows = code.split('\n')
  if (lines.startLine < 1 || lines.endLine > rows.length) return code
  rows.splice(lines.startLine - 1, lines.endLine - lines.startLine + 1, replacement)
  return rows.join('\n')
}

/**
 * 整份代码只在模型认为的代码和编辑器不一致时才随请求带上：既不重复计费，行号也能和读者看到的一致。
 * 读者改过代码、或者在编辑器里撤销了一次修改，都会让两者不一致。
 */
export function needsSnapshot(history: Turn[], codeText: string): boolean {
  return codeKnownToModel(history) !== codeText
}
