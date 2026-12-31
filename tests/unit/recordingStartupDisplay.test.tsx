// @vitest-environment jsdom
/**
 * 録音開始中に受信したチャンク・文字起こし結果のライブ表示維持（1c）
 *
 * セッション作成完了時に recordingData.chunks が空配列で初期化されると、
 * 開始処理中に受信済みのチャンクがライブ表示から消失する
 * （保存はされているのに表示に無い不整合。A3/A6）。
 *
 * ここでは表示用 state（recordingData.chunks）に対して以下を検証する:
 * - ケース1: セッション作成が遅延する間に届いたチャンクと認識結果が残る（マイク）
 * - ケース2: 「両方」で音源ごとの先行チャンクが残り、同じ chunkNumber を混同しない
 * - ケース3: 認識結果の到着順（全件先行/一部先行/全件後到着/順序逆転/完了と同時）
 * - ケース4: 開始失敗と再録音で前回の表示が混入しない、開始連打・拒否で消えない
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import type { ChunkTranscriptionResult } from '@shared/types'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import {
  mockAudioWorklet,
  resolvePendingStarts,
  resolveNextPendingStart,
  rejectNextPendingStart
} from '../mocks/audioWorklet'
import React from 'react'

vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', async () => ({
  AudioWorkletRecordingService: (await import('../mocks/audioWorklet')).MockAudioWorkletRecordingService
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

/** createSession を手動解決に差し替える。返り値の関数で解決する */
const deferCreateSession = () => {
  let resolveCreate: (value: { id: string }) => void = () => undefined
  sessionStore.createSession.mockImplementation(
    () =>
      new Promise<{ id: string }>((resolve) => {
        resolveCreate = resolve
      })
  )
  return () => {
    resolveCreate({ id: '20261115_134200_x4f2' })
  }
}

const displayChunks = () => probe.ctx!.recordingData.chunks

