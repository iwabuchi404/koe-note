/**
 * 全文検索の共有ロジック（MT-2）
 *
 * - makeSnippet: マッチ前後の抜粋（…付き・大小無視）
 * - findSegmentHits: セグメント列から本文ヒットを列挙
 * - findHitLineIndex: 行ジャンプ先の表示行を開始秒の近さで解決
 */
import { describe, it, expect } from 'vitest'
import {
  findHitLineIndex,
  findSegmentHits,
  makeSnippet
} from '@shared/conversationSearch'

describe('makeSnippet', () => {
  it('中央付近のマッチは前後に … を付ける', () => {
    const text = 'あ'.repeat(50) + '予算の確認' + 'い'.repeat(50)
    const snippet = makeSnippet(text, '予算')!
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet).toContain('予算の確認')
  })

  it('先頭マッチは前方の … を付けない', () => {
    const snippet = makeSnippet('予算会議の議事録です', '予算')!
    expect(snippet).toBe('予算会議の議事録です')
  })

  it('大小文字を無視してマッチする', () => {
    expect(makeSnippet('Hello World', 'hello')).toBe('Hello World')
  })

  it('マッチしなければ null', () => {
    expect(makeSnippet('関係ないテキスト', '予算')).toBeNull()
  })
})

describe('findSegmentHits', () => {
  const segments = [
    { start: 0, text: '今日の議題は予算です' },
    { start: 4, text: 'マーケティング費用' },
    { start: 8, text: '来期の予算配分を確認' }
  ]

  it('マッチしたセグメントの index・start・transcriptId を保持する', () => {
    const hits = findSegmentHits('予算', segments, 'live-001', 'microphone')
    expect(hits).toHaveLength(2)
    expect(hits[0]).toMatchObject({
      where: 'body',
      transcriptId: 'live-001',
      sourceId: 'microphone',
      segmentIndex: 0,
      start: 0
    })
    expect(hits[1]).toMatchObject({ segmentIndex: 2, start: 8 })
  })

  it('マッチなしは空配列', () => {
    expect(findSegmentHits('存在しない', segments)).toHaveLength(0)
  })
})

describe('findHitLineIndex', () => {
  const lines = [
    { start: 0, sourceId: 'microphone' },
    { start: 4, sourceId: 'desktop' },
    { start: 8, sourceId: 'microphone' }
  ]

  it('開始秒が最も近い行を返す', () => {
    expect(findHitLineIndex(lines, { start: 8.5 })).toBe(2)
    expect(findHitLineIndex(lines, { start: 4.1 })).toBe(1)
  })

  it('sourceId 指定時はそのソースの行に限定する', () => {
    expect(findHitLineIndex(lines, { start: 4.9, sourceId: 'microphone' })).toBe(2)
  })

  it('対象がなければ -1', () => {
    expect(findHitLineIndex([], { start: 1 })).toBe(-1)
    expect(findHitLineIndex(lines, { start: 1, sourceId: 'camera' })).toBe(-1)
  })
})
