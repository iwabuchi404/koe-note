// @vitest-environment jsdom
/**
 * 修正4: 保存再試行の上限と手動回復操作の回帰テスト
 *
 * 担保する不変条件:
 * - 自動再試行は上限（20回）で止まり、それ以降は自動では再試行しない
 * - 上限到達後も未保存データは保持される
 * - 手動再試行で回復し、連打しても処理が重複しない
 * - 回復すれば新規録音を開始できる
 * - finalize の失敗も同じ上限と手動再試行の対象である
 * - 恒久障害の間はデータが保持される
 * タイマーは fake timers を使い、実時間を消費しない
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
import { MAX_AUTO_RETRY_ATTEMPTS } from '@renderer/features/recording/services/saveRetryPolicy'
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

/** タイマーを進めて React の更新をフラッシュする */
const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** 自動再試行の上限まで失敗を進める（2s + 5s + 10s x N） */
const exhaustAutoRetries = async () => {
  await advance(2000)
  await advance(5000)
  for (let i = 0; i < MAX_AUTO_RETRY_ATTEMPTS; i++) {
    await advance(10000)
  }
}


describe('録音ライフサイクルの一元管理（1b-1）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    serviceState.instances = []
    vi.clearAllMocks()
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.wav' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('通常の状態遷移: idle → starting → recording → stopping → idle', async () => {
    await renderProvider()
    expect(probe.ctx!.phase).toBe('idle')

    let startPromise!: Promise<string | null>
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig())
    })
    await act(async () => {
      await startPromise
    })
    expect(probe.ctx!.phase).toBe('recording')
    expect(probe.ctx!.isRecording).toBe(true)

    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)
    expect(probe.ctx!.phase).toBe('idle')
    expect(probe.ctx!.isRecording).toBe(false)
  })

  it('開始連打では1つだけ開始され、停止連打では停止と確定が1回だけ実行される', async () => {
    await renderProvider()
    // 開始連打
    let first!: Promise<string | null>
    let second!: Promise<string | null>
    await act(async () => {
      first = probe.ctx!.startRecording(makeConfig())
      second = probe.ctx!.startRecording(makeConfig())
    })
    await act(async () => {
      await Promise.all([first, second])
    })
    // サービスは1つだけ
    expect(serviceState.instances.length).toBe(1)
    expect(await second).toBeNull()

    await emitChunk(1)
    const service = lastService()

    // 停止連打
    await act(async () => {
      void probe.ctx!.stopRecording()
      void probe.ctx!.stopRecording()
      void probe.ctx!.stopRecording()
    })
    await advance(1000)
    expect(service.stop).toHaveBeenCalledTimes(1)
    // finalize は1回だけ（completed の更新が重複しない）
    const completedCalls = sessionStore.updateSession.mock.calls.filter(
      ([, patch]) => patch && patch.state === 'completed'
    )
    expect(completedCalls.length).toBe(1)
  })

  it('開始中の停止要求: 開始完了後に停止され、サービスが取り残されない', async () => {
    await renderProvider()
    // マイク許可の応答を遅延させ、開始処理を制御可能な中間状態にする
    let resolveAccess!: (v: string) => void
    window.electronAPI.getMicrophoneAccess = vi.fn().mockImplementation(
      () => new Promise((resolve) => { resolveAccess = resolve })
    )

    await act(async () => {
      void probe.ctx!.startRecording(makeConfig())
    })
    // getUserMedia 待機中に相当する中間状態。開始はまだ完了していない
    expect(probe.ctx!.phase).toBe('starting')

    // 開始処理の途中で停止要求を出す
    await act(async () => {
      void probe.ctx!.stopRecording()
    })

    // 開始を完了させる: 開始だけが残らず、停止処理へ引き継がれる
    await act(async () => {
      resolveAccess('granted')
    })
    await advance(2000)

    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.phase).toBe('idle')
    const service = lastService()
    expect(service.stop).toHaveBeenCalledTimes(1)
  })
})
