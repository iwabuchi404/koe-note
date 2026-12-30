// @vitest-environment jsdom
/**
 * RecordingContext の録音オーケストレーション
 *
 * 録音周りで過去に壊れた経路を担保する:
 * - 開始時にセッション作成 → サービス起動 → isRecording/recordingFile 設定
 * - チャンク到着 → セッション保存（失敗しても録音は継続する）
 * - 文字起こし結果 → transcript 反映（失敗は transcription エラー、録音は継続）
 * - 停止 → pending チャンクをキャンセル扱い、状態クリア
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import type { AudioWorkletRecordingService } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkReadyEvent, RecordingStats } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkTranscriptionResult } from '@shared/types'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import { createMockElectronAPI } from '../mocks/mockElectronAPI'
import type { Session } from '@shared/session'
import React from 'react'

// ---- AudioWorkletRecordingService のモック ----
const serviceState = vi.hoisted(() => ({
  /** true の間 startWithConfig を失敗させる（開始失敗→リトライ検証用） */
  failStart: false,
  /** このリストに含まれるソース種別の startWithConfig のみ失敗させる */
  failTypes: [] as string[],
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
    startWithConfig = vi.fn().mockImplementation((config: { type: string }) =>
      serviceState.failStart || serviceState.failTypes.includes(config.type)
        ? Promise.reject(new Error('start failed'))
        : Promise.resolve(undefined)
    )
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

// ---- IpcSessionStore（v2 セッション永続化）のモック ----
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

