// @vitest-environment jsdom
/**
 * AudioWorkletRecordingService の無音切りチャンク分割テスト（SD-2）
 *
 * 実サービスに合成 PCM（発話＋無音）を 128 サンプルフレームで流し、
 * - silence モードで可変長チャンクが無音位置で生成されること
 * - bytes モードで従来どおりバイト閾値で切れること
 * - 全チャンクの durationSeconds 合計が入力 PCM 総時間と一致し無音区間が欠落しないこと
 * を検証する。mp3Encoder.flush() は使わない（stop() 相当は残余の flushChunk で代替）。
 */
import { describe, it, expect } from 'vitest'
import {
  AudioWorkletRecordingService,
  type ChunkReadyEvent
} from '@renderer/features/recording/services/AudioWorkletRecordingService'

const RATE = 44100
const FRAME_LEN = 128

/** private 内部へアクセスするための構造的インターフェース（any 回避） */
interface ServiceInternals {
  isRecording: boolean
  mp3Encoder: unknown
  initializeMp3Encoder(): void
  processPcmData(pcmData: Float32Array, frameCount: number): void
  flushChunk(): void
}

const asInternals = (svc: AudioWorkletRecordingService): ServiceInternals =>
  svc as unknown as ServiceInternals

interface Harness {
  svc: AudioWorkletRecordingService
  internals: ServiceInternals
  chunks: ChunkReadyEvent[]
}

const makeService = (): Harness => {
  const chunks: ChunkReadyEvent[] = []
  const svc = new AudioWorkletRecordingService((e) => chunks.push(e))
  const internals = asInternals(svc)
  internals.initializeMp3Encoder()
  internals.isRecording = true
  return { svc, internals, chunks }
}

/** 正弦波（amp=0 で無音）の 1 フレームを生成。位相連続のため offset を引き回す */
const frameGen = (state: { offset: number }, amp: number, freq = 440): Float32Array => {
  const arr = new Float32Array(FRAME_LEN)
  for (let i = 0; i < FRAME_LEN; i++) {
    const t = (state.offset + i) / RATE
    arr[i] = amp !== 0 ? amp * Math.sin(2 * Math.PI * freq * t) : 0
  }
  state.offset += FRAME_LEN
  return arr
}

/** seconds 分のフレームを service に流す */
const feedSeconds = (
  internals: ServiceInternals,
  state: { offset: number },
  seconds: number,
  amp: number
): void => {
  const frames = Math.round((seconds * RATE) / FRAME_LEN)
  for (let f = 0; f < frames; f++) {
    const frame = frameGen(state, amp)
    internals.processPcmData(frame, frame.length)
  }
}

