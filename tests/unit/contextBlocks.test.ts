/**
 * contextBlocks - 右ペイン「コンテキストノート」のデータモデル
 *
 * 固定する挙動:
 *   - meta.contextPacks が無い旧データは marks/memo から非破壊で既定パックを合成する
 *   - contextPacks がある場合はサニタイズしてそのまま返す（壊れた要素は落とす）
 *   - deriveMarksFromPacks は important/decision の引用のみを印へ射影し開始秒でソートする
 *   - ブロック操作（追加/更新/移動/複製/削除）はすべてイミュータブル
 *   - resolveQuoteText は時間範囲で本文を引き、未解決時は fallbackText に退避する
 */
import { describe, it, expect } from 'vitest'
import {
  addBlock,
  deriveMarksFromPacks,
  duplicateBlock,
  moveBlock,
  moveBlockTo,
  removeBlock,
  resolveContextPacks,
  resolveQuoteText,
  updateBlock,
  type ContextBlock,
  type ContextPack,
  type MemoContextBlock,
  type QuoteContextBlock
} from '../../src/shared/contextBlocks'
import type { SessionMeta } from '../../src/shared/session'
import type { ConversationLine } from '../../src/shared/conversation'

const quote = (id: string, tag: QuoteContextBlock['tag'], start = 10, end = 20): QuoteContextBlock => ({
  id,
  type: 'quote',
  tag,
  start,
  end
})

const memo = (id: string, text: string): MemoContextBlock => ({
  id,
  type: 'memo',
  label: 'note',
  text
})

describe('resolveContextPacks', () => {
  it('contextPacks が無い旧データは marks/memo から既定パックを合成する', () => {
    const meta: SessionMeta = {
      memo: '会議メモ',
      marks: [
        { id: 'm1', kind: 'important', start: 60, end: 90 },
        { id: 'm2', kind: 'decision', start: 120, end: 150 }
      ]
    }
    const packs = resolveContextPacks(meta)
    expect(packs).toHaveLength(1)
    expect(packs[0].basePromptPreset).toBe('summary')
    expect(packs[0].blocks).toHaveLength(3)
    const quotes = packs[0].blocks.filter((b): b is QuoteContextBlock => b.type === 'quote')
    expect(quotes.map((q) => q.tag)).toEqual(['important', 'decision'])
    expect(quotes[0].start).toBe(60)
    const memoBlocks = packs[0].blocks.filter((b) => b.type === 'memo')
    expect(memoBlocks).toHaveLength(1)
    expect((memoBlocks[0] as MemoContextBlock).text).toBe('会議メモ')
  })

  it('meta が undefined でも空の既定パックを返す', () => {
    const packs = resolveContextPacks(undefined)
    expect(packs).toHaveLength(1)
    expect(packs[0].blocks).toEqual([])
  })

  it('contextPacks がある場合はそのまま返す（ID・順序保持）', () => {
    const meta: SessionMeta = {
      contextPacks: [{
        id: 'pack-x',
        basePromptPreset: 'decisions',
        blocks: [memo('b1', 'メモ'), quote('b2', 'question')]
      }]
    }
    const packs = resolveContextPacks(meta)
    expect(packs).toHaveLength(1)
    expect(packs[0].id).toBe('pack-x')
    expect(packs[0].basePromptPreset).toBe('decisions')
    expect(packs[0].blocks.map((b) => b.id)).toEqual(['b1', 'b2'])
  })

  it('壊れたブロック要素は落とし、不正なタグ/ラベルはデフォルトへ寄せる', () => {
    // 壊れた session.json を想定した不正値のため、型付きの ContextPack には乗らない
    const meta = {
      contextPacks: [{
        id: 'pack-x',
        basePromptPreset: 'invalid-preset',
        blocks: [
          { id: 'b1', type: 'memo', label: 'invalid', text: 'メモ' },
          { type: 'memo', text: 'id 無しは落とす' },
          { id: 'b2', type: 'quote', tag: 'bogus', start: 1, end: 2 },
          { id: 'b3', type: 'unknown' }
        ]
      }]
    } as unknown as SessionMeta
    const packs = resolveContextPacks(meta)
    expect(packs[0].basePromptPreset).toBe('summary')
    expect(packs[0].blocks).toHaveLength(2)
    expect((packs[0].blocks[0] as MemoContextBlock).label).toBe('note')
    expect((packs[0].blocks[1] as QuoteContextBlock).tag).toBe('none')
  })

  it('旧 marks のみで memo が無い場合は引用ブロックだけになる', () => {
    const meta: SessionMeta = { marks: [{ id: 'm1', kind: 'important', start: 0, end: 5 }] }
    const packs = resolveContextPacks(meta)
    expect(packs[0].blocks).toHaveLength(1)
    expect(packs[0].blocks[0].type).toBe('quote')
  })
})

