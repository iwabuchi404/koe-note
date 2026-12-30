/**
 * 録音ライフサイクル（1b-1）の純粋関数テスト
 * 状態遷移と操作可能条件が RecordingContext から独立して検証できること
 */
import { describe, it, expect } from 'vitest'
import {
  canTransition,
  canStartRecording,
  canRequestStop,
  isCapturing,
  isLifecycleBusy,
  phaseLabel,
  type RecordingPhase
} from '@renderer/features/recording/services/recordingLifecycle'

describe('録音ライフサイクルの状態遷移', () => {
  it('通常の遷移: idle → starting → recording → stopping → finalizing → idle', () => {
    expect(canTransition('idle', 'starting')).toBe(true)
    expect(canTransition('starting', 'recording')).toBe(true)
    expect(canTransition('recording', 'stopping')).toBe(true)
    expect(canTransition('stopping', 'finalizing')).toBe(true)
    expect(canTransition('finalizing', 'idle')).toBe(true)
  })

  it('開始失敗と開始中の停止要求の遷移', () => {
    expect(canTransition('starting', 'idle')).toBe(true)
    expect(canTransition('starting', 'stopping')).toBe(true)
  })

  it('不正な遷移は許可されない', () => {
    const illegal: Array<[RecordingPhase, RecordingPhase]> = [
      ['idle', 'recording'],
      ['idle', 'stopping'],
      ['recording', 'idle'],
      ['recording', 'starting'],
      ['finalizing', 'recording'],
      ['stopping', 'recording'],
      ['idle', 'finalizing']
    ]
    for (const [from, to] of illegal) {
      expect(canTransition(from, to)).toBe(false)
    }
  })
})

describe('操作可能条件', () => {
  it('新規録音は idle かつ未保存データがない場合のみ', () => {
    expect(canStartRecording('idle', false)).toBe(true)
    expect(canStartRecording('idle', true)).toBe(false)
    expect(canStartRecording('starting', false)).toBe(false)
    expect(canStartRecording('recording', false)).toBe(false)
    expect(canStartRecording('stopping', false)).toBe(false)
    expect(canStartRecording('finalizing', false)).toBe(false)
  })

  it('停止要求は idle 以外で受け付ける（停止中・確定中は共有）', () => {
    expect(canRequestStop('idle')).toBe(false)
    expect(canRequestStop('starting')).toBe(true)
    expect(canRequestStop('recording')).toBe(true)
    expect(canRequestStop('stopping')).toBe(true)
    expect(canRequestStop('finalizing')).toBe(true)
  })

  it('キャプチャ中なのは recording のみ', () => {
    expect(isCapturing('recording')).toBe(true)
    expect(isCapturing('stopping')).toBe(false)
    expect(isLifecycleBusy('idle')).toBe(false)
    expect(isLifecycleBusy('finalizing')).toBe(true)
  })

  it('利用者向け表示: 停止中と保存中を区別できる', () => {
    expect(phaseLabel('starting')).toBe('録音を開始しています')
    expect(phaseLabel('recording')).toBe('録音中')
    expect(phaseLabel('stopping')).toBe('録音を停止しています')
    expect(phaseLabel('finalizing')).toBe('音声を保存しています')
    expect(phaseLabel('idle')).toBe('')
  })
})