beforeEach(() => {
  mockAudioWorklet.mode = 'resolve'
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

describe('ケース1: セッション作成遅延中のチャンクの表示維持（マイク）', () => {
  it('作成完了前に届いた2チャンクと認識結果が開始完了後の表示に残り、保存内容と一致する', async () => {
    const resolveCreate = deferCreateSession()
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('microphone'))
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(Date.now())

    // セッション作成の完了前に 2 チャンク + 認識結果が届く
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await emitTranscription(0, 1, '冒頭の発言です')
    await emitTranscription(0, 2, '二番目の発言です')

    // セッション作成を完了させ、開始処理を終える
    await act(async () => {
      resolveCreate()
    })
    await act(async () => {
      await startPromise
    })
    expect(probe.ctx!.isRecording).toBe(true)

    // 表示用チャンク: 番号・順序・本文・認識状態が残っている
    const chunks = displayChunks()
    expect(chunks.map((c) => c.id)).toEqual([1, 2])
    expect(chunks[0].transcriptionText).toBe('冒頭の発言です')
    expect(chunks[1].transcriptionText).toBe('二番目の発言です')
    expect(chunks[0].transcriptionStatus).toBe('completed')
    expect(chunks[1].transcriptionStatus).toBe('completed')

    // セッションへの保存も同じ順序で行われる
    await waitFor(() => expect(sessionStore.appendChunk).toHaveBeenCalledTimes(2))
    const saved = sessionStore.appendChunk.mock.calls.map(
      (c) => (c[0] as { chunkNumber: number }).chunkNumber
    )
    expect(saved).toEqual([1, 2])

    // 開始完了後に届くチャンクは重複なく末尾に追加される
    await emitChunk(0, 3)
    await emitTranscription(0, 3, '三番目の発言です')
    const after = displayChunks()
    expect(after.map((c) => c.id)).toEqual([1, 2, 3])
    expect(after[2].transcriptionText).toBe('三番目の発言です')

    // 後始末
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })
})

describe('ケース2: 「両方」で音源ごとの先行チャンクを混同しない', () => {
  it('PC音声先行・マイク後追いのチャンクが音源別に残り、開始時刻補正と時系列が維持される', async () => {
    mockAudioWorklet.mode = 'pending'
    await renderProvider()

    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('separate'))
    })
    // desktop が先に起動開始される（startOrder で desktop 優先）
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))

    const desktopStart = Date.now() - 4000
    const micStart = Date.now() - 1000
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(desktopStart)

    // PC音声だけ起動完了し、マイク起動を待っている間に PC音声のチャンクが届く
    await act(async () => {
      resolveNextPendingStart()
    })
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await emitTranscription(0, 1, 'PC音声の先行発言')

    // マイク起動完了 → 両方の音源でチャンクが届く
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(2))
    mockAudioWorklet.instances[1].getCaptureStartTime.mockReturnValue(micStart)
    await act(async () => {
      resolveNextPendingStart()
    })

    // セッション作成前後にまたがって認識結果を受信するため作成を遅延させる
    // （createSession は起動完了後に呼ばれる。ここでは即時解決済みなので、
    //  マイク解決直後のチャンクは作成前後どちらにもなりうる。
    //  表示の不変条件は到着順に関係ない）
    await emitChunk(0, 3)
    await emitChunk(1, 1)
    await emitTranscription(1, 1, 'マイクの発言')
    await emitChunk(1, 2)

    await act(async () => {
      await startPromise
    })
    expect(probe.ctx!.isRecording).toBe(true)

    const chunks = displayChunks()
    // PC音声 1,2,3 とマイク 1,2 がすべて残っている
    const desktop = chunks.filter((c) => c.sourceId === 'desktop')
    const mic = chunks.filter((c) => c.sourceId === 'microphone')
    expect(desktop.map((c) => c.id)).toEqual([1, 2, 3])
    expect(mic.map((c) => c.id)).toEqual([1, 2])

    // 同じ chunkNumber 1 でも音源を混同しない: 認識結果はそれぞれ正しいチャンクに乗る
    expect(desktop[0].transcriptionText).toBe('PC音声の先行発言')
    expect(mic[0].transcriptionText).toBe('マイクの発言')
    expect(desktop[0].transcriptionText).not.toBe('マイクの発言')

    // 開始時刻補正: PC音声は 0 始まり、マイクは遅れ分だけ正のオフセットを持つ
    expect(desktop[0].offsetSeconds).toBeCloseTo(0, 1)
    expect(mic[0].offsetSeconds!).toBeGreaterThan(0)
    // 時系列: PC音声の先行チャンクはマイクのチャンクより前に位置する
    expect(desktop[1].offsetSeconds!).toBeLessThan(mic[0].offsetSeconds! + 3)

    // 保存側も音源を混同しない
    await waitFor(() => expect(sessionStore.appendChunk).toHaveBeenCalledTimes(5))
    const savedMic = sessionStore.appendChunk.mock.calls
      .map((c) => c[0] as { sourceId: string; chunkNumber: number })
      .filter((c) => c.sourceId === 'microphone')
    expect(savedMic.map((c) => c.chunkNumber)).toEqual([1, 2])

    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })
})

