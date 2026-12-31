/**
 * AudioWorkletRecordingService のテスト用モック
 *
 * vi.mock ファクトリから参照して使う:
 *   vi.mock('.../AudioWorkletRecordingService', () => ({
 *     AudioWorkletRecordingService: MockAudioWorkletRecordingService
 *   }))
 *
 * mockAudioWorklet.mode で startWithConfig の結果を制御する:
 *   'resolve' … 即成功 / 'reject' … 失敗 / 'pending' … resolvePendingStarts まで保留
 */
import { vi } from 'vitest'
import type { ChunkReadyEvent, RecordingStats } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkTranscriptionResult } from '@shared/types'

export const mockAudioWorklet = {
  mode: 'resolve' as 'resolve' | 'reject' | 'pending',
  pending: [] as Array<{ resolve: () => void; reject: (error: Error) => void }>,
  instances: [] as MockAudioWorkletRecordingService[],
  /** 全インスタンス共通のキャプチャ開始時刻。0 は未設定（呼び出し側がフォールバックする） */
  captureStartTime: 0
}

/** pending 中の startWithConfig を全て解決する */
export const resolvePendingStarts = (): void => {
  mockAudioWorklet.pending.splice(0).forEach((p) => p.resolve())
}

/** pending 中の startWithConfig を1件だけ解決/拒否する（順序制御用） */
export const resolveNextPendingStart = (): void => {
  mockAudioWorklet.pending.shift()?.resolve()
}
export const rejectNextPendingStart = (error: Error): void => {
  mockAudioWorklet.pending.shift()?.reject(error)
}

export class MockAudioWorkletRecordingService {
  onChunkReady: (event: ChunkReadyEvent) => Promise<void>
  onError: (error: Error) => void
  onStatsUpdate: (stats: RecordingStats) => void
  onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>
  onTranscriptionProgress: (progress: unknown) => void
  setTranscriptionConfig = vi.fn()
  setChunkSizeThreshold = vi.fn()
  setChunkingConfig = vi.fn()
  setOutputFormat = vi.fn()
  startWithConfig = vi.fn().mockImplementation(() => {
    if (mockAudioWorklet.mode === 'reject') return Promise.reject(new Error('start failed'))
    if (mockAudioWorklet.mode === 'pending') {
      return new Promise<void>((resolve, reject) => mockAudioWorklet.pending.push({ resolve, reject }))
    }
    return Promise.resolve(undefined)
  })
  stop = vi.fn().mockResolvedValue(new Blob(['final']))
  getCaptureStartTime = vi.fn().mockImplementation(() => mockAudioWorklet.captureStartTime)

  constructor(
    onChunkReady: (event: ChunkReadyEvent) => Promise<void>,
    onError: (error: Error) => void,
    onStatsUpdate: (stats: RecordingStats) => void,
    onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>,
    onTranscriptionProgress: (progress: unknown) => void
  ) {
    this.onChunkReady = onChunkReady
    this.onError = onError
    this.onStatsUpdate = onStatsUpdate
    this.onTranscriptionResult = onTranscriptionResult
    this.onTranscriptionProgress = onTranscriptionProgress
    mockAudioWorklet.instances.push(this)
  }
}

export const resetMockAudioWorklet = (): void => {
  mockAudioWorklet.mode = 'resolve'
  mockAudioWorklet.pending = []
  mockAudioWorklet.instances = []
  mockAudioWorklet.captureStartTime = 0
}
