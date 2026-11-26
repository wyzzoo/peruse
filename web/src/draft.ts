export interface Draft {
  code: string
  language: string
}

export const DEFAULT_LANGUAGE = 'plaintext'

const STORAGE_KEY = 'peruse.draft'

/** 取可用的本地存储。浏览器禁用站点存储时访问 localStorage 会抛异常，此时返回 null：不持久化，但不影响编辑。 */
export function openStorage(access: () => Storage = () => window.localStorage): Storage | null {
  try {
    return access()
  } catch {
    return null
  }
}

/** 读取草稿；没存过、没有可用存储或存的内容已损坏时返回 null，调用方回退到空草稿。 */
export function loadDraft(storage: Pick<Storage, 'getItem'> | null): Draft | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (raw === null) return null
    const value: unknown = JSON.parse(raw)
    return isDraft(value) ? value : null
  } catch {
    return null
  }
}

/** 保存草稿并返回是否成功；失败（配额满、存储被禁用等）不影响编辑，由调用方提示用户。 */
export function saveDraft(storage: Pick<Storage, 'setItem'> | null, draft: Draft): boolean {
  if (!storage) return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

function isDraft(value: unknown): value is Draft {
  if (typeof value !== 'object' || value === null) return false
  const { code, language } = value as Partial<Draft>
  return typeof code === 'string' && typeof language === 'string'
}
