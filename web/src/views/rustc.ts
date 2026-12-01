import { describeFailure } from '../chat/chat'

/** 与服务端 `View` 枚举一致的名字。 */
export type ViewName = 'expanded' | 'hir' | 'ast' | 'mir' | 'llvm-ir'

export interface ViewInfo {
  name: ViewName
  /** 给读者看的标签。 */
  label: string
}

/** 可选的编译器文本视图，按面板上的顺序。 */
export const VIEWS: ViewInfo[] = [
  { name: 'expanded', label: '宏展开' },
  { name: 'hir', label: 'HIR' },
  { name: 'ast', label: 'AST' },
  { name: 'mir', label: 'MIR' },
  { name: 'llvm-ir', label: 'LLVM IR' },
]

/** 一次 rustc 运行的结果：ok 为 false 时 output 是编译错误原文。 */
export interface ViewOutcome {
  output: string
  ok: boolean
}

/** 带着给用户看的说明的错误，界面直接展示 message。 */
export class RustcError extends Error {}

/** 取一份编译器视图。 */
export async function fetchView(
  code: string,
  view: ViewName,
  token: string | null,
): Promise<ViewOutcome> {
  if (!token) {
    throw new RustcError('缺少访问令牌：请从 peruse 启动时打印的地址打开页面。')
  }
  const response = await fetch('/api/rustc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ code, view }),
  })
  if (!response.ok) throw new RustcError(await describeFailure(response))
  const body: unknown = await response.json()
  if (
    typeof body !== 'object' ||
    body === null ||
    typeof (body as ViewOutcome).output !== 'string' ||
    typeof (body as ViewOutcome).ok !== 'boolean'
  ) {
    throw new RustcError('编译器视图返回了无法理解的内容。')
  }
  return body as ViewOutcome
}
