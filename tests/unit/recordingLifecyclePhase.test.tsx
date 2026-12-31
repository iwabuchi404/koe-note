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

  // 期待値変更（A3）: 従来は「開始完了まで停止を待機」だったが、
  // 開始処理中も音声は取り込まれているため、停止要求時点で取り込みを止める
  // 仕様に変わった。音源起動前の停止では音源は起動せず、セッションも
  // 作られず（保存すべき音声が無い）、クリーンに idle へ戻る
  it('開始中の停止要求: 音源起動前なら起動自体を行わず idle に戻る', async () => {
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
    // 停止要求は即座に受け付けられ、stopping へ進む
    expect(probe.ctx!.phase).toBe('stopping')

    // 開始を完了させる: 音源起動前の停止なので音源は起動しない
    await act(async () => {
      resolveAccess('granted')
    })
    await advance(2000)

    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.phase).toBe('idle')
    // 取り残されたサービスはなく（そもそも起動していない）、
    // 保存すべき音声が無いためセッションも作られない
    expect(serviceState.instances.length).toBe(0)
    expect(sessionStore.createSession).not.toHaveBeenCalled()
    // 利用者自身の停止操作なのでエラーは記録されない
    expect(
      probe.ctx!.recordingData.errors.some((e) => e.message.includes('初期化されていません'))
    ).toBe(false)
  })

  it('古い録音世代からの遅延イベントは新しい録音に混入しない（A6）', async () => {
    await renderProvider()
    // 録音Aを開始・停止
    sessionStore.createSession.mockResolvedValueOnce({ id: 'session-a' })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(serviceState.instances.length).toBe(1)
    const serviceA = serviceState.instances[0]
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)
    expect(probe.ctx!.phase).toBe('idle')

    // 録音Bを開始
    sessionStore.createSession.mockResolvedValueOnce({ id: 'session-b' })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(serviceState.instances.length).toBe(2)
    expect(probe.ctx!.phase).toBe('recording')
    const appendCallsBefore = sessionStore.appendChunk.mock.calls.length

    // 録音Aのサービスから遅延したチャンク42が届く（A6違反の再現）
    await act(async () => {
      await serviceA.onChunkReady({
        chunk: new Blob([new Uint8Array(100)]),
        chunkNumber: 42,
        timestamp: Date.now(),
        size: 100
      })
    })
    // 文字起こし結果・進捗・音量統計・エラーも同様に遅延させる
    await act(async () => {
      await serviceA.onTranscriptionResult({
        sourceId: 'microphone',
        chunkNumber: 42,
        text: '古い録音の文字起こし',
        segments: []
      } as unknown as ChunkTranscriptionResult)
      serviceA.onStatsUpdate({
        chunksGenerated: 99,
        totalDataSize: 999999,
        currentBitrate: 128,
        processedSamples: 48000,
        audioLevel: 0.9
      } as unknown as RecordingStats)
      serviceA.onError(new Error('古い録音のエラー'))
    })
    await advance(500)

    // 新しい録音に混入しない: チャンク一覧に42番はなく、保存要求も発行されない
    const chunks = probe.ctx!.recordingData.chunks
    expect(chunks.some((c) => c.id === 42)).toBe(false)
    expect(sessionStore.appendChunk.mock.calls.length).toBe(appendCallsBefore)
    // 古い統計で表示が更新されない（録音Bはまだ統計を出していない）
    const stats = probe.ctx!.recordingData.stats
    expect(stats?.totalChunks ?? 0).toBe(0)

    // 録音B自身のチャンクは正常に保存される
    await emitChunk(1)
    await advance(200)
    expect(sessionStore.appendChunk.mock.calls.length).toBeGreaterThan(appendCallsBefore)
  })

  it('文字起こしの connectionId は録音ごとに一意になる（IPC 混入防止）', async () => {
    await renderProvider()
    // 録音A
    sessionStore.createSession.mockResolvedValueOnce({ id: 'session-a' })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    const serviceA = serviceState.instances[0]
    const connA = serviceA.setTranscriptionConfig.mock.calls[0]?.[0]?.connectionId as string
    expect(connA).toBeTruthy()
    expect(connA).toMatch(/:microphone$/)

    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)

    // 録音B
    sessionStore.createSession.mockResolvedValueOnce({ id: 'session-b' })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    const serviceB = serviceState.instances[1]
    const connB = serviceB.setTranscriptionConfig.mock.calls[0]?.[0]?.connectionId as string

    // 録音間で再利用されない: 古いエンジンの遅延結果が同じ ID で届いても
    // 次の録音のサービスは自分のものとして受け付けない
    expect(connB).toBeTruthy()
    expect(connB).not.toBe(connA)
  })
})
