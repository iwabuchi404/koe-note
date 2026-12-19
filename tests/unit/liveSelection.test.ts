// @vitest-environment jsdom
/**
 * isLiveSelection - 録音ナビゲーション分離の判定
 *
 * - 非録音時は常に false
 * - 録音中・未選択なら true（フォールバック）
 * - 録音中セッションの選択時のみ true
 * - 過去の会話選択中は false（録音はバックグラウンド継続）
 */
import { describe, it, expect } from 'vitest'
import { isLiveSelection } from '@renderer/features/conversation/liveSelection'

describe('isLiveSelection', () => {
  it('非録音時は常に false', () => {
    expect(isLiveSelection(false, null, null)).toBe(false)
    expect(isLiveSelection(false, { kind: 'session', sessionId: 's1' }, 's1')).toBe(false)
  })

  it('録音中・未選択なら true（フォールバック）', () => {
    expect(isLiveSelection(true, null, 's1')).toBe(true)
    expect(isLiveSelection(true, null, null)).toBe(true)
  })

  it('録音中セッションを選択しているとき true', () => {
    expect(isLiveSelection(true, { kind: 'session', sessionId: 's1' }, 's1')).toBe(true)
  })

  it('録音中に過去の会話を選択しているとき false', () => {
    expect(isLiveSelection(true, { kind: 'session', sessionId: 'past' }, 's1')).toBe(false)
  })

  it('録音セッション id が不明（null）なら選択時は false', () => {
    expect(isLiveSelection(true, { kind: 'session', sessionId: 's1' }, null)).toBe(false)
  })

  it('旧形式の選択は false', () => {
    expect(isLiveSelection(true, { kind: 'legacy', key: 'k1' } as never, 's1')).toBe(false)
  })
})
