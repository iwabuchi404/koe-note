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

describe('修正4: 保存再試行の上限と手動回復', () => {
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

  it('自動再試行は上限に達すると止まり、それ以降は自動では再試行しない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await emitChunk(1)

    // 上限まで進めると actionRequired になる
    await exhaustAutoRetries()
    expect(probe.ctx!.saveHealth).toBe('actionRequired')
    expect(
      probe.ctx!.recordingData.errors.some((e) => e.message.includes('回復しませんでした'))
    ).toBe(true)

    // さらに時間が経っても自動では再試行しない
    const callsAtExhaustion = sessionStore.appendChunk.mock.calls.length
    await advance(60000)
    expect(sessionStore.appendChunk.mock.calls.length).toBe(callsAtExhaustion)
    // データは保持されている
    expect(probe.ctx!.pendingSaveCount).toBeGreaterThan(0)
    expect(probe.ctx!.pendingSaveBytes).toBeGreaterThan(0)

    // 後片付け
    await act(async () => {
      await probe.ctx!.discardUnsavedRecording()
    })
  })

  it('手動再試行で回復し、保持データが順序どおり保存され新規録音も可能になる', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    let failing = true
    sessionStore.appendChunk.mockImplementation(() =>
      failing ? Promise.reject(new Error('disk full')) : Promise.resolve({ file: 'x' })
    )
    await emitChunk(1)
    await emitChunk(2)
    await exhaustAutoRetries()
    expect(probe.ctx!.saveHealth).toBe('actionRequired')

    // 保存先が回復した体で手動再試行する
    failing = false
    await act(async () => {
      probe.ctx!.retrySave()
    })
    // drain までタイマー・マイクロタスクを進める
    await advance(100)

    expect(probe.ctx!.saveHealth).toBe('ok')
    expect(probe.ctx!.pendingSaveCount).toBe(0)
    // 保持されていた2件が順序どおり保存されている
    const numbers = sessionStore.appendChunk.mock.calls.map(([req]) => req.chunkNumber)
    expect(numbers).toContain(1)
    expect(numbers).toContain(2)
    expect(numbers.indexOf(1)).toBeLessThan(numbers.lastIndexOf(2))

    // 停止して確定できる
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(500)
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )

    // 保存待ちが解消されたので新規録音を開始できる
    let started: string | null | undefined
    await act(async () => {
      started = await probe.ctx!.startRecording(makeConfig())
    })
    expect(started).not.toBeNull()
    expect(probe.ctx!.isRecording).toBe(true)
    // 後片付け
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(500)
  })

  it('手動再試行の連打で保存処理が重複しない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    let failing = true
    sessionStore.appendChunk.mockImplementation(() =>
      failing ? Promise.reject(new Error('disk full')) : Promise.resolve({ file: 'x' })
    )
    await emitChunk(1)
    await exhaustAutoRetries()
    expect(probe.ctx!.saveHealth).toBe('actionRequired')

    failing = false
    await act(async () => {
      probe.ctx!.retrySave()
      probe.ctx!.retrySave()
      probe.ctx!.retrySave()
    })
    await advance(100)

    expect(probe.ctx!.saveHealth).toBe('ok')
    // chunk#1 の保存は複数回走らない（再送は冪等だが呼び出し自体も重複しない）
    const chunk1Calls = sessionStore.appendChunk.mock.calls.filter(([req]) => req.chunkNumber === 1)
    expect(chunk1Calls.length).toBeLessThanOrEqual(MAX_AUTO_RETRY_ATTEMPTS + 2)

    // 後片付け
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(500)
  })

  it('恒久障害の間は未保存データが保持され、破棄すると新規録音できる', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await emitChunk(1)
    await emitChunk(2)
    await exhaustAutoRetries()
    expect(probe.ctx!.saveHealth).toBe('actionRequired')
    expect(probe.ctx!.pendingSaveCount).toBe(2)

    // 破棄すると未保存分は失われるが録音状態はリセットされる
    await act(async () => {
      await probe.ctx!.discardUnsavedRecording()
    })
    expect(probe.ctx!.saveHealth).toBe('ok')
    expect(probe.ctx!.pendingSaveCount).toBe(0)
    expect(probe.ctx!.isRecording).toBe(false)
    // 破棄セッションは interrupted として記録され、main の削除保護が解除される（1b-2）
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'interrupted' })
    )

    // 新規録音を開始できる
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    let started: string | null | undefined
    await act(async () => {
      started = await probe.ctx!.startRecording(makeConfig())
    })
    expect(started).not.toBeNull()
    // 後片付け
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(500)
  })

  it('finalize の失敗も自動再試行され、手動再試行で回復する', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)

    // updateSession（確定）だけ失敗させる
    let failing = true
    sessionStore.updateSession.mockImplementation(() =>
      failing ? Promise.reject(new Error('disk full')) : Promise.resolve(undefined)
    )
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    // チャンクのdrainは成功し finalize に入るが確定が失敗する
    await advance(1000)
    expect(probe.ctx!.saveHealth).toBe('actionRequired')

    // 自動再試行（10s）でも失敗し続ける
    await advance(10000)
    expect(sessionStore.updateSession.mock.calls.length).toBeGreaterThanOrEqual(2)

    // 回復させて手動再試行する
    failing = false
    await act(async () => {
      probe.ctx!.retrySave()
    })
    await advance(200)
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
    expect(probe.ctx!.saveHealth).toBe('ok')
  })
})


