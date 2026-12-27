// @vitest-environment jsdom
/**
 * 録音開始直後の文字起こしエンジン起動レースのテスト（v1.0.3 冒頭欠落バグ修正）
 *
 * エンジン接続が遅れている間に生成されたチャンクが、
 * - 接続完了までは送信されずキューに保持されること
 * - 接続完了後に順番どおり全て送信されること
 * - 「サーバーに接続されていません」等のエラー表示を出さないこと
 * を実サービス（AudioWorkletRecordingService）で検証する。
 *
 * ユーザー受け入れ条件: エンジン接続を10秒遅らせ、その間に2チャンク以上
 * 生成されても文字起こしが全て残ること。接続は deferred で制御する
 * （遅延の長さ自体は振る舞いに影響しないため、接続完了まで待機する形で再現する）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  AudioWorkletRecordingService,
  type ChunkReadyEvent
} from '@renderer/features/recording/services/AudioWorkletRecordingService'

const RATE = 44100
const FRAME_LEN = 128

/** private 内部へアクセスするための構造的インターフェース（any 回避） */
interface ServiceInternals {
  isRecording: boolean
  transcriptionStartupPhase: 'idle' | 'connecting' | 'done'
  transcriptionInitPromise: Promise<void> | null
  initializeMp3Encoder(): void
  initializeTranscriptionService(): Promise<void>
  disconnectTranscriptionService(): Promise<void>
  processPcmData(pcmData: Float32Array, frameCount: number): void
  flushChunk(): void
}

const asInternals = (svc: AudioWorkletRecordingService): ServiceInternals =>
  svc as unknown as ServiceInternals

/** 正弦波 1 フレームを生成する */
const frameGen = (state: { offset: number }, amp = 0.1): Float32Array => {
  const arr = new Float32Array(FRAME_LEN)
  for (let i = 0; i < FRAME_LEN; i++) {
    const t = (state.offset + i) / RATE
    arr[i] = amp * Math.sin(2 * Math.PI * 440 * t)
  }
  state.offset += FRAME_LEN
  return arr
}

/** seconds 分のフレームを service に流す */
const feedSeconds = (
  internals: ServiceInternals,
  state: { offset: number },
  seconds: number
): void => {
  const frames = Math.round((seconds * RATE) / FRAME_LEN)
  for (let f = 0; f < frames; f++) {
    internals.processPcmData(frameGen(state), FRAME_LEN)
  }
}

interface Harness {
  svc: AudioWorkletRecordingService
  internals: ServiceInternals
  chunks: ChunkReadyEvent[]
  errors: Error[]
  sendChunkSpy: ReturnType<typeof vi.fn>
  connectSpy: ReturnType<typeof vi.fn>
  resolveConnect: (connected: boolean) => void
}

const makeService = (): Harness => {
  const chunks: ChunkReadyEvent[] = []
  const errors: Error[] = []
  const sendChunkSpy = vi.fn().mockResolvedValue(true)
  let resolveConnect: (connected: boolean) => void = () => undefined
  const connectSpy = vi.fn().mockImplementation(
    () => new Promise<boolean>((resolve) => { resolveConnect = resolve })
  )

  // IpcTranscriptionEngine が使う electronAPI を最小構成で差し込む
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    transcriptionConnect: connectSpy,
    transcriptionSendChunk: sendChunkSpy,
    transcriptionDisconnect: vi.fn().mockResolvedValue(undefined),
    onTranscriptionConnection: () => () => undefined,
    onTranscriptionResult: () => () => undefined,
    onTranscriptionProgress: () => () => undefined,
    onTranscriptionError: () => () => undefined,
    logWrite: vi.fn().mockResolvedValue(undefined)
  }

  const svc = new AudioWorkletRecordingService(
    (e) => chunks.push(e),
    (error) => errors.push(error)
  )
  svc.setTranscriptionConfig({
    enabled: true,
    serverUrl: 'ws://localhost:8770',
    language: 'ja'
  })
  const internals = asInternals(svc)
  internals.initializeMp3Encoder()
  internals.isRecording = true
  return { svc, internals, chunks, errors, sendChunkSpy, connectSpy, resolveConnect: (v) => resolveConnect(v) }
}