describe('ケース3: 文字起こし結果の到着順', () => {
  const startWithDelayedSession = async () => {
    const resolveCreate = deferCreateSession()
    await renderProvider()
    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig('microphone'))
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(Date.now())
    return { resolveCreate, startPromise: startPromise! }
  }

  const finishStart = async (
    resolveCreate: () => void,
    startPromise: Promise<string | null>
  ) => {
    await act(async () => {
      resolveCreate()
    })
    await act(async () => {
      await startPromise
    })
    expect(probe.ctx!.isRecording).toBe(true)
  }

  it('全結果が開始完了前に到着しても残る', async () => {
    const { resolveCreate, startPromise } = await startWithDelayedSession()
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await emitTranscription(0, 1, '一件目')
    await emitTranscription(0, 2, '二件目')
    await finishStart(resolveCreate, startPromise)

    const chunks = displayChunks()
    expect(chunks).toHaveLength(2)
    expect(chunks[0].transcriptionText).toBe('一件目')
    expect(chunks[1].transcriptionText).toBe('二件目')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('一部の結果だけ開始完了前に到着しても、先行分と後到着分の両方が残る', async () => {
    const { resolveCreate, startPromise } = await startWithDelayedSession()
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await emitTranscription(0, 1, '先行の結果')
    await finishStart(resolveCreate, startPromise)
    await emitTranscription(0, 2, '後着の結果')

    const chunks = displayChunks()
    expect(chunks[0].transcriptionText).toBe('先行の結果')
    expect(chunks[1].transcriptionText).toBe('後着の結果')
    expect(chunks[1].transcriptionStatus).toBe('completed')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('全結果が開始完了後に到着しても正しく乗る', async () => {
    const { resolveCreate, startPromise } = await startWithDelayedSession()
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await finishStart(resolveCreate, startPromise)
    await emitTranscription(0, 1, '完了後一件目')
    await emitTranscription(0, 2, '完了後二件目')

    const chunks = displayChunks()
    expect(chunks[0].transcriptionText).toBe('完了後一件目')
    expect(chunks[1].transcriptionText).toBe('完了後二件目')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('結果がチャンク番号の順序と異なって到着しても正しいチャンクに乗る', async () => {
    const { resolveCreate, startPromise } = await startWithDelayedSession()
    await emitChunk(0, 1)
    await emitChunk(0, 2)
    await emitChunk(0, 3)
    // 逆順で到着
    await emitTranscription(0, 3, '三番')
    await emitTranscription(0, 1, '一番')
    await finishStart(resolveCreate, startPromise)
    await emitTranscription(0, 2, '二番')

    const chunks = displayChunks()
    expect(chunks.map((c) => c.id)).toEqual([1, 2, 3])
    expect(chunks[0].transcriptionText).toBe('一番')
    expect(chunks[1].transcriptionText).toBe('二番')
    expect(chunks[2].transcriptionText).toBe('三番')
    // 重複しない
    expect(chunks.filter((c) => c.id === 1)).toHaveLength(1)
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('開始完了とほぼ同時に到着した結果も残る', async () => {
    const { resolveCreate, startPromise } = await startWithDelayedSession()
    await emitChunk(0, 1)
    // セッション作成の解決と同じタイミングで結果が届く
    await act(async () => {
      resolveCreate()
    })
    await emitTranscription(0, 1, '同時到着の結果')
    await act(async () => {
      await startPromise
    })
    expect(probe.ctx!.isRecording).toBe(true)

    const chunks = displayChunks()
    expect(chunks).toHaveLength(1)
    expect(chunks[0].transcriptionText).toBe('同時到着の結果')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })
})

describe('ケース4: 開始失敗と再録音', () => {
  it('先行チャンク受信後にセッション作成が失敗し、再録音に前回の表示が混入しない', async () => {
    const resolveCreate = deferCreateSession()
    sessionStore.createSession.mockRejectedValue(new Error('disk full'))
    await renderProvider()

    let outcome: Promise<{ ok: boolean }> | null = null
    await act(async () => {
      outcome = probe.ctx!.startRecording(makeConfig('microphone')).then(
        () => ({ ok: true }),
        () => ({ ok: false })
      )
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    await emitChunk(0, 1)
    await emitTranscription(0, 1, '失敗した録音の発言')
    resolveCreate()
    await act(async () => {
      await outcome
    })
    expect((await outcome!).ok).toBe(false)
    expect(probe.ctx!.isRecording).toBe(false)

    // 新しい録音を正常に開始する
    sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig('microphone'))
    })
    expect(probe.ctx!.isRecording).toBe(true)

    // 失敗した録音のチャンク・認識結果は残っていない
    const chunks = displayChunks()
    expect(chunks.some((c) => c.transcriptionText === '失敗した録音の発言')).toBe(false)
    expect(chunks).toHaveLength(0)

    // 新しい録音のチャンクは正しく表示される
    const idx = mockAudioWorklet.instances.length - 1
    await emitChunk(idx, 1)
    await emitTranscription(idx, 1, '新しい録音の発言')
    expect(displayChunks().map((c) => c.id)).toEqual([1])
    expect(displayChunks()[0].transcriptionText).toBe('新しい録音の発言')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('「両方」でPC音声の先行チャンク受信後にマイク起動が失敗し、再録音に混入しない', async () => {
    mockAudioWorklet.mode = 'pending'
    await renderProvider()

    let outcome: Promise<{ ok: boolean }> | null = null
    await act(async () => {
      outcome = probe.ctx!.startRecording(makeConfig('separate')).then(
        () => ({ ok: true }),
        () => ({ ok: false })
      )
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    // PC音声は起動成功し先行チャンクを受信
    await act(async () => {
      resolveNextPendingStart()
    })
    await emitChunk(0, 1)
    await emitTranscription(0, 1, 'PC音声だけ届いた発言')

    // マイクの起動に失敗する
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(2))
    await act(async () => {
      rejectNextPendingStart(new Error('mic init failed'))
    })
    await act(async () => {
      await outcome
    })
    expect((await outcome!).ok).toBe(false)
    expect(probe.ctx!.isRecording).toBe(false)

    // 再録音は正常に開始でき、前回の表示が混入しない
    mockAudioWorklet.mode = 'resolve'
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig('microphone'))
    })
    expect(probe.ctx!.isRecording).toBe(true)
    expect(displayChunks().some((c) => c.transcriptionText === 'PC音声だけ届いた発言')).toBe(false)
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('開始連打では二重開始が拒否され、受信済みチャンクが消えない', async () => {
    const resolveCreate = deferCreateSession()
    await renderProvider()

    let firstStart: Promise<string | null> | null = null
    await act(async () => {
      firstStart = probe.ctx!.startRecording(makeConfig('microphone'))
    })
    await waitFor(() => expect(mockAudioWorklet.instances).toHaveLength(1))
    mockAudioWorklet.instances[0].getCaptureStartTime.mockReturnValue(Date.now())
    await emitChunk(0, 1)
    await emitTranscription(0, 1, '連打時の発言')

    // 開始処理中に再度開始を要求する（拒否される）
    let secondResult: string | null | undefined
    await act(async () => {
      secondResult = await probe.ctx!.startRecording(makeConfig('microphone'))
    })
    expect(secondResult).toBeNull()
    // サービスは増えていない（二重開始していない）
    expect(mockAudioWorklet.instances).toHaveLength(1)

    // 最初の開始を完了させる
    await act(async () => {
      resolveCreate()
    })
    await act(async () => {
      await firstStart
    })
    expect(probe.ctx!.isRecording).toBe(true)

    // 受信済みチャンクは消えていない
    const chunks = displayChunks()
    expect(chunks.map((c) => c.id)).toEqual([1])
    expect(chunks[0].transcriptionText).toBe('連打時の発言')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('録音中の開始要求は拒否され、表示中のチャンクが消えない', async () => {
    await renderProvider()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig('microphone'))
    })
    expect(probe.ctx!.isRecording).toBe(true)
    await emitChunk(0, 1)
    await emitTranscription(0, 1, '録音中の発言')

    let secondResult: string | null | undefined
    await act(async () => {
      secondResult = await probe.ctx!.startRecording(makeConfig('microphone'))
    })
    expect(secondResult).toBeNull()

    const chunks = displayChunks()
    expect(chunks.map((c) => c.id)).toEqual([1])
    expect(chunks[0].transcriptionText).toBe('録音中の発言')
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })
})

// resolvePendingStarts は import しないと tree-shaking で落ちる場合があるため参照を保持
void resolvePendingStarts
