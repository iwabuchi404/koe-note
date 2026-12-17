/**
 * SpeechCppLiveEngine（main 側）のライブ文字起こし
 *
 * faster-whisper WS 版と同じコールバック面を持ちつつ、
 * mp3 チャンクを 16kHz WAV に変換して speech.cpp に POST する。
 * 検証ポイント:
 * - connect = ensureRunning（失敗は false + onError）
 * - sendChunk はキュー投入まで（結果は非同期で onChunkResult）
 * - セグメントはチャンク相対のまま引き渡す（WS 版と同じ意味論）
 * - 失敗は chunk_progress(failed) に落ちる
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import { SpeechCppLiveEngine } from '@main/services/speechCppLive'
import type { LiveTranscriptionCallbacks } from '@main/services/liveTranscription'
import type { TranscriptionResult } from '@shared/types'
import { postWavToServer } from '@main/services/engines/speechCppPost'

type Callbacks = {
  [K in keyof LiveTranscriptionCallbacks]: ReturnType<typeof vi.fn>
}

const makeCallbacks = (): Callbacks => ({
  onConnectionChange: vi.fn(),
  onChunkResult: vi.fn(),
  onChunkProgress: vi.fn(),
  onError: vi.fn()
})

const makeResult = (): TranscriptionResult => ({
  language: 'ja',
  duration: 3,
  segments: [
    { start: 0, end: 1.5, text: 'こんにちは' },
    { start: 1.5, end: 3, text: '世界' }
  ],
  created_at: Date.now(),
  segment_count: 2
})

/** キュー処理が完了するまで次のマイクロタスクまで待つ */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

describe('SpeechCppLiveEngine', () => {
  let callbacks: Callbacks
  let server: { ensureRunning: ReturnType<typeof vi.fn>, getBaseUrl: ReturnType<typeof vi.fn> }
  let postWav: ReturnType<typeof vi.fn>
  let convertToWav: ReturnType<typeof vi.fn>

  const makeEngine = () =>
    new SpeechCppLiveEngine({
      model: 'parakeet-tdt_ctc-0.6b-ja',
      language: 'ja',
      callbacks,
      server,
      postWav: postWav as unknown as typeof postWavToServer,
      convertToWav: convertToWav as unknown as (d: Uint8Array) => Promise<Buffer>
    })

  beforeEach(() => {
    callbacks = makeCallbacks()
    server = {
      ensureRunning: vi.fn(async () => undefined),
      getBaseUrl: vi.fn(() => 'http://127.0.0.1:9999')
    }
    postWav = vi.fn(async () => makeResult())
    convertToWav = vi.fn(async () => Buffer.from([0x52, 0x49, 0x46, 0x46]))
  })

  it('connect は ensureRunning の成功で true・コールバック true を返す', async () => {
    const engine = makeEngine()
    await expect(engine.connect()).resolves.toBe(true)
    expect(server.ensureRunning).toHaveBeenCalledWith('parakeet-tdt_ctc-0.6b-ja')
    expect(callbacks.onConnectionChange).toHaveBeenCalledWith(true)
  })

  it('connect 失敗は false + onError（例外は投げない）', async () => {
    server.ensureRunning.mockRejectedValue(new Error('バイナリが見つかりません'))
    const engine = makeEngine()
    await expect(engine.connect()).resolves.toBe(false)
    expect(callbacks.onError).toHaveBeenCalledWith('バイナリが見つかりません')
    expect(callbacks.onConnectionChange).toHaveBeenCalledWith(false)
  })

  it('未接続の sendChunk は false + onError', () => {
    const engine = makeEngine()
    const ok = engine.sendChunk({ chunkNumber: 1, data: new Uint8Array(10), timestamp: 1 })
    expect(ok).toBe(false)
    expect(callbacks.onError).toHaveBeenCalled()
  })

  it('sendChunk は processing を通知し、結果を onChunkResult に写す', async () => {
    const engine = makeEngine()
    await engine.connect()

    const ok = engine.sendChunk({
      chunkNumber: 3,
      data: new Uint8Array([1, 2, 3]),
      timestamp: 1700000000000
    })
    expect(ok).toBe(true)
    expect(callbacks.onChunkProgress).toHaveBeenCalledWith(
      expect.objectContaining({ chunkNumber: 3, status: 'processing' })
    )

    await vi.waitFor(() => expect(callbacks.onChunkResult).toHaveBeenCalled())
    expect(convertToWav).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]))
    expect(postWav).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'http://127.0.0.1:9999',
        uploadName: 'chunk-3.wav',
        language: 'ja'
      })
    )
    expect(callbacks.onChunkResult).toHaveBeenCalledWith(
      expect.objectContaining({
        chunkNumber: 3,
        text: 'こんにちは 世界',
        timestamp: 1700000000000
      })
    )
    // セグメントはチャンク相対のまま（呼び出し側がオフセットを足す）
    const result = callbacks.onChunkResult.mock.calls[0][0]
    expect(result.segments[0]).toMatchObject({ start: 0, end: 1.5 })
  })

  it('POST 失敗は chunk_progress(failed) に落ちる', async () => {
    postWav.mockRejectedValue(new Error('HTTP 500'))
    const engine = makeEngine()
    await engine.connect()
    engine.sendChunk({ chunkNumber: 7, data: new Uint8Array(4), timestamp: 1 })

    await vi.waitFor(() =>
      expect(callbacks.onChunkProgress).toHaveBeenCalledWith(
        expect.objectContaining({ chunkNumber: 7, status: 'failed', message: 'HTTP 500' })
      )
    )
    expect(callbacks.onChunkResult).not.toHaveBeenCalled()
  })

  it('連続チャンクは1つずつ順番に POST される', async () => {
    const order: number[] = []
    // クロージャ内の代入を TS の制御フロー解析が追えないため、プロパティで保持する
    const gate: { release: (() => void) | null } = { release: null }
    postWav.mockImplementation(async (opts: { uploadName: string }) => {
      const n = parseInt(opts.uploadName.replace(/\D/g, ''), 10)
      order.push(n)
      await new Promise<void>((resolve) => {
        gate.release = resolve
      })
      return makeResult()
    })

    const engine = makeEngine()
    await engine.connect()
    engine.sendChunk({ chunkNumber: 1, data: new Uint8Array(1), timestamp: 1 })
    engine.sendChunk({ chunkNumber: 2, data: new Uint8Array(1), timestamp: 2 })

    await flush()
    // 1つ目の POST が終わるまで2つ目は始まらない
    expect(order).toEqual([1])
    gate.release?.()
    await vi.waitFor(() => expect(order).toEqual([1, 2]))
  })

  it('disconnect 後の sendChunk は false', async () => {
    const engine = makeEngine()
    await engine.connect()
    engine.disconnect()
    expect(engine.sendChunk({ chunkNumber: 1, data: new Uint8Array(1), timestamp: 1 })).toBe(false)
    expect(callbacks.onConnectionChange).toHaveBeenLastCalledWith(false)
  })
})