describe('deriveMarksFromPacks', () => {
  it('important/decision/question の引用を印へ射影し、開始秒でソートする', () => {
    const packs: ContextPack[] = [{
      id: 'p',
      basePromptPreset: 'summary',
      blocks: [
        quote('q1', 'decision', 120, 130),
        memo('m1', 'メモ'),
        quote('q2', 'question', 60, 70),
        quote('q3', 'important', 10, 20),
        quote('q4', 'none', 200, 210)
      ]
    }]
    const marks = deriveMarksFromPacks(packs)
    // none 引用も kind='quote' として射影する（本文ハイライトと「外す」到達のため）
    expect(marks).toEqual([
      { id: 'q3', kind: 'important', start: 10, end: 20 },
      { id: 'q2', kind: 'question', start: 60, end: 70 },
      { id: 'q1', kind: 'decision', start: 120, end: 130 },
      { id: 'q4', kind: 'quote', start: 200, end: 210 }
    ])
  })

  it('空配列なら空を返す', () => {
    expect(deriveMarksFromPacks([])).toEqual([])
  })
})

describe('ブロック操作（イミュータブル）', () => {
  const base: ContextBlock[] = [memo('a', 'A'), quote('b', 'important'), memo('c', 'C')]

  it('addBlock は末尾へ追加し元配列を変えない', () => {
    const next = addBlock(base, memo('d', 'D'))
    expect(next.map((b) => b.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(base).toHaveLength(3)
  })

  it('updateBlock は対象だけ patch する', () => {
    const next = updateBlock(base, 'a', { text: 'A2' })
    expect((next[0] as MemoContextBlock).text).toBe('A2')
    expect((base[0] as MemoContextBlock).text).toBe('A')
  })

  it('moveBlock は上下に移動し、端では変化しない', () => {
    expect(moveBlock(base, 'b', -1).map((b) => b.id)).toEqual(['b', 'a', 'c'])
    expect(moveBlock(base, 'b', 1).map((b) => b.id)).toEqual(['a', 'c', 'b'])
    expect(moveBlock(base, 'a', -1).map((b) => b.id)).toEqual(['a', 'b', 'c'])
    expect(moveBlock(base, 'c', 1).map((b) => b.id)).toEqual(['a', 'b', 'c'])
  })

  it('moveBlockTo は任意位置へ移動し、範囲外はクランプする', () => {
    expect(moveBlockTo(base, 'c', 0).map((b) => b.id)).toEqual(['c', 'a', 'b'])
    expect(moveBlockTo(base, 'a', 2).map((b) => b.id)).toEqual(['b', 'c', 'a'])
    expect(moveBlockTo(base, 'a', 99).map((b) => b.id)).toEqual(['b', 'c', 'a'])
    expect(moveBlockTo(base, 'c', -5).map((b) => b.id)).toEqual(['c', 'a', 'b'])
    expect(moveBlockTo(base, 'missing', 1).map((b) => b.id)).toEqual(['a', 'b', 'c'])
    expect(base.map((b) => b.id)).toEqual(['a', 'b', 'c'])
  })

  it('duplicateBlock は直後へ複製を挿入する', () => {
    const next = duplicateBlock(base, 'b', 'b-copy')
    expect(next.map((b) => b.id)).toEqual(['a', 'b', 'b-copy', 'c'])
    expect((next[2] as QuoteContextBlock).tag).toBe('important')
  })

  it('removeBlock は対象を除去する', () => {
    expect(removeBlock(base, 'b').map((b) => b.id)).toEqual(['a', 'c'])
  })
})

describe('resolveQuoteText', () => {
  const lines: ConversationLine[] = [
    { start: 0, end: 10, text: '一行目', speaker: 'me', sourceId: 'microphone' },
    { start: 10, end: 20, text: '二行目', speaker: 'other', sourceId: 'desktop' },
    { start: 20, end: 30, text: '三行目', speaker: 'me', sourceId: 'microphone' }
  ]

  it('時間範囲に重なる行のテキストを返す', () => {
    const block = quote('q', 'important', 10, 20)
    const resolved = resolveQuoteText(block, lines)
    expect(resolved.text).toBe('二行目')
    expect(resolved.firstLine?.start).toBe(10)
  })

  it('複数行にまたがる場合はスペース結合する', () => {
    const block = quote('q', 'important', 5, 25)
    const resolved = resolveQuoteText(block, lines)
    expect(resolved.text).toContain('一行目')
    expect(resolved.text).toContain('二行目')
  })

  it('本文が無い場合は fallbackText に退避する', () => {
    const block: QuoteContextBlock = { ...quote('q', 'important', 500, 510), fallbackText: '退避テキスト' }
    const resolved = resolveQuoteText(block, lines)
    expect(resolved.text).toBe('退避テキスト')
    expect(resolved.firstLine).toBeNull()
  })

  it('本文も fallback も無ければ空文字を返す', () => {
    const resolved = resolveQuoteText(quote('q', 'important', 500, 510), lines)
    expect(resolved.text).toBe('')
  })
})
