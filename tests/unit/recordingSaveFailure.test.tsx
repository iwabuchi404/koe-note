// @vitest-environment jsdom
/**
 * 1a-2: 録音途中の保存障害対策（renderer ポンプ）の回帰テスト
 *
 * 担保する不変条件:
 * - 保存失敗したチャンクは破棄せず保持し、バックオフで再試行する
 * - 再試行は同一 chunkNumber/offset/duration で冪等
 * - 一時障害から回復すれば未保存分が保存され健全性が戻る
 * - 保持上限到達で安全停止する（データは保持したまま）
 * - 停止時にdrainが間に合わなくてもデータを保持し、回復後に確定する
 * - 未保存が残る間は新規録音を拒否する
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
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

describe('1a-2 録音途中の保存障害', () => {
  beforeEach(() => {
    serviceState.instances = []
    vi.clearAllMocks()
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.wav' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
  })

  it('中間チャンクの保存失敗は再試行で回復し、再送は同一番号・位置で冪等', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    await emitChunk(1)
    // chunk 2 の最初の保存だけ失敗させる
    let failedOnce = false
    sessionStore.appendChunk.mockImplementation((req: { chunkNumber?: number }) => {
      if (req.chunkNumber === 2 && !failedOnce) {
        failedOnce = true
        return Promise.reject(new Error('disk busy'))
      }
      return Promise.resolve({ file: 'audio/microphone/chunk_000.wav' })
    })
    await emitChunk(2)

    // 失敗が記録され再試行状態になる
    await waitFor(() => {
      expect(probe.ctx!.saveHealth).toBe('retrying')
    })
    expect(probe.ctx!.isRecording).toBe(true)

    // 再試行（バックオフ 2 秒後）で回復する
    await waitFor(
      () => {
        expect(probe.ctx!.saveHealth).toBe('ok')
      },
      { timeout: 5000 }
    )
    // 再送は同じ chunkNumber・同じ offset で二重加算されていない
    const chunk2Calls = sessionStore.appendChunk.mock.calls.filter(
      ([req]) => req.chunkNumber === 2
    )
    expect(chunk2Calls.length).toBeGreaterThanOrEqual(2)
    const offsets = chunk2Calls.map(([req]) => req.audioOffsetSeconds)
    expect(new Set(offsets).size).toBe(1)
  }, 15000)

  it('連続保存失敗でもチャンクを破棄せず録音は継続し、失敗エラーは重複して増えない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await emitChunk(1)
    await emitChunk(2)
    await emitChunk(3)

    await waitFor(() => {
      expect(probe.ctx!.saveHealth).toBe('retrying')
    })
    expect(probe.ctx!.isRecording).toBe(true)
    // エラーは初回だけ記録される（再試行ごとに増殖しない）
    const recordingErrors = probe.ctx!.recordingData.errors.filter(
      (e) => e.type === 'recording' && e.message.includes('再試行中')
    )
    expect(recordingErrors).toHaveLength(1)

    // 後片付け: 再試行中のポンプを残すと、実時間のバックオフタイマーが
    // 後続テストの中で共有モックを叩いて計測を汚染する。
    // 保存を回復させて停止・確定まで待ち、バックグラウンドを残さない
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await waitFor(
      () => {
        expect(sessionStore.updateSession).toHaveBeenCalledWith(
          '20261115_134200_x4f2',
          expect.objectContaining({ state: 'completed' })
        )
      },
      { timeout: 30000 }
    )
  }, 45000)

  it('保持上限に達すると安全停止し利用者の対応が必要な状態になる', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    // 保存を全て失敗させ、バイト上限(64MB)を超える大きなチャンクを溜める
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    const bigSize = 23 * 1024 * 1024
    await emitChunk(1, bigSize)
    await emitChunk(2, bigSize)
    await emitChunk(3, bigSize)

    await waitFor(() => {
      expect(probe.ctx!.saveHealth).toBe('actionRequired')
    })
    // 自動的に安全停止される（取り込みは止まる）
    await waitFor(() => {
      expect(probe.ctx!.isRecording).toBe(false)
    })
    expect(probe.ctx!.recordingData.errors.some((e) => e.message.includes('安全に停止'))).toBe(true)

    // 後片付け: 保存を回復させると保持データは失われず drain→確定に進む
    // （バックグラウンドの再試行を次テストに残さない意味でもある）
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    await waitFor(
      () => {
        expect(sessionStore.updateSession).toHaveBeenCalledWith(
          '20261115_134200_x4f2',
          expect.objectContaining({ state: 'completed' })
        )
      },
      { timeout: 30000 }
    )
  }, 45000)

  it('未保存データが残る間は新しい録音を拒否する', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await emitChunk(1)
    await waitFor(() => {
      expect(probe.ctx!.saveHealth).toBe('retrying')
    })

    // 停止（drain は30秒待っても間に合わずバックグラウンド継続。
    // 完了を待つと打ち切り時間分かかるため、取り込み停止だけ確認する）
    await act(async () => {
      void probe.ctx!.stopRecording()
      await new Promise((r) => setTimeout(r, 100))
    })
    await waitFor(() => {
      expect(probe.ctx!.isRecording).toBe(false)
    })

    // 未保存が残っているので再開は拒否される
    let result: string | null | undefined
    await act(async () => {
      result = await probe.ctx!.startRecording(makeConfig())
    })
    expect(result).toBeNull()
    expect(probe.ctx!.startError).toContain('保存できていない音声')

    // 後片付け: 回復させてバックグラウンドの確定を待つ
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    await waitFor(
      () => {
        expect(sessionStore.updateSession).toHaveBeenCalledWith(
          '20261115_134200_x4f2',
          expect.objectContaining({ state: 'completed' })
        )
      },
      { timeout: 30000 }
    )
  }, 45000)

  it('恒久エラー（内容不一致）は再試行せず対応必須となりデータは保持される（修正12）', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    sessionStore.appendChunk.mockRejectedValue(
      new Error('PERMANENT_SAVE_ERROR: チャンク#1 は既に異なる内容で保存されています')
    )
    await emitChunk(1)

    await waitFor(() => {
      expect(probe.ctx!.saveHealth).toBe('actionRequired')
    })
    // 再試行しない: 最初の1回だけしか保存を試みていない
    const callsBefore = sessionStore.appendChunk.mock.calls.length
    await new Promise((r) => setTimeout(r, 3000))
    expect(sessionStore.appendChunk.mock.calls.length).toBe(callsBefore)
    // 録音自体は継続しておりデータは保持されている
    expect(probe.ctx!.isRecording).toBe(true)
    expect(
      probe.ctx!.recordingData.errors.some((e) => e.message.includes('永久的な問題'))
    ).toBe(true)

    // 後片付け: 永久ブロックは次テストに持ち越せないので録音を止める
    // （保存はブロックされたままなので録音だけ停止する）
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    await act(async () => {
      void probe.ctx!.stopRecording()
      await new Promise((r) => setTimeout(r, 100))
    })
  }, 15000)

  it('再試行中に停止しても、回復すればバックグラウンドで確定する', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    // いったん全て失敗させる
    let failing = true
    sessionStore.appendChunk.mockImplementation(() =>
      failing ? Promise.reject(new Error('disk busy')) : Promise.resolve({ file: 'x' })
    )
    await emitChunk(1)
    await waitFor(() => {
      expect(probe.ctx!.saveHealth).toBe('retrying')
    })

    // 停止を開始する（drain は間に合わないが待ちは打ち切られる）
    let stopDone = false
    await act(async () => {
      void probe.ctx!.stopRecording().then(() => {
        stopDone = true
      })
      // drain 待ちに入るまで少し待つ
      await new Promise((r) => setTimeout(r, 100))
    })

    // 回復させると、バックグラウンドの再試行で保存→確定まで進む
    failing = false
    await waitFor(
      () => {
        expect(sessionStore.updateSession).toHaveBeenCalledWith(
          '20261115_134200_x4f2',
          expect.objectContaining({ state: 'completed' })
        )
      },
      { timeout: 45000 }
    )
    await waitFor(() => {
      expect(stopDone).toBe(true)
    })
    // 確定後は健全性が ok に戻る
    expect(probe.ctx!.saveHealth).toBe('ok')
  }, 60000)
})