describe('停止待ち中の破棄と再開始（不具合1の修正）', () => {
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

  it('保存待ち中に破棄しても、次の録音を正常に停止できる', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    // 保存が失敗し続ける状態を作る
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await emitChunk(1)
    await advance(300)
    expect(probe.ctx!.pendingSaveCount).toBeGreaterThan(0)

    const firstService = lastService()

    // 停止: 保存待ち（drain）に入る
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(500)
    // drain が間に合わず保存待ちのまま
    expect(probe.ctx!.pendingSaveCount).toBeGreaterThan(0)

    // 保存待ちの間に破棄する（内部で停止処理の完了を待つ）
    await act(async () => {
      const p = probe.ctx!.discardUnsavedRecording()
      await vi.advanceTimersByTimeAsync(500)
      await p
    })
    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.pendingSaveCount).toBe(0)
    // 前回のサービス停止は1回だけ（停止処理と破棄で二重停止しない）
    expect(firstService.stop).toHaveBeenCalledTimes(1)

    // 新しい録音を開始できる
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    await act(async () => {
      const p = probe.ctx!.startRecording(makeConfig())
      await vi.advanceTimersByTimeAsync(100)
      await p
    })
    expect(probe.ctx!.isRecording).toBe(true)
    const secondService = lastService()
    expect(secondService).not.toBe(firstService)

    // 新しい録音を停止する: サービスが残っていて正常に止まる
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)
    // 古い停止処理が新しい録音の参照を消していなければ停止できる
    expect(secondService.stop).toHaveBeenCalledTimes(1)
    expect(probe.ctx!.isRecording).toBe(false)
    expect(
      probe.ctx!.recordingData.errors.some((e) => e.message.includes('録音サービスが初期化されていません'))
    ).toBe(false)
    // 確定まで進んでいる
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
  })

  it('停止処理の完了前に新規録音を始めようとしても競合しない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)

    // 停止が進行している間に新規録音を開始する
    // （開始側が停止の完了を待つため、古いクリーンアップと競合しない）
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(100)
    await act(async () => {
      const p = probe.ctx!.startRecording(makeConfig())
      await vi.advanceTimersByTimeAsync(1000)
      await p
    })

    expect(probe.ctx!.isRecording).toBe(true)
    const secondService = lastService()
    // 停止できる
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)
    expect(secondService.stop).toHaveBeenCalledTimes(1)
    expect(probe.ctx!.isRecording).toBe(false)
    expect(
      probe.ctx!.recordingData.errors.some((e) => e.message.includes('録音サービスが初期化されていません'))
    ).toBe(false)
  })
})


