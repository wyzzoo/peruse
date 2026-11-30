import { describe, expect, it } from 'vitest'
import {
  MAX_CONVERSATIONS,
  appendConversation,
  conversationTitle,
  loadConversations,
  newConversation,
  saveConversations,
  type Conversation,
} from './conversations'
import type { Turn } from './request'

function turn(question: string): Turn {
  return { question, focus: { kind: 'line', line: 1 }, code: null, answer: '回答', mode: 'ask' }
}

function conversation(id: string, questions: string[] = []): Conversation {
  return { id, createdAt: 1_700_000_000, turns: questions.map(turn) }
}

function memoryStorage() {
  const entries = new Map<string, string>()
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
  }
}

describe('loadConversations', () => {
  it('没存过时得到空列表，且没有选中的会话', () => {
    expect(loadConversations({ getItem: () => null })).toEqual({ currentId: null, items: [] })
  })

  it('存过什么就读出什么，包括当前选中的会话', () => {
    const storage = memoryStorage()
    const items = [conversation('a', ['第一问', '追问']), conversation('b', ['另一段'])]
    saveConversations(storage, { currentId: 'a', items })

    expect(loadConversations(storage)).toEqual({ currentId: 'a', items })
  })

  it('内容不是合法 JSON 时得到空列表', () => {
    expect(loadConversations({ getItem: () => '{not json' })).toEqual({ currentId: null, items: [] })
  })

  it('结构不对的会话被丢掉，其余照常读出', () => {
    const broken = {
      currentId: 'b',
      items: [
        { id: 'a', createdAt: 1, turns: '不是数组' },
        { id: 'b', createdAt: 1, turns: [{ question: '好的', focus: null, code: null }] },
        { id: 'c', createdAt: 1, turns: [{ question: 42, focus: null, code: null }] },
      ],
    }
    const storage = { getItem: () => JSON.stringify(broken) }

    const loaded = loadConversations(storage)

    expect(loaded.currentId).toBe('b')
    expect(loaded.items.map((item) => item.id)).toEqual(['b'])
  })

  it('当前会话不在列表里时视为没有选中', () => {
    const storage = {
      getItem: () => JSON.stringify({ currentId: 'missing', items: [conversation('a', ['问'])] }),
    }

    expect(loadConversations(storage).currentId).toBeNull()
  })

  it('带着选区焦点和代码快照的轮次原样读回', () => {
    const storage = memoryStorage()
    const items: Conversation[] = [
      {
        id: 'a',
        createdAt: 1,
        turns: [
          {
            question: '选中了什么',
            focus: { kind: 'selection', startLine: 2, endLine: 5 },
            code: { language: 'rust', text: 'fn main() {}' },
            answer: '回答',
            mode: 'ask',
          },
        ],
      },
    ]
    saveConversations(storage, { currentId: 'a', items })

    expect(loadConversations(storage)).toEqual({ currentId: 'a', items })
  })

  it('焦点或代码快照结构不对的轮次，所在的会话被丢掉', () => {
    const items: unknown[] = [
      conversation('a', ['好的']),
      {
        id: 'b',
        createdAt: 1,
        turns: [{ question: '坏焦点', focus: { kind: 'selection', startLine: 1 }, code: null }],
      },
      {
        id: 'c',
        createdAt: 1,
        turns: [{ question: '坏快照', focus: null, code: { language: 'rust' } }],
      },
    ]
    const storage = { getItem: () => JSON.stringify({ currentId: null, items }) }

    expect(loadConversations(storage).items.map((item) => item.id)).toEqual(['a'])
  })

  it('旧版本存的轮次没有 mode，读出来是提问', () => {
    // 旧版本存的形状：轮次里没有 mode，也没有应用状态。
    const legacyTurn = { question: '旧轮次', focus: { kind: 'line', line: 1 }, code: null, answer: '回答' }
    const storage = {
      getItem: () => JSON.stringify({ currentId: 'a', items: [{ id: 'a', createdAt: 1, turns: [legacyTurn] }] }),
    }

    const loaded = loadConversations(storage)

    expect(loaded.items[0].turns[0].mode).toBe('ask')
    expect(loaded.items[0].turns[0].edit).toBeUndefined()
  })

  it('改代码轮次连同它的应用状态原样读回', () => {
    const storage = memoryStorage()
    const items: Conversation[] = [
      {
        id: 'a',
        createdAt: 1,
        turns: [{ ...turn('生成一个 hello world'), mode: 'edit', edit: 'applied' }],
      },
    ]
    saveConversations(storage, { currentId: 'a', items })

    const loaded = loadConversations(storage).items[0].turns[0]
    expect(loaded.mode).toBe('edit')
    expect(loaded.edit).toBe('applied')
  })

  it('mode 或应用状态的取值不对时，所在的会话被丢掉', () => {
    const items: unknown[] = [
      conversation('a', ['好的']),
      { id: 'b', createdAt: 1, turns: [{ ...turn('坏模式'), mode: 'generate' }] },
      { id: 'c', createdAt: 1, turns: [{ ...turn('坏状态'), mode: 'edit', edit: 'maybe' }] },
      { id: 'd', createdAt: 1, turns: [{ ...turn('提问带状态'), edit: 'applied' }] },
    ]
    const storage = { getItem: () => JSON.stringify({ currentId: null, items }) }

    expect(loadConversations(storage).items.map((item) => item.id)).toEqual(['a'])
  })

  it('没有可用存储时得到空列表', () => {
    expect(loadConversations(null)).toEqual({ currentId: null, items: [] })
  })
})

describe('saveConversations', () => {
  it('保存失败时返回 false 而不是抛异常', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }

    expect(saveConversations(storage, { currentId: null, items: [] })).toBe(false)
  })

  it('没有可用存储时返回 false', () => {
    expect(saveConversations(null, { currentId: null, items: [] })).toBe(false)
  })
})

describe('appendConversation', () => {
  it('追加到末尾', () => {
    const items = [conversation('a', ['问'])]

    expect(appendConversation(items, conversation('b', ['新问'])).map((item) => item.id)).toEqual([
      'a',
      'b',
    ])
  })

  it('超过上限时丢掉最早的，只留最近的一段', () => {
    const items = Array.from({ length: MAX_CONVERSATIONS }, (_, index) =>
      conversation(String(index), ['问']),
    )

    const next = appendConversation(items, conversation('最新', ['新问']))

    expect(next).toHaveLength(MAX_CONVERSATIONS)
    expect(next.at(-1)?.id).toBe('最新')
    expect(next[0].id).toBe('1')
  })
})

describe('conversationTitle', () => {
  it('用第一个问题当标题', () => {
    expect(conversationTitle(conversation('a', ['这个函数做什么', '追问']))).toBe('这个函数做什么')
  })

  it('长问题截断并加省略号', () => {
    const long = '很'.repeat(40)

    expect(conversationTitle(conversation('a', [long]))).toBe(`${'很'.repeat(24)}…`)
  })

  it('还没有提问时叫“新会话”', () => {
    expect(conversationTitle(conversation('a'))).toBe('新会话')
  })
})

describe('newConversation', () => {
  it('每次得到不同的 id，且还没有轮次', () => {
    const first = newConversation()
    const second = newConversation()

    expect(first.id).not.toBe(second.id)
    expect(first.turns).toEqual([])
  })
})
