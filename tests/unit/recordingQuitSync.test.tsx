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

interface SyncState {
  phase: string
  pendingAudioCount: number
  saveHealth: string
}

/** 直近の同期値を返す */
const lastSyncValue = (): SyncState | undefined => {
  const mock = window.electronAPI.setUnsavedAudioState as ReturnType<typeof vi.fn>
  const calls = mock.mock.calls
  return calls.length > 0 ? (calls[calls.length - 1][0] as SyncState) : undefined
}

/** main からの終了時動作要求を発火する */
const emitQuitAction = (action: 'stopAndSave' | 'retrySave') => {
  const mock = window.electronAPI.onQuitAction as ReturnType<typeof vi.fn>
  const callback = mock.mock.calls[0]?.[0] as ((a: string) => void) | undefined
  callback?.(action)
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
    // 初期状態は idle で未保存なし
    expect(lastSyncValue()).toMatchObject({ phase: 'idle', pendingAudioCount: 0 })

    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    // 録音中は phase が recording として同期される
    expect(lastSyncValue()).toMatchObject({ phase: 'recording' })

    await emitChunk(1)
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1000)

    // drain・確定が済めば idle・未保存なしに戻り正常終了できる
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
    expect(lastSyncValue()).toMatchObject({ phase: 'idle', pendingAudioCount: 0 })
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
    expect(lastSyncValue()?.pendingAudioCount).toBeGreaterThan(0)

    // 停止: バックグラウンド再試行中も未保存のまま
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(500)
    expect(lastSyncValue()?.pendingAudioCount).toBeGreaterThan(0)

    // 回復させると drain して確定し、idle・未保存なしに戻る
    failing = false
    await flush(4500)
    expect(lastSyncValue()).toMatchObject({ phase: 'idle', pendingAudioCount: 0 })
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
    // 終了保護の対象状態にはならない
    expect(lastSyncValue()).toMatchObject({ phase: 'idle', pendingAudioCount: 0 })
  }, 15000)

  it('main からの停止と保存の要求で通常の停止処理が実行される', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)

    // 終了フローからの要求は通常の停止経路を通る（二重停止にならない）
    await act(async () => {
      emitQuitAction('stopAndSave')
    })
    await flush(1000)

    expect(lastService().stop).toHaveBeenCalled()
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
    expect(lastSyncValue()).toMatchObject({ phase: 'idle', pendingAudioCount: 0 })
  }, 15000)

  it('main からの保存再試行の要求で保持データの保存が再開される', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    // 保存を恒久失敗させて対応待ちにする
    sessionStore.appendChunk.mockImplementation(() => Promise.reject(new Error('disk full')))
    await emitChunk(1)
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1000)
    // 未保存が保持されている
    expect(lastSyncValue()?.pendingAudioCount).toBeGreaterThan(0)

    // 保存先の問題が解消したとして、終了フローから再試行を要求する
    sessionStore.appendChunk.mockImplementation(() => Promise.resolve({ file: 'x' }))
    const callsBefore = sessionStore.appendChunk.mock.calls.length
    await act(async () => {
      emitQuitAction('retrySave')
    })
    await flush(2000)

    // 保持データの保存が再開され、完了すれば終了できる状態に戻る
    expect(sessionStore.appendChunk.mock.calls.length).toBeGreaterThan(callsBefore)
    expect(lastSyncValue()).toMatchObject({ phase: 'idle', pendingAudioCount: 0 })
  }, 15000)
})