describe('破棄・停止の Promise 管理（完了済みプロミスが ref に残らないこと）', () => {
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

  it('保存障害→停止待機期限超過→破棄→再録音を3回繰り返しても毎回破棄が実行される', async () => {
    await renderProvider()
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))

    for (let cycle = 1; cycle <= 3; cycle++) {
      // 次の録音が開始できる
      await act(async () => {
        await probe.ctx!.startRecording(makeConfig())
      })
      expect(probe.ctx!.isRecording).toBe(true)

      // 保存障害を上限まで進める
      await emitChunk(1)
      await exhaustAutoRetries()
      expect(probe.ctx!.saveHealth).toBe('actionRequired')

      // 停止し、drain の待機期限（30秒）を超える。
      // 停止処理は完了してサービスも解放済みになるため、
      // この後の破棄は await を通らず同期的に完了しうる
      await act(async () => {
        void probe.ctx!.stopRecording()
      })
      await advance(31000)

      // 破棄する
      await act(async () => {
        await probe.ctx!.discardUnsavedRecording()
      })

      // 毎回、破棄が実際に実行されていること
      expect(probe.ctx!.saveHealth).toBe('ok')
      expect(probe.ctx!.pendingSaveCount).toBe(0)
      expect(probe.ctx!.pendingSaveBytes).toBe(0)
      expect(probe.ctx!.isRecording).toBe(false)
    }
  })

  it('破棄の連打でサービス停止が重複しない', async () => {
    await renderProvider()
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    const service = lastService()

    // 停止処理が進行していない状態で破棄を連打する
    // （サービス停止は破棄が自分で行う経路）
    await act(async () => {
      await Promise.all([
        probe.ctx!.discardUnsavedRecording(),
        probe.ctx!.discardUnsavedRecording(),
        probe.ctx!.discardUnsavedRecording()
      ])
    })

    expect(service.stop).toHaveBeenCalledTimes(1)
    expect(probe.ctx!.saveHealth).toBe('ok')
    expect(probe.ctx!.pendingSaveCount).toBe(0)
  })

  it('破棄後に正常な録音・チャンク保存・停止・確定ができる', async () => {
    await renderProvider()
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await exhaustAutoRetries()
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(31000)
    await act(async () => {
      await probe.ctx!.discardUnsavedRecording()
    })

    // 保存先が回復した体で正常な録音サイクルを行う
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(probe.ctx!.isRecording).toBe(true)
    await emitChunk(1)
    await advance(300)
    expect(probe.ctx!.pendingSaveCount).toBe(0)

    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)
    expect(probe.ctx!.isRecording).toBe(false)
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
    expect(probe.ctx!.saveHealth).toBe('ok')
  })

  it('停止の早期 return（サービスなし）の後も、正常な停止処理が妨げられない', async () => {
    await renderProvider()
    // 録音していない状態で停止を呼ぶ: サービスマップが空なので
    // await を通らず同期的に早期 return する
    await act(async () => {
      await probe.ctx!.stopRecording()
    })

    // その後に録音して停止する: 完了済みプロミスが残っていて
    // 停止処理そのものがスキップされてはいけない
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    const service = lastService()
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(1000)

    expect(service.stop).toHaveBeenCalledTimes(1)
    expect(probe.ctx!.isRecording).toBe(false)
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
  })

  it('破棄中にサービス停止が失敗しても完了済みプロミスが残らず、次の破棄が実行できる', async () => {
    await renderProvider()
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await exhaustAutoRetries()
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(31000)

    // 1回目の破棄（サービス停止自体は停止処理済みなので同期的に完了しうる）
    await act(async () => {
      await probe.ctx!.discardUnsavedRecording()
    })
    expect(probe.ctx!.saveHealth).toBe('ok')

    // 2回目のサイクル: サービス停止が失敗する状況で破棄する
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    const service = lastService()
    service.stop.mockRejectedValueOnce(new Error('stop failed'))
    // 停止処理が進行していない状態で破棄（破棄が自分でサービス停止し、失敗を捕捉する）
    await act(async () => {
      await probe.ctx!.discardUnsavedRecording()
    })
    // サービス停止に失敗しても破棄自体は完了する
    expect(probe.ctx!.saveHealth).toBe('ok')
    expect(probe.ctx!.pendingSaveCount).toBe(0)

    // 3回目のサイクルでも破棄が実行できる（完了済みプロミスが残っていない）
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await exhaustAutoRetries()
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await advance(31000)
    await act(async () => {
      await probe.ctx!.discardUnsavedRecording()
    })
    expect(probe.ctx!.saveHealth).toBe('ok')
    expect(probe.ctx!.pendingSaveCount).toBe(0)
    expect(probe.ctx!.isRecording).toBe(false)
  })
})