describe('AudioWorkletRecordingService（SD-2: 無音切り統合）', () => {
  it('MP3 モード: 発話 3.5s + 無音で可変長チャンクが約 3.9s で切れる', () => {
    const { svc, internals, chunks } = makeService()
    svc.setChunkingConfig({ mode: 'silence' })
    const st = { offset: 0 }

    feedSeconds(internals, st, 3.5, 0.1)
    expect(chunks).toHaveLength(0)
    feedSeconds(internals, st, 0.6, 0)

    expect(chunks.length).toBeGreaterThanOrEqual(1)
    const first = chunks[0]
    // 3.5 + 0.4 = 3.9s 付近（固定 3s/4s のバイト閾値では出ない値）
    expect(first.durationSeconds).toBeGreaterThanOrEqual(3.8)
    expect(first.durationSeconds).toBeLessThanOrEqual(4.1)
    expect(first.chunk.size).toBeGreaterThan(0)
  })

  it('WAV モード: 無音切りで可変長チャンクが生成され時間が保存される', () => {
    const { svc, internals, chunks } = makeService()
    svc.setOutputFormat('wav', RATE)
    svc.setChunkingConfig({ mode: 'silence' })
    const st = { offset: 0 }

    // 4s 発話 → 無音で切れる → さらに 3s 発話
    feedSeconds(internals, st, 4.0, 0.1)
    feedSeconds(internals, st, 0.5, 0)
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    expect(chunks[0].durationSeconds).toBeGreaterThanOrEqual(4.3)
    expect(chunks[0].durationSeconds).toBeLessThanOrEqual(4.6)

    feedSeconds(internals, st, 3.0, 0.1)
    feedSeconds(internals, st, 0.5, 0)

    // 残余を stop() 相当として flush し、合計時間が入力と一致するか検証
    internals.flushChunk()
    const total = chunks.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0)
    const inputTotal = 4.0 + 0.5 + 3.0 + 0.5
    // フレーム量子化（128/44100 = 約 2.9ms/フレーム）の誤差以内で一致
    expect(Math.abs(total - inputTotal)).toBeLessThan(0.02)
  })

  it('全チャンクの durationSeconds 合計が入力 PCM 総時間と一致し無音区間が欠落しない', () => {
    const { svc, internals, chunks } = makeService()
    svc.setChunkingConfig({ mode: 'silence' })
    const st = { offset: 0 }

    // 発話 3.5s → 無音 1.5s（切断をまたぐ）→ 発話 2s → 無音 1s
    feedSeconds(internals, st, 3.5, 0.1)
    feedSeconds(internals, st, 1.5, 0)
    feedSeconds(internals, st, 2.0, 0.1)
    feedSeconds(internals, st, 1.0, 0)
    internals.flushChunk() // stop() の残余フラッシュ相当

    const total = chunks.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0)
    const inputTotal = 3.5 + 1.5 + 2.0 + 1.0
    expect(Math.abs(total - inputTotal)).toBeLessThan(0.02)
    // 無音をまたいで複数チャンクに分かれている（少なくとも 2 チャンク）
    expect(chunks.length).toBeGreaterThanOrEqual(2)
  })

  it('bytes モード: 連続発話がバイト閾値で切れる（silence なら切れない条件）', () => {
    const { svc, internals, chunks } = makeService()
    // 後方互換 API: setChunkSizeThreshold は bytes モードへ切り替わる
    svc.setChunkSizeThreshold(64 * 1024)
    const st = { offset: 0 }

    // MP3 128kbps で 64KB ≈ 4s 相当。5s 連続発話すると閾値で 1 回切れる
    feedSeconds(internals, st, 5.0, 0.1)
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    // 閾値切断なので無音を待たず約 4s で切れる
    expect(chunks[0].durationSeconds).toBeLessThan(5.0)
  })

  it('silence モード: 連続発話 5s では無音がないため切れず 10s キャップで切れる', () => {
    const { svc, internals, chunks } = makeService()
    svc.setChunkingConfig({ mode: 'silence' })
    const st = { offset: 0 }

    feedSeconds(internals, st, 5.0, 0.1)
    expect(chunks).toHaveLength(0)

    feedSeconds(internals, st, 5.5, 0.1)
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    expect(chunks[0].durationSeconds).toBeGreaterThanOrEqual(9.9)
    expect(chunks[0].durationSeconds).toBeLessThanOrEqual(10.2)
  })

  it('setChunkingConfig(bytes) への切り替えで silence 検出は無効化される', () => {
    const { svc, internals, chunks } = makeService()
    svc.setChunkingConfig({ mode: 'silence' })
    svc.setChunkingConfig({ mode: 'bytes', thresholdBytes: 64 * 1024 })
    const st = { offset: 0 }

    // 発話 3.5s + 無音でも bytes モードなら閾値未満では切れない
    feedSeconds(internals, st, 3.5, 0.1)
    feedSeconds(internals, st, 0.6, 0)
    expect(chunks).toHaveLength(0)
  })
})

// @vitest-environment jsdom はファイル先頭で宣言済み
describe('チャンク生成時のバッファ切り離し（保持上限の自動停止での末尾重複の修正）', () => {
  const setup = (format: 'mp3' | 'wav') => {
    const chunks: ChunkReadyEvent[] = []
    let reentered = 0
    const svc = new AudioWorkletRecordingService((e) => {
      chunks.push(e)
      // コールバック内での再入フラッシュ（保持上限の自動停止で stop() が
      // 残余フラッシュを行うのと同じ構造）。バッファが切り離されていれば
      // 何も生成されないはず
      const before = chunks.length
      asInternals(svc).flushChunk()
      if (chunks.length > before) {
        reentered++
      }
    })
    const internals = asInternals(svc)
    internals.initializeMp3Encoder()
    svc.setOutputFormat(format, RATE)
    // 小さい閾値で確実にチャンクが切れるようにする
    svc.setChunkingConfig({ mode: 'bytes', thresholdBytes: 4096 })
    internals.isRecording = true
    return { chunks, internals, count: () => reentered }
  }

  for (const format of ['mp3', 'wav'] as const) {
    it(`${format}: コールバック内の再入フラッシュで重複チャンクが発生しない`, () => {
      const { chunks, internals, count } = setup(format)
      const state = { offset: 0 }
      // 6秒分を流してチャンクを1件以上生成させる
      // （バイト閾値は最小64KBに丸められるため短いと切れない）
      feedSeconds(internals, state, 6.0, 0.5)
      expect(chunks.length).toBeGreaterThan(0)
      // 再入フラッシュでは1件も追加されていない
      expect(count()).toBe(0)
    })
  }
})