/** エンジン起動を開始する（start() と同じく非ブロッキング） */
const beginEngineStartup = (internals: ServiceInternals): void => {
  internals.transcriptionStartupPhase = 'connecting'
  internals.transcriptionInitPromise = internals.initializeTranscriptionService()
}

describe('録音開始レース: エンジン接続遅延中のチャンク保持', () => {
  let st: { offset: number }

  beforeEach(() => {
    st = { offset: 0 }
  })

  it('接続遅延中に2チャンク生成されても、接続後に順番どおり全て送信される', async () => {
    const h = makeService()
    beginEngineStartup(h.internals)

    // エンジン接続が完了しない間に 2 チャンク生成する
    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()
    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()
    expect(h.chunks).toHaveLength(2)

    // 未接続の間は送信されない（キューに保持される）
    await new Promise((r) => setTimeout(r, 20))
    expect(h.sendChunkSpy).not.toHaveBeenCalled()

    // 接続が完了すると保持分が順番どおり送信される
    h.resolveConnect(true)
    await vi.waitFor(() => expect(h.sendChunkSpy).toHaveBeenCalledTimes(2))
    const sentNumbers = h.sendChunkSpy.mock.calls.map((c) => (c[0] as { chunkNumber: number }).chunkNumber)
    expect(sentNumbers).toEqual([1, 2])

    // 起動レースでエラー表示は出さない
    expect(h.errors).toHaveLength(0)
  })

  it('接続後に生成されたチャンクは保持分に続いて順序よく送信される', async () => {
    const h = makeService()
    beginEngineStartup(h.internals)

    // 接続前に 1 チャンク、接続後にさらに 1 チャンク
    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()
    h.resolveConnect(true)
    await vi.waitFor(() => expect(h.sendChunkSpy).toHaveBeenCalledTimes(1))

    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()
    await vi.waitFor(() => expect(h.sendChunkSpy).toHaveBeenCalledTimes(2))
    const sentNumbers = h.sendChunkSpy.mock.calls.map((c) => (c[0] as { chunkNumber: number }).chunkNumber)
    expect(sentNumbers).toEqual([1, 2])
    expect(h.errors).toHaveLength(0)
  })

  it('接続に失敗した場合は1度だけエラーを通知し、チャンクごとのエラーは出さない', async () => {
    const h = makeService()
    beginEngineStartup(h.internals)

    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()
    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()

    // 接続失敗: 保持分は破棄され、エラーは1度だけ
    h.resolveConnect(false)
    await vi.waitFor(() => expect(h.errors.length).toBe(1))
    expect(h.errors[0].message).toContain('接続できませんでした')

    // 失敗後のチャンクも従来どおり失効するが、エラーは増えない
    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()
    await new Promise((r) => setTimeout(r, 20))
    expect(h.errors.length).toBe(1)
    expect(h.sendChunkSpy).not.toHaveBeenCalled()
  })

  it('停止後に接続が完了しても生成済みチャンクを送信する', async () => {
    const h = makeService()
    beginEngineStartup(h.internals)

    feedSeconds(h.internals, st, 0.5)
    h.internals.flushChunk()

    // 接続完了前に停止（stop() 相当の状態遷移）
    h.internals.isRecording = false
    h.resolveConnect(true)
    await new Promise((r) => setTimeout(r, 20))

    expect(h.sendChunkSpy).toHaveBeenCalledTimes(1)
  })

  it('切断は起動中の初期化完了を待って直列化される（再起動レース防止）', async () => {
    const h = makeService()
    beginEngineStartup(h.internals)

    // 初期化が完了しない間に切断を開始する（stop() のクリーンアップ相当）
    h.internals.isRecording = false
    let disconnected = false
    const disconnecting = h.internals.disconnectTranscriptionService().then(() => {
      disconnected = true
    })

    // 接続が完了するまでは切断も完了しない
    await new Promise((r) => setTimeout(r, 20))
    expect(disconnected).toBe(false)

    h.resolveConnect(true)
    await disconnecting
    expect(disconnected).toBe(true)
    expect(h.sendChunkSpy).not.toHaveBeenCalled()
  })
})