const makeConfig = (overrides: Partial<AdvancedRecordingConfig> = {}): AdvancedRecordingConfig => ({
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
  },
  ...overrides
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

const emitTranscription = async (chunkNumber: number, text = 'テスト') => {
  await act(async () => {
    await lastService().onTranscriptionResult({
      chunkNumber,
      text,
      segments: [],
      timestamp: Date.now()
    })
  })
}

describe('RecordingContext', () => {
  beforeEach(() => {
    serviceState.instances = []
    serviceState.failStart = false
    serviceState.failTypes = []
    vi.clearAllMocks()
    // 一部テストが electronAPI を差し替えるため、毎回 vi.fn で張り直す（Once の未消費分も漏らさない）
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.wav' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
  })

  it('開始: セッション作成 → サービス起動 → isRecording/recordingFile 設定', async () => {
    await renderProvider()

    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    expect(probe.ctx!.isRecording).toBe(true)
    expect(probe.ctx!.recordingFile?.isRecording).toBe(true)
    // 録音中マーカーはセッション ID を表示名にする
    // （停止後にライブラリへ現れる項目と一致する）
    expect(probe.ctx!.recordingFile?.filename).toBe('20261115_134200_x4f2')
    expect(probe.ctx!.recordingFile?.isSession).toBe(true)
    expect(probe.ctx!.recordingFile?.transcriptionPath).toBe('transcripts/live-001.json')

    expect(lastService().setTranscriptionConfig).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, serverUrl: 'ws://localhost:8770' })
    )
    // duration モード(3.0s)は実フォーマット(mp3=16,000B/s)で閾値を計算する
    expect(lastService().setChunkSizeThreshold).toHaveBeenCalledWith(48_000)
    expect(lastService().startWithConfig).toHaveBeenCalledWith({ type: 'microphone' })
  })

  it('SD-3: silence モードでは setChunkingConfig({mode:silence}) が呼ばれバイト閾値は設定しない', async () => {
    await renderProvider()

    const silenceConfig = makeConfig()
    silenceConfig.recordingSettings.chunkSizeMode = 'silence'
    await act(async () => {
      await probe.ctx!.startRecording(silenceConfig)
    })

    expect(lastService().setChunkingConfig).toHaveBeenCalledWith({ mode: 'silence' })
    expect(lastService().setChunkSizeThreshold).not.toHaveBeenCalled()
  })

  it('SD-3: 可変長チャンクの offsetSeconds/durationSeconds がソース別に累積記録される', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    // 可変長チャンクを durationSeconds 付きで 3 件 emit する
    const durations = [3.9, 10.0, 4.4]
    for (const [i, dur] of durations.entries()) {
      await act(async () => {
        await lastService().onChunkReady({
          chunk: new Blob([new Uint8Array(100)]),
          chunkNumber: i + 1,
          timestamp: Date.now(),
          size: 100,
          durationSeconds: dur
        })
      })
    }

    const chunks = probe.ctx!.recordingData.chunks
    expect(chunks).toHaveLength(3)
    // offsetSeconds は累積（0 → 3.9 → 13.9）
    expect(chunks[0].offsetSeconds).toBeCloseTo(0, 5)
    expect(chunks[1].offsetSeconds).toBeCloseTo(3.9, 5)
    expect(chunks[2].offsetSeconds).toBeCloseTo(13.9, 5)
    // durationSeconds はチャンクごとの実測値
    expect(chunks[0].durationSeconds).toBeCloseTo(3.9, 5)
    expect(chunks[1].durationSeconds).toBeCloseTo(10.0, 5)
    expect(chunks[2].durationSeconds).toBeCloseTo(4.4, 5)
  })

  it('二重開始はしない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    expect(serviceState.instances).toHaveLength(1)
  })

  it('開始処理中の二重呼び出しは1回分しか起動しない', async () => {
    // createSession を保留にし、開始処理が await の途中にある状態を作る。
    // isRecording は完了まで立たないため、以前は2回目が並走して
    // サービスが二重に起動されていた（取り残しサービス混入事故の再現）
    let resolveCreate: ((value: { id: string }) => void) | null = null
    sessionStore.createSession.mockImplementation(
      () => new Promise((resolve) => { resolveCreate = resolve })
    )
    await renderProvider()

    await act(async () => {
      const first = probe.ctx!.startRecording(makeConfig())
      const second = probe.ctx!.startRecording(makeConfig())
      // 開始処理はサービス起動 → セッション作成の順なので、
      // createSession が呼ばれるまでマイクロタスクを回す
      await new Promise((r) => setTimeout(r, 0))
      resolveCreate!({ id: '20261115_134200_x4f2' })
      await Promise.all([first, second])
    })

    expect(sessionStore.createSession).toHaveBeenCalledTimes(1)
    expect(serviceState.instances).toHaveLength(1)
    expect(probe.ctx!.isRecording).toBe(true)
  })

  it('開始に失敗した場合は再度開始できる', async () => {
    serviceState.failStart = true
    await renderProvider()

    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow(
        '[microphone] 録音開始失敗'
      )
    })

    // 失敗しても startingRef が解除されるためリトライできる
    serviceState.failStart = false
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    expect(probe.ctx!.isRecording).toBe(true)
    expect(serviceState.instances).toHaveLength(2)
  })

  it('separate は PC 音声を先に開始する（getDisplayMedia のユーザー操作期限対策）が、セッションのソース順は mic → desktop', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(
        makeConfig({ recordingSettings: { ...makeConfig().recordingSettings, source: 'separate' } })
      )
    })

    expect(serviceState.instances[0].startWithConfig).toHaveBeenCalledWith({ type: 'desktop' })
    expect(serviceState.instances[1].startWithConfig).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'microphone' })
    )
    const params = sessionStore.createSession.mock.calls[0][0] as { sources: Array<{ id: string }> }
    expect(params.sources.map((src) => src.id)).toEqual(['microphone', 'desktop'])
  })

  it('separate で片方の開始に失敗: 開始済みサービスも停止・セッション未作成・startError 設定', async () => {
    // 後から開始する microphone だけ失敗させる（「両方」指定時の片肺録音禁止の検証）
    serviceState.failTypes = ['microphone']
    await renderProvider()

    await act(async () => {
      await expect(
        probe.ctx!.startRecording(
          makeConfig({
            recordingSettings: { ...makeConfig().recordingSettings, source: 'separate' }
          })
        )
      ).rejects.toThrow('[microphone] 録音開始失敗')
    })

    // 開始済みの desktop サービスも停止される
    expect(serviceState.instances).toHaveLength(2)
    expect(serviceState.instances[0].stop).toHaveBeenCalled()
    expect(serviceState.instances[1].stop).toHaveBeenCalled()
    // ゴミセッションが残らないようセッションは未作成
    expect(sessionStore.createSession).not.toHaveBeenCalled()
    expect(probe.ctx!.isRecording).toBe(false)
    // 失敗はバナー表示用に保持される
    expect(probe.ctx!.startError).toContain('[microphone]')

    // 次回開始でクリアされる
    serviceState.failTypes = []
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(probe.ctx!.startError).toBeNull()
    expect(probe.ctx!.isRecording).toBe(true)
  })

  it('OS でマイクが未許可なら録音を開始せず startErrorKind=micPermission', async () => {
    vi.mocked(window.electronAPI.getMicrophoneAccess).mockResolvedValueOnce('denied')
    await renderProvider()

    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow('マイクの使用が許可されていません')
    })

    // 無音録音を防ぐため、サービスもセッションも作らない
    expect(serviceState.instances).toHaveLength(0)
    expect(sessionStore.createSession).not.toHaveBeenCalled()
    expect(probe.ctx!.startErrorKind).toBe('micPermission')

    act(() => {
      probe.ctx!.clearStartError()
    })
    expect(probe.ctx!.startErrorKind).toBeNull()
  })

  it('PC 音声のみの録音ではマイク許可を確認しない', async () => {
    vi.mocked(window.electronAPI.getMicrophoneAccess).mockResolvedValueOnce('denied')
    await renderProvider()

    await act(async () => {
      await probe.ctx!.startRecording(
        makeConfig({ recordingSettings: { ...makeConfig().recordingSettings, source: 'desktop' } })
      )
    })

    expect(window.electronAPI.getMicrophoneAccess).not.toHaveBeenCalled()
    expect(probe.ctx!.isRecording).toBe(true)
  })

  it('許可状態が判定できない（unknown）ときは録音を止めない', async () => {
    vi.mocked(window.electronAPI.getMicrophoneAccess).mockResolvedValueOnce('unknown')
    await renderProvider()

    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    expect(probe.ctx!.isRecording).toBe(true)
  })

  it('clearStartError で startError を消せる', async () => {
    serviceState.failStart = true
    await renderProvider()
    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow()
    })
    expect(probe.ctx!.startError).not.toBeNull()

    act(() => {
      probe.ctx!.clearStartError()
    })
    expect(probe.ctx!.startError).toBeNull()
  })

  it('チャンク到着でセッションに保存され、一覧に追加される', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    await emitChunk(1)
    await emitChunk(2, 200)

    expect(probe.ctx!.recordingData.chunks).toHaveLength(2)
    expect(sessionStore.appendChunk).toHaveBeenCalledTimes(2)
    expect(sessionStore.appendChunk).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ sessionId: '20261115_134200_x4f2' })
    )
  })

  it('文字起こし結果で transcript 保存 + チャンク completed', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await emitTranscription(1, 'こんにちは')

    await waitFor(() => {
      expect(sessionStore.saveTranscript).toHaveBeenCalled()
    })
    expect(probe.ctx!.recordingData.chunks[0].transcriptionStatus).toBe('completed')
    expect(probe.ctx!.recordingData.chunks[0].transcriptionText).toBe('こんにちは')
  })

  it('transcript 保存の失敗は transcription エラーになり録音は継続する', async () => {
    sessionStore.saveTranscript.mockRejectedValueOnce(new Error('write failed'))
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await emitTranscription(1)

    await waitFor(() => {
      expect(probe.ctx!.recordingData.errors.some((e) => e.type === 'transcription')).toBe(true)
    })
    expect(probe.ctx!.isRecording).toBe(true)
  })

  it('録音中のサービスエラーは recording エラーとして記録する', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await act(async () => {
      lastService().onError(new Error('mic lost'))
    })

    expect(probe.ctx!.recordingData.errors.some((e) => e.type === 'recording' && e.message === '[microphone] mic lost')).toBe(true)
  })

  it('停止: pending チャンクはキャンセル扱い、状態をクリアする', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)

    await act(async () => {
      await probe.ctx!.stopRecording()
    })

    expect(lastService().stop).toHaveBeenCalled()
    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.recordingFile).toBeNull()
    expect(probe.ctx!.recordingData.chunks[0].transcriptionStatus).toBe('failed')
    expect(probe.ctx!.recordingData.chunks[0].transcriptionText).toBe('録音停止によりキャンセル')
  })

  it('完了済みチャンクは停止時にキャンセルへ書き換えない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await emitTranscription(1, '確定済み')

    await waitFor(() => {
      expect(probe.ctx!.recordingData.chunks[0].transcriptionStatus).toBe('completed')
    })

    await act(async () => {
      await probe.ctx!.stopRecording()
    })

    expect(probe.ctx!.recordingData.chunks[0].transcriptionStatus).toBe('completed')
    expect(probe.ctx!.recordingData.chunks[0].transcriptionText).toBe('確定済み')
  })

  it('未開始での停止は null を返しエラーにしない', async () => {
    // 期待値の変更理由（1b-1 レビュー修正）: idle での停止は操作可能条件上の
    // 「不可」であり、制御された拒否であって故障ではない。録音中なのに
    // サービスがない異常時のエラー（録音サービスが初期化されていません）は
    // 引き続き記録されるが、idle の停止要求は静かに無視する
    await renderProvider()

    let result: Blob | null = null as unknown as Blob
    await act(async () => {
      result = await probe.ctx!.stopRecording()
    })

    expect(result).toBeNull()
    expect(probe.ctx!.recordingData.errors.some((e) => e.type === 'recording')).toBe(false)
  })

  // ---- v2 セッション（dual-write） ----

  it('開始: セッションを作成し sources/format/transcription を正しく渡す', async () => {
    await renderProvider()

    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    expect(sessionStore.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [
          expect.objectContaining({
            id: 'microphone',
            kind: 'microphone',
            format: 'mp3'
          })
        ]
      })
    )
  })

  it('開始: mix ソースは kind=mixed のソースを作る', async () => {
    await renderProvider()

    await act(async () => {
      await probe.ctx!.startRecording(
        makeConfig({
          recordingSettings: {
            ...makeConfig().recordingSettings,
            source: 'mix'
          }
        })
      )
    })

    expect(sessionStore.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sources: [expect.objectContaining({ id: 'mixed', kind: 'mixed' })]
      })
    )
  })

  // 期待値変更（A2）: 従来は「作成失敗でも録音継続」だったが、保存できない
  // 録音はデータを失うだけなので、開始失敗として安全に中止する。
  // 詳細な検証（音源停止・再開始・「両方」）は RecordingContext.startupRace.test.tsx
  it('開始: セッション作成に失敗した場合は開始失敗となり録音状態にならない', async () => {
    sessionStore.createSession.mockRejectedValueOnce(new Error('session create failed'))
    await renderProvider()

    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow('保存先')
    })

    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.recordingFile).toBeNull()
    expect(probe.ctx!.startError).toContain('保存先')
  })

  it('チャンク到着でセッションにも保存する', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    await emitChunk(1)
    await emitChunk(2, 200)

    expect(sessionStore.appendChunk).toHaveBeenCalledTimes(2)
    expect(sessionStore.appendChunk).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        sessionId: '20261115_134200_x4f2',
        sourceId: 'microphone',
        audioOffsetSeconds: expect.any(Number),
        durationSeconds: expect.any(Number)
      })
    )
    // 2つ目のチャンクは1つ目の終端から始まる（連続 offset）
    const first = sessionStore.appendChunk.mock.calls[0][0]
    const second = sessionStore.appendChunk.mock.calls[1][0]
    expect(second.audioOffsetSeconds).toBeGreaterThanOrEqual(
      first.audioOffsetSeconds + first.durationSeconds
    )
  })

  it('セッション保存の失敗も録音は継続する（error 記録のみ）', async () => {
    sessionStore.appendChunk.mockRejectedValueOnce(new Error('session disk full'))
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })

    await emitChunk(1)

    await waitFor(() => {
      expect(probe.ctx!.recordingData.errors.some((e) => e.type === 'recording')).toBe(true)
    })
    expect(probe.ctx!.isRecording).toBe(true)
    // 失敗してもチャンク自体は state に残る
    expect(probe.ctx!.recordingData.chunks).toHaveLength(1)
  })

  it('文字起こし結果はセッション transcript にも保存する', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)
    await emitTranscription(1, 'こんにちは')

    await waitFor(() => {
      expect(sessionStore.saveTranscript).toHaveBeenCalledWith(
        '20261115_134200_x4f2',
        expect.objectContaining({
          id: 'live-001',
          segments: expect.arrayContaining([
            expect.objectContaining({ chunkNumber: 1, text: 'こんにちは' })
          ])
        })
      )
    })
  })

  it('停止: セッションを completed で締める', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(1)

    await act(async () => {
      await probe.ctx!.stopRecording()
    })

    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({
        state: 'completed',
        endedAt: expect.any(String),
        durationSeconds: expect.any(Number)
      })
    )
  })

  // ---- ST-2: 停止時の末尾欠落自動補完 ----

  const finishedSession = (chunkNumbers: number[]): Session => ({
    version: 2,
    id: '20261115_134200_x4f2',
    createdAt: new Date().toISOString(),
    state: 'completed',
    recording: {
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationSeconds: 10
    },
    sources: [
      {
        id: 'microphone',
        kind: 'microphone',
        enabled: true,
        audio: {
          dir: 'audio/microphone',
          format: 'mp3',
          encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
          chunks: chunkNumbers.map((n) => ({
            file: `audio/microphone/chunk_${String(n).padStart(3, '0')}.mp3`,
            bytes: 1000,
            audioOffsetSeconds: (n - 1) * 3,
            durationSeconds: 3,
            recordedAt: new Date().toISOString(),
            chunkNumber: n
          }))
        }
      }
    ],
    transcripts: [
      {
        id: 'live-001',
        file: 'transcripts/live-001.json',
        mode: 'live',
        engine: 'speech.cpp',
        model: 'small',
        sourceId: 'microphone',
        language: 'ja',
        status: 'completed',
        createdAt: new Date().toISOString()
      }
    ],
    meta: {}
  })

  const liveTranscript = (coveredChunkNumbers: number[]) => ({
    version: 1 as const,
    id: 'live-001',
    sessionId: '20261115_134200_x4f2',
    mode: 'live' as const,
    engine: 'speech.cpp',
    model: 'small',
    sourceId: 'microphone',
    language: 'ja',
    status: 'completed' as const,
    createdAt: new Date().toISOString(),
    edited: false,
    segments: coveredChunkNumbers.map((n) => ({
      start: (n - 1) * 3,
      end: n * 3,
      text: `発言${n}`,
      chunkNumber: n
    }))
  })

  it('ST-2: 停止時に欠けチャンクがあれば session-fill を録音時設定で投入する', async () => {
    const api = createMockElectronAPI()
    api.sessionLoad = vi.fn().mockResolvedValue(finishedSession([1, 2]))
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(liveTranscript([1]))
    api.transcriptionEnqueueJob = vi.fn().mockResolvedValue({
      id: 'job-1',
      target: { type: 'session-fill', sessionId: '20261115_134200_x4f2', sourceId: 'microphone', transcriptId: 'live-001' },
      engine: 'speech.cpp',
      model: 'small',
      language: 'ja',
      status: 'queued',
      createdAt: new Date().toISOString()
    })
    window.electronAPI = api

    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
      await probe.ctx!.stopRecording()
    })

    // チャンク#2 だけ欠けている → fill ジョブを録音時の言語/モデル/エンジンで投入
    await waitFor(() => {
      expect(api.transcriptionEnqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({
          target: {
            type: 'session-fill',
            sessionId: '20261115_134200_x4f2',
            sourceId: 'microphone',
            transcriptId: 'live-001'
          },
          language: 'ja',
          model: 'small',
          engine: 'speech.cpp'
        })
      )
    })
  })

  it('ST-2: 欠けがなければジョブは投入しない', async () => {
    const api = createMockElectronAPI()
    api.sessionLoad = vi.fn().mockResolvedValue(finishedSession([1, 2]))
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(liveTranscript([1, 2]))
    api.transcriptionEnqueueJob = vi.fn()
    window.electronAPI = api

    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
      await probe.ctx!.stopRecording()
    })

    // fire-and-forget の補完処理が走り切るのを待ってから確認する
    await waitFor(() => {
      expect(api.sessionLoadTranscript).toHaveBeenCalled()
    })
    expect(api.transcriptionEnqueueJob).not.toHaveBeenCalled()
  })
})
