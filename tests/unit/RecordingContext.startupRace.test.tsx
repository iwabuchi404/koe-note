// @vitest-environment jsdom
/**
 * 録音開始直後のレースのテスト（v1.0.3 冒頭欠落バグ修正）— RecordingContext 層
 *
 * セッションは全ソースの起動完了後に作られるため、起動中（エンジン接続待ち等）
 * に生成されたチャンク・文字起こし結果が破棄されていた。ここでは
 * - セッション作成前のチャンクが作成後に順番どおり保存されること（マイク/両方）
 * - セッション作成前の文字起こし結果も保存されること
 * - セッションの startedAt が実キャプチャ開始時刻になること
 * - 「両方」でソース間のキャプチャ開始ずれがオフセット補正されること
 * を検証する。
 *
 * サービスの startWithConfig を pending にし、起動完了前にチャンクを
 * 発生させることでエンジン接続遅延中の状態を再現する。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import type { ChunkTranscriptionResult } from '@shared/types'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import { mockAudioWorklet, resolvePendingStarts } from '../mocks/audioWorklet'
import React from 'react'

vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', async () => ({
  AudioWorkletRecordingService: (await import('../mocks/audioWorklet')).MockAudioWorkletRecordingService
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

const makeConfig = (source: 'microphone' | 'separate' = 'microphone'): AdvancedRecordingConfig => ({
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

const emitChunk = async (
  instanceIndex: number,
  chunkNumber: number,
  durationSeconds = 3.0
): Promise<void> => {
  await act(async () => {
    await mockAudioWorklet.instances[instanceIndex].onChunkReady({
      chunk: new Blob([new Uint8Array(100)]),
      chunkNumber,
      timestamp: Date.now(),
      size: 100,
      durationSeconds
    })
  })
}

const emitTranscription = async (
  instanceIndex: number,
  chunkNumber: number,
  text: string
): Promise<void> => {
  await act(async () => {
    await mockAudioWorklet.instances[instanceIndex].onTranscriptionResult({
      chunkNumber,
      text,
      segments: [],
      timestamp: Date.now()
    } as ChunkTranscriptionResult)
  })
}

interface AppendChunkCall {
  sourceId: string
  chunkNumber: number
  audioOffsetSeconds: number
}

const appendChunkCalls = (): AppendChunkCall[] =>
  sessionStore.appendChunk.mock.calls.map((c) => c[0] as AppendChunkCall)

/** マイクロタスクを回して開始処理を進める */
const flushMicrotasks = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('録音開始レース: セッション作成前チャンクの保持（マイク）', () => {
  beforeEach(() => {
    mockAudioWorklet.mode = 'pending'
    mockAudioWorklet.pending = []
    mockAudioWorklet.instances = []
    mockAudioWorklet.captureStartTime = 0
    vi.clearAllMocks()
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.mp3' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
  })

  it('起動完了前に2チャンク以上生成されても、作成後に順番どおり全て保存される', async () => {
    const captureStart = Date.now() - 5000
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('microphone'))
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(captureStart)

    // エンジン接続待ちで起動が完了しない間に 2 チャンク + 文字起こし結果が届く
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await emitTranscription(0, 1, '起動中の発話')

    // セッション未作成の間は保存されない（破棄もされず保持される）
    expect(sessionStore.appendChunk).not.toHaveBeenCalled()

    // 起動完了 → セッション作成 → 保持分が流れる
    await act(async () => {
      resolvePendingStarts()
    })
    await act(async () => {
      await startPromise
    })

    await waitFor(() => expect(sessionStore.appendChunk).toHaveBeenCalledTimes(2))
    const calls = appendChunkCalls()
    // 到着順どおり chunk 1 → 2 が保存される
    expect(calls.map((c) => c.chunkNumber)).toEqual([1, 2])
    // offset は 0 → 実測長の累積
    expect(calls[0].audioOffsetSeconds).toBeCloseTo(0, 5)
    expect(calls[1].audioOffsetSeconds).toBeCloseTo(3.0, 5)

    // セッションの startedAt は実キャプチャ開始時刻に合わせられる
    const params = sessionStore.createSession.mock.calls[0][0] as { createdAt?: string }
    expect(params.createdAt).toBe(new Date(captureStart).toISOString())

    // 作成前に届いた文字起こし結果も transcript に保存される
    await waitFor(() => expect(sessionStore.saveTranscript).toHaveBeenCalled())
    const saved = sessionStore.saveTranscript.mock.calls.map((c) => c[1] as {
      segments: Array<{ chunkNumber: number; text: string }>
    })
    const hit = saved.some((t) => t.segments.some((s) => s.chunkNumber === 1 && s.text === '起動中の発話'))
    expect(hit).toBe(true)
  })

  // 期待値変更（A2）: 従来は「セッション作成失敗でも録音継続」だったが、
  // 保存できない録音を続けてもデータは失われるため、開始失敗として安全に中止する
  it('セッション作成に失敗した場合は音源を停止し、開始失敗として扱う', async () => {
    sessionStore.createSession.mockRejectedValue(new Error('disk full'))
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('microphone'))
    })
    // 拒否を早めに捕捉して unhandled rejection を防ぐ
    const outcome = startPromise!.then(
      () => ({ ok: true as const }),
      (error: Error) => ({ ok: false as const, error })
    )
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))

    await emitChunk(0, 1)

    await act(async () => {
      resolvePendingStarts()
    })
    await act(async () => {
      await outcome
    })

    // 開始失敗として拒否され、保存先の問題であることが分かる
    const result = await outcome
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('保存先')
    }

    // 録音状態にはならず、音源は停止解放される
    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.recordingFile).toBeNull()
    expect(mockAudioWorklet.instances[0].stop).toHaveBeenCalled()

    // 保持チャンクは保存されず破棄される（保存先が存在しないため）
    await flushMicrotasks()
    expect(sessionStore.appendChunk).not.toHaveBeenCalled()

    // バナーに保存先の問題が表示される
    expect(probe.ctx!.startError).toContain('保存先')
  })

  it('セッション作成失敗後に正常に録音を開始し直せる', async () => {
    sessionStore.createSession.mockRejectedValueOnce(new Error('disk full'))
    await renderProvider()

    let outcome: Promise<{ ok: true } | { ok: false; error: Error }> | null = null
    await act(async () => {
      outcome = probe.ctx!.startRecording(makeConfig('microphone')).then(
        () => ({ ok: true as const }),
        (error: Error) => ({ ok: false as const, error })
      )
    })
    // サービスの起動が pending で始まってから解決する
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    await act(async () => {
      resolvePendingStarts()
    })
    await act(async () => {
      await outcome
    })
    expect(probe.ctx!.isRecording).toBe(false)

    // 2回目は成功する。古いキューや音源が残っていなければ新規に開始できる
    mockAudioWorklet.mode = 'resolve'
    let secondId: string | null = null
    await act(async () => {
      secondId = await probe.ctx!.startRecording(makeConfig('microphone'))
    })
    expect(secondId).toBe('20261115_134200_x4f2')
    expect(probe.ctx!.isRecording).toBe(true)

    // 新しい録音のチャンクが保存される（古いチャンクが混入しない）
    const beforeCalls = sessionStore.appendChunk.mock.calls.length
    await emitChunk(mockAudioWorklet.instances.length - 1, 1)
    await waitFor(() => expect(sessionStore.appendChunk.mock.calls.length).toBe(beforeCalls + 1))
  })
})

