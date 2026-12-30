// @vitest-environment jsdom
/**
 * 修正5: 音声保存と文字起こし保存の状態分離の回帰テスト
 *
 * 担保する不変条件:
 * - transcript 保存が失敗しても音声の確定は成功し、saveHealth は ok に戻る
 * - 失敗エントリは対象セッションと音源を識別し、録音停止後も残る
 * - 複数音源で一方だけ失敗した場合、その音源だけが記録される
 * - 別セッションのジョブ完了では失敗表示が消えない
 * - 対象セッションの再文字起こしが完了すれば該当音源が解除される
 * - 音声保存失敗と同時発生しても独立して表示される
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import type { ChunkReadyEvent, RecordingStats } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkTranscriptionResult } from '@shared/types'
import type { TranscriptionJob } from '@shared/transcriptionJob'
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

const makeConfig = (
  source: 'microphone' | 'separate' = 'microphone'
): AdvancedRecordingConfig => ({
  recordingSettings: {
    source,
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

const emitChunk = async (instanceIndex: number, chunkNumber: number) => {
  await act(async () => {
    await serviceState.instances[instanceIndex].onChunkReady({
      chunk: new Blob([new Uint8Array(100)]),
      chunkNumber,
      timestamp: Date.now(),
      size: 100,
      durationSeconds: 3.0
    })
  })
}

const emitTranscription = async (instanceIndex: number, chunkNumber: number) => {
  await act(async () => {
    await serviceState.instances[instanceIndex].onTranscriptionResult({
      sourceId: instanceIndex === 0 ? 'microphone' : 'desktop',
      chunkNumber,
      text: 'テスト',
      segments: []
    } as unknown as ChunkTranscriptionResult)
  })
}

const flush = async (ms = 300) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

const emitJobUpdate = (job: Partial<TranscriptionJob> & { target: TranscriptionJob['target'] }) => {
  const mock = window.electronAPI as unknown as { emit: (channel: string, payload: unknown) => void }
  mock.emit('transcription:jobUpdate', {
    id: 'job-1',
    engine: 'speech.cpp',
    model: 'small',
    language: 'ja',
    status: 'completed',
    createdAt: new Date().toISOString(),
    ...job
  } satisfies TranscriptionJob)
}

describe('修正5: 音声保存と文字起こし保存の状態分離', () => {
  beforeEach(() => {
    serviceState.instances = []
    vi.clearAllMocks()
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    ;(window.electronAPI.setUnsavedAudioState as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.wav' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
  })

  it('transcript 保存だけ失敗: 音声は確定し saveHealth は ok、失敗エントリが残る', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(0, 1)
    await emitTranscription(0, 1)

    // transcript 保存だけ失敗させる
    sessionStore.saveTranscript.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1200)

    // 音声は確定している
    expect(sessionStore.updateSession).toHaveBeenCalledWith(
      '20261115_134200_x4f2',
      expect.objectContaining({ state: 'completed' })
    )
    // 音声保存の健全性は ok（transcript の失敗で損なわれない）
    expect(probe.ctx!.saveHealth).toBe('ok')
    // 失敗エントリはセッションと音源を識別し、停止後も残る
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)
    expect(probe.ctx!.transcriptSaveFailures[0].sessionId).toBe('20261115_134200_x4f2')
    expect(probe.ctx!.transcriptSaveFailures[0].sourceIds).toContain('microphone')
    // 録音は終了している（ライブ画面が閉じる状態）が表示は消えない
    expect(probe.ctx!.isRecording).toBe(false)
  }, 15000)

  it('複数音源で一方だけ失敗: 失敗した音源だけが記録される', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig('separate'))
    })
    await emitChunk(0, 1)
    await emitChunk(1, 1)
    await emitTranscription(0, 1)
    await emitTranscription(1, 1)

    // desktop 音源の transcript だけ失敗させる
    sessionStore.saveTranscript.mockImplementation((_id: string, transcript: { sourceId?: string }) =>
      transcript?.sourceId === 'desktop'
        ? Promise.reject(new Error('disk full'))
        : Promise.resolve(undefined)
    )
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1500)

    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)
    const entry = probe.ctx!.transcriptSaveFailures[0]
    expect(entry.sourceIds).toEqual(['desktop'])
    expect(entry.sourceIds).not.toContain('microphone')
  }, 15000)

  it('再文字起こしの完了で該当音源が解除され、別セッションの完了では消えない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(0, 1)
    await emitTranscription(0, 1)
    sessionStore.saveTranscript.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1200)
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)

    // 別セッションのジョブ完了では消えない
    await act(async () => {
      emitJobUpdate({
        target: { type: 'session', sessionId: '20990101_000000_xxxx' }
      })
    })
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)

    // 失敗したジョブでは消えない
    await act(async () => {
      emitJobUpdate({
        status: 'failed',
        target: { type: 'session', sessionId: '20261115_134200_x4f2' }
      })
    })
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)

    // 対象セッションの再文字起こしが完了すれば解除される
    await act(async () => {
      emitJobUpdate({
        target: { type: 'session', sessionId: '20261115_134200_x4f2' }
      })
    })
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(0)
  }, 15000)

  it('fill 補完ジョブの完了でも解除され、sourceId 指定は対象音源だけ外れる', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig('separate'))
    })
    await emitChunk(0, 1)
    await emitChunk(1, 1)
    await emitTranscription(0, 1)
    await emitTranscription(1, 1)
    // 両方失敗させる
    sessionStore.saveTranscript.mockRejectedValue(new Error('disk full'))
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(1500)
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)
    expect(probe.ctx!.transcriptSaveFailures[0].sourceIds).toHaveLength(2)

    // microphone だけの fill 補完が完了 → microphone だけ外れる
    await act(async () => {
      emitJobUpdate({
        target: {
          type: 'session-fill',
          sessionId: '20261115_134200_x4f2',
          sourceId: 'microphone',
          transcriptId: 'live-microphone'
        }
      })
    })
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)
    expect(probe.ctx!.transcriptSaveFailures[0].sourceIds).toEqual(['desktop'])
  }, 15000)

  it('音声保存失敗と同時発生: saveHealth と transcript 失敗は独立して表示される', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunk(0, 1)
    await emitTranscription(0, 1)

    // 音声保存が失敗し続ける間に停止する
    sessionStore.appendChunk.mockRejectedValue(new Error('disk full'))
    await emitChunk(0, 2)
    await act(async () => {
      void probe.ctx!.stopRecording()
    })
    await flush(500)

    // 音声の保存は未完了で再試行中
    expect(probe.ctx!.saveHealth).not.toBe('ok')
    // 音声が確定していないので transcript 失敗エントリはまだない
    // （finalize に到達していないため）
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(0)

    // 音声保存だけ回復させ、transcript は失敗のままにする
    sessionStore.appendChunk.mockResolvedValue({ file: 'x' })
    sessionStore.saveTranscript.mockRejectedValue(new Error('disk full'))
    await flush(4500)

    // 音声は確定して ok、transcript 失敗エントリだけが残る
    expect(probe.ctx!.saveHealth).toBe('ok')
    expect(probe.ctx!.transcriptSaveFailures).toHaveLength(1)
  }, 15000)
})
