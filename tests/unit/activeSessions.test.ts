/**
 * 使用中セッションの削除保護（1b-2）
 *
 * - 録音系音源のセッションは作成時に保護され、確定・中断で解除される
 * - インポート（imported のみ）は保護されない
 * - レジストリはプロセス内メモリなので過去セッションを永久にロックしない
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  protectSession,
  releaseSession,
  isSessionProtected,
  isRecordingSessionSources,
  resetProtectedSessions
} from '@main/services/activeSessions'

describe('使用中セッションの保護レジストリ', () => {
  beforeEach(() => {
    resetProtectedSessions()
  })

  it('保護したセッションは使用中と判定され、解除すると削除できる', () => {
    expect(isSessionProtected('s1')).toBe(false)
    protectSession('s1')
    expect(isSessionProtected('s1')).toBe(true)
    // 無関係なセッションは影響を受けない
    expect(isSessionProtected('s2')).toBe(false)
    releaseSession('s1')
    expect(isSessionProtected('s1')).toBe(false)
  })

  it('解除は冪等で、二重保護しても1回の解除で終わる', () => {
    protectSession('s1')
    protectSession('s1')
    releaseSession('s1')
    expect(isSessionProtected('s1')).toBe(false)
    // 未登録の解除は何もしない
    releaseSession('s-unknown')
  })

  it('録音系音源を含むセッションだけ保護対象になる', () => {
    expect(isRecordingSessionSources([{ kind: 'microphone' }])).toBe(true)
    expect(isRecordingSessionSources([{ kind: 'desktop' }])).toBe(true)
    expect(isRecordingSessionSources([{ kind: 'microphone' }, { kind: 'desktop' }])).toBe(true)
    // インポート専用のセッションは保護しない（既存の取り込み経路に影響させない）
    expect(isRecordingSessionSources([{ kind: 'imported' }])).toBe(false)
  })
})