describe('録音開始レース: 「両方」のキャプチャ開始ずれ補正', () => {
  beforeEach(() => {
    mockAudioWorklet.mode = 'pending'
    mockAudioWorklet.pending = []
    mockAudioWorklet.instances = []
    mockAudioWorklet.captureStartTime = 0
    vi.clearAllMocks()
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('granted')
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/x/chunk_000.mp3' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
  })

  it('「両方」でセッション作成に失敗した場合は両方の音源を停止し開始失敗とする', async () => {
    sessionStore.createSession.mockRejectedValue(new Error('access denied'))
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('separate'))
    })
    const outcome = startPromise!.then(
      () => ({ ok: true as const }),
      (error: Error) => ({ ok: false as const, error })
    )

    // desktop → microphone の順に起動し、両方の起動を完了させる
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    await act(async () => {
      resolvePendingStarts()
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(2))
    await act(async () => {
      resolvePendingStarts()
    })
    await act(async () => {
      await outcome
    })

    const result = await outcome
    expect(result.ok).toBe(false)

    // 両方の音源が停止解放され、録音状態にならない
    expect(mockAudioWorklet.instances[0].stop).toHaveBeenCalled()
    expect(mockAudioWorklet.instances[1].stop).toHaveBeenCalled()
    expect(probe.ctx!.isRecording).toBe(false)
    expect(probe.ctx!.recordingFile).toBeNull()
    expect(probe.ctx!.startError).toContain('保存先')
  })

  it('PC音声より遅れて始まるマイクのチャンクにずれ量の初期オフセットが付く', async () => {
    const desktopCaptureStart = Date.now() - 12000
    const micCaptureStart = desktopCaptureStart + 2000 // マイクは 2 秒遅れて開始
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('separate'))
    })

    // desktop が先に起動する（逐次起動）
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    expect(mockAudioWorklet.instances[0].startWithConfig).toHaveBeenCalledWith({ type: 'desktop' })
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(desktopCaptureStart)

    // desktop の起動中（マイク未開始）に desktop のチャンクが届く
    await emitChunk(0, 1)

    // desktop 起動完了 → microphone の起動が始まる
    await act(async () => {
      resolvePendingStarts()
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(2))
    mockAudioWorklet.instances[1].getCaptureStartTime.mockReturnValue(micCaptureStart)

    // microphone の起動中に届いたチャンクも保持される
    await emitChunk(1, 1)

    await act(async () => {
      resolvePendingStarts()
    })
    await act(async () => {
      await startPromise
    })

    // 両ソースのチャンクが全て保存される
    await waitFor(() => expect(sessionStore.appendChunk).toHaveBeenCalledTimes(2))
    const calls = appendChunkCalls()
    const desktopCall = calls.find((c) => c.sourceId === 'desktop')
    const micCall = calls.find((c) => c.sourceId === 'microphone')
    expect(desktopCall).toBeDefined()
    expect(micCall).toBeDefined()

    // desktop は最も早いソースなので offset 0、
    // microphone は共有タイムライン上で 2 秒のずれ補正が付く
    expect(desktopCall!.audioOffsetSeconds).toBeCloseTo(0, 5)
    expect(micCall!.audioOffsetSeconds).toBeCloseTo(2.0, 1)

    // セッションの startedAt は最も早いキャプチャ開始（desktop）に合わせられる
    const params = sessionStore.createSession.mock.calls[0][0] as { createdAt?: string }
    expect(params.createdAt).toBe(new Date(desktopCaptureStart).toISOString())
  })

  it('ライブ表示用のチャンクオフセットも同じ補正になる', async () => {
    const desktopCaptureStart = Date.now() - 12000
    const micCaptureStart = desktopCaptureStart + 2500
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('separate'))
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(desktopCaptureStart)
    await act(async () => {
      resolvePendingStarts()
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(2))
    mockAudioWorklet.instances[1].getCaptureStartTime.mockReturnValue(micCaptureStart)
    await act(async () => {
      resolvePendingStarts()
    })
    await act(async () => {
      await startPromise
    })

    // 起動完了後のチャンクでも同じ初期オフセットから積み上がる
    await emitChunk(1, 1)
    const micChunk = probe.ctx!.recordingData.chunks.find((c) => c.sourceId === 'microphone')
    expect(micChunk).toBeDefined()
    expect(micChunk!.offsetSeconds).toBeCloseTo(2.5, 1)
  })
})
