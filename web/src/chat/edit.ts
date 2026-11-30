import type { Focus } from './request'

// 模型被要求只输出一个代码块。这里从回答里把它取出来。
// 回答可能没写完（比如中途停止），所以也接受没有闭合的围栏。
const CODE_BLOCK = /```[^\n]*\r?\n([\s\S]*?)(?:```|$)/

/** 取出回答里第一个代码块的内容；没有代码块时返回 null。 */
export function extractCode(answer: string): string | null {
  const match = CODE_BLOCK.exec(answer)
  // 围栏里的代码以换行结尾是常态，应用时不需要它。
  return match ? match[1].replace(/\n+$/, '') : null
}

/** 改代码要替换的范围：选中了就是选中的整行，否则是整份代码（返回 null）。 */
export function selectionLines(focus: Focus | null): { startLine: number; endLine: number } | null {
  return focus?.kind === 'selection'
    ? { startLine: focus.startLine, endLine: focus.endLine }
    : null
}
