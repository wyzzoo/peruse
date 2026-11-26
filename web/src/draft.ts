export interface Draft {
  code: string
  language: string
}

export const DEFAULT_LANGUAGE = 'plaintext'

const STORAGE_KEY = 'peruse.draft'

/** 读取草稿；没存过或存的内容已损坏时返回 null，调用方回退到空草稿。 */
export function loadDraft(storage: Pick<Storage, 'getItem'>): Draft | null {
  const raw = storage.getItem(STORAGE_KEY)
  if (raw === null) return null
  try {
    const value: unknown = JSON.parse(raw)
    return isDraft(value) ? value : null
  } catch {
    return null
  }
}

export function saveDraft(storage: Pick<Storage, 'setItem'>, draft: Draft): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(draft))
  } catch {
    // 存不下（配额满、隐私模式等）不影响编辑，只是刷新后草稿不再保留。
  }
}

function isDraft(value: unknown): value is Draft {
  if (typeof value !== 'object' || value === null) return false
  const { code, language } = value as Partial<Draft>
  return typeof code === 'string' && typeof language === 'string'
}
