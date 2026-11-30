import type { CodeSnapshot, Focus, Turn } from './request'

/** 一段连续的问答。轮次只追加、不重排。 */
export interface Conversation {
  id: string
  createdAt: number
  turns: Turn[]
}

/** 落盘的内容：会话列表，加上当前选中的是哪一段；null 表示一段还没提问的新会话。 */
export interface StoredConversations {
  currentId: string | null
  items: Conversation[]
}

/** 最多保留多少段会话；超出时丢掉最早的，免得撑爆浏览器存储。 */
export const MAX_CONVERSATIONS = 100

const TITLE_LIMIT = 24
const STORAGE_KEY = 'peruse.conversations'

export function newConversation(): Conversation {
  return { id: crypto.randomUUID(), createdAt: Date.now(), turns: [] }
}

/** 用第一个问题当标题；还没提问时叫“新会话”。 */
export function conversationTitle(conversation: Conversation): string {
  const question = conversation.turns[0]?.question.trim().replaceAll(/\s+/g, ' ')
  if (!question) return '新会话'
  return question.length > TITLE_LIMIT ? `${question.slice(0, TITLE_LIMIT)}…` : question
}

/** 追加到末尾；超过上限时丢掉最早的。 */
export function appendConversation(
  items: Conversation[],
  conversation: Conversation,
): Conversation[] {
  return [...items, conversation].slice(-MAX_CONVERSATIONS)
}

/** 读取会话；没存过、没有可用存储或内容损坏时得到空列表，坏的会话被跳过。 */
export function loadConversations(storage: Pick<Storage, 'getItem'> | null): StoredConversations {
  const empty: StoredConversations = { currentId: null, items: [] }
  if (!storage) return empty
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (raw === null) return empty
    const value: unknown = JSON.parse(raw)
    if (!isRecord(value) || !Array.isArray(value.items)) return empty
    // 旧版本存的轮次没有 mode，那时只有提问，读出来时补上。
    const items = value.items.filter(isConversation).map((conversation) => ({
      ...conversation,
      turns: conversation.turns.map((turn) => ({ ...turn, mode: turn.mode ?? 'ask' })),
    }))
    // 选中的会话已经不在列表里（比如被淘汰了），就当作没有选中。
    const currentId =
      typeof value.currentId === 'string' && items.some((item) => item.id === value.currentId)
        ? value.currentId
        : null
    return { currentId, items }
  } catch {
    return empty
  }
}

/** 保存会话并返回是否成功；失败（配额满、存储被禁用等）不影响使用，由调用方提示。 */
export function saveConversations(
  storage: Pick<Storage, 'setItem'> | null,
  stored: StoredConversations,
): boolean {
  if (!storage) return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(stored))
    return true
  } catch {
    return false
  }
}

function isConversation(value: unknown): value is Conversation {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.createdAt === 'number' &&
    Array.isArray(value.turns) &&
    value.turns.every(isTurn)
  )
}

function isTurn(value: unknown): value is Turn {
  if (!isRecord(value) || typeof value.question !== 'string') return false
  const { focus, code, answer, mode, edit } = value
  if (focus !== null && !isFocus(focus)) return false
  if (code !== null && !isCodeSnapshot(code)) return false
  if (answer !== undefined && typeof answer !== 'string') return false
  // mode 缺省表示旧版本存的提问；写了就必须是合法取值。
  if (mode !== undefined && mode !== 'ask' && mode !== 'edit') return false
  // 应用状态只对改代码轮次有意义。
  if (edit !== undefined && (mode !== 'edit' || !EDIT_STATES.includes(edit))) return false
  return true
}

const EDIT_STATES: readonly unknown[] = ['applied', 'undone', 'unapplied', 'no-code']

function isFocus(value: unknown): value is Focus {
  if (!isRecord(value)) return false
  if (value.kind === 'line') return typeof value.line === 'number'
  return (
    value.kind === 'selection' &&
    typeof value.startLine === 'number' &&
    typeof value.endLine === 'number'
  )
}

function isCodeSnapshot(value: unknown): value is CodeSnapshot {
  return isRecord(value) && typeof value.language === 'string' && typeof value.text === 'string'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
