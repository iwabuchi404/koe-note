// @vitest-environment jsdom
/**
 * 修正3: 終了保護への未保存状態同期の回帰テスト
 *
 * 担保する不変条件:
 * - 録音中は未保存音声ありとして main に同期される
 * - 保存失敗で保持している間は同期が true のまま
 * - drain・確定すれば false に戻り正常終了できる
 * - transcript の保存失敗だけでは終了保護が働かない
 *   （音声原本は保存済みで、終了しても音声は失われないため）
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import type { ChunkReadyEvent, RecordingStats } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkTranscriptionResult } from '@shared/types'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import React from 'react'

const serviceState = vi.hoisted(() => ({
  instances: [] as Array<{
    onChunkReady: (event: ChunkReadyEvent) => Promise<void>
    onError: (error: Error) => void
    onStatsUpdate: (stats: RecordingStats) => void
    onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>
    onTranscriptionProgress: (progress: unknown) => void
    setTranscriptionConfig: ReturnType<typeof vi.fn>
    setChunkSizeThreshold: ReturnType<typeof vi.fn>
    setChunkingConfig: ReturnType<typeof vi.fn>
    setOutputFormat: ReturnType<typeof vi.fn>
    startWithConfig: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }>
}))

vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', () => ({
  AudioWorkletRecordingService: class {
    onChunkReady: (event: ChunkReadyEvent) => Promise<void>
    onError: (error: Error) => void
    onStatsUpdate: (stats: RecordingStats) => void
    onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>
    onTranscriptionProgress: (progress: unknown) => void
    setTranscriptionConfig = vi.fn()
    setChunkSizeThreshold = vi.fn()
    setChunkingConfig = vi.fn()
    setOutputFormat = vi.fn()
    startWithConfig = vi.fn().mockResolvedValue(undefined)
    stop = vi.fn().mockResolvedValue(new Blob(['final']))
    getCaptureStartTime = vi.fn().mockReturnValue(0)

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
      serviceState.instances.push(this)
    }
  }
}))

const sessionStore = vi.hoisted(() => ({
  createSession: vi.fn(),
  appendChunk: vi.fn(),
  updateSession: vi.fn(),
  saveTranscript: vi.fn()
}))

vi.mock('@renderer/features/recording/services/IpcSessionStore', () => ({
  IpcSessionStore: class {
    createSession = sessionStore.createSession
    appendChunk = sessionStore.appendChunk
    updateSession = sessionStore.updateSession
    saveTranscript = sessionStore.saveTranscript
  }
}))

type Ctx = ReturnType<typeof useRecordingContext>
const probe: { ctx: Ctx | null } = { ctx: null }

const Probe: React.FC = () => {
  probe.ctx = useRecordingContext()
  return null
}

const renderProvider = async () => {
  await act(async () => {
    render(
      <RecordingProvider>
        <Probe />
      </RecordingProvider>
    )
  })
}

const makeConfig = (): AdvancedRecordingConfig => ({
  recordingSettings: {
    source: 'microphone',
    deviceId: undefined,
    chunkSize: 64,
    chunkDuration: 3.0,
    chunkSizeMode: 'duration',
    format: 'mp3'
  },
  transcriptionSettings: {
    enabled: true,
    serverUrl: 'ws://localhost:8770',
    language: 'ja',
    model: 'small'
  }
})

const lastService = () => serviceState.instances[serviceState.instances.length - 1]

const emitChunk = async (chunkNumber: number, size = 100) => {
  await act(async () => {
    await lastService().onChunkReady({
      chunk: new Blob([new Uint8Array(size)]),
      chunkNumber,
      timestamp: Date.now(),
      size
    })
  })
}

/** 直近の同期値を返す */
const lastSyncValue = (): boolean | undefined => {
  const mock = window.electronAPI.setUnsavedAudioState as ReturnType<typeof vi.fn>
  const calls = mock.mock.calls
  return calls.length > 0 ? calls[calls.length - 1][0] : undefined
}

const flush = async (ms = 300) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

describe('修正3: 終了保護への未保存状態の同期', () => {
  beforeEach(() => {
    serviceState.instances = []
    vi.clearAllMocks()
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.wav' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    // clearAllMocks では実装が残るが、他テストとの汚染を避けるため明示する
    ;(window.electronAPI.setUnsavedAudioState as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    probe.ctx = null
  })

  afterEach(() => {})

  it('録音中は未保存ありと同期され、停止・確定すれば解除される', async () => {
    await renderProvider()
    // 初期状態は未保存なし
    expect(lastSyncValue()).toBe(false)

    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    // 録音中はキューが空でも保護される（未取得の音声が存在するため）
    expect(lastSyncValue()).toBe(true)

    await emitChunk(1)
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1000)

    // drain・確定が済めば未保存なしに戻り正常終了できる
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
    expect(lastSyncValue()).toBe(false)
  }, 15000)

  it('保存失敗で保持している間は true のまま、回復すれば false になる', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    // 1回だけ失敗させて保持状態を作る
    let failing = true
    sessionStore.appendChunk.mockImplementation(() =>
      failing ? Promise.reject(new Error('disk full')) : Promise.resolve({ file: 'x' })
    )
    await emitChunk(1)
    await flush(300)
    // 再試行中も未保存音声は保持されている
    expect(lastSyncValue()).toBe(true)

    // 停止: バックグラウンド再試行中も true のまま
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(500)
    expect(lastSyncValue()).toBe(true)

    // 回復させると drain して確定し、false に戻る
    failing = false
    await flush(4500)
    expect(lastSyncValue()).toBe(false)
  }, 15000)

  it('transcript の保存失敗だけでは終了保護が働かない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    // 音声保存は成功、transcript 保存だけ失敗
    sessionStore.saveTranscript.mockRejectedValue(new Error('disk full'))
    await emitChunk(1)
    await act(async () => {
      await lastService().onTranscriptionResult({
        sourceId: 'microphone',
        chunkNumber: 1,
        text: 'テスト',
        segments: []
      } as unknown as ChunkTranscriptionResult)
    })

    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1500)

    // transcript の失敗は記録されるが…
    // （音声原本は保存済みなので終了しても音声は失われない）
    // 終了保護は false に戻っている
    expect(lastSyncValue()).toBe(false)
  }, 15000)
})
