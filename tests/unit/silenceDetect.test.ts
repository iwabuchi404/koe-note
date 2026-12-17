/**
 * SilenceChunkDetector の合成波形テスト（SD-1）
 *
 * doc/silence-chunking-plan.md §4 SD-1 の 9 ケースを網羅する。
 * 128 サンプル単位の Float32Array フレーム供給で、実際の時刻・理由を数値検証する。
 */
import { describe, it, expect } from 'vitest'
import {
  SilenceChunkDetector,
  computeRms,
  DEFAULT_SILENCE_DETECT_CONFIG,
  type ChunkBoundaryDecision
} from '@shared/silenceDetect'

const FRAME_LEN = 128

/**
 * 正弦波（amplitude=0 で無音）を seconds 分だけ 128 サンプルフレームで供給し、
 * 全 decision を返す。位相は連続させるため sampleOffset を引き回す。
 */
function feedSeconds(
  detector: SilenceChunkDetector,
  seconds: number,
  amplitude: number,
  sampleRate: number,
  state: { sampleOffset: number } = { sampleOffset: 0 },
  freq = 440
): ChunkBoundaryDecision[] {
  const totalFrames = Math.round((seconds * sampleRate) / FRAME_LEN)
  const decisions: ChunkBoundaryDecision[] = []
  for (let f = 0; f < totalFrames; f++) {
    const arr = new Float32Array(FRAME_LEN)
    for (let i = 0; i < FRAME_LEN; i++) {
      const t = (state.sampleOffset + f * FRAME_LEN + i) / sampleRate
      arr[i] = amplitude !== 0 ? amplitude * Math.sin(2 * Math.PI * freq * t) : 0
    }
    state.sampleOffset += FRAME_LEN
    decisions.push(detector.processFrame(arr, sampleRate))
  }
  return decisions
}

/** decision 列から最初の flush を探す（なければ undefined） */
const firstFlush = (ds: ChunkBoundaryDecision[]): ChunkBoundaryDecision | undefined =>
  ds.find((d) => d.shouldFlush)

describe('computeRms', () => {
  it('正弦波の RMS は amplitude/√2 に近い', () => {
    const arr = new Float32Array(4410)
    for (let i = 0; i < arr.length; i++) arr[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / 44100)
    expect(computeRms(arr)).toBeCloseTo(0.1 / Math.sqrt(2), 3)
  })

  it('空配列は 0', () => {
    expect(computeRms(new Float32Array(0))).toBe(0)
  })
})

describe('SilenceChunkDetector', () => {
  const RATE = 44100

  it('1. 発話 3.5s → 無音で silence 切断（約 3.9s）', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    const d1 = feedSeconds(det, 3.5, 0.1, RATE, st)
    expect(firstFlush(d1)).toBeUndefined()

    const d2 = feedSeconds(det, 0.6, 0, RATE, st)
    const flush = firstFlush(d2)
    expect(flush).toBeDefined()
    expect(flush!.reason).toBe('silence')
    // 3.5 + 0.4 = 3.9s 付近（フレーム量子化誤差 ±0.05s）
    expect(flush!.chunkDurationSeconds).toBeGreaterThanOrEqual(3.85)
    expect(flush!.chunkDurationSeconds).toBeLessThanOrEqual(4.0)
  })

  it('2. 短い発話 1.0s → 無音 0.5s では minChunkSeconds 未満で切れない', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    feedSeconds(det, 1.0, 0.1, RATE, st)
    const d = feedSeconds(det, 0.5, 0, RATE, st)
    expect(firstFlush(d)).toBeUndefined()
    // そのまま無音が続くと 3.0s 到達時点で切れる（min 到達 + 無音継続済み）
    const d2 = feedSeconds(det, 1.6, 0, RATE, st)
    const flush = firstFlush(d2)
    expect(flush).toBeDefined()
    expect(flush!.chunkDurationSeconds).toBeGreaterThanOrEqual(2.95)
  })

  it('3. 発話中の短い息継ぎ（無音 0.2s）では切れない', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    // 2s 発話 → 0.2s 無音 → 2s 発話、と繰り返す
    const all: ChunkBoundaryDecision[] = []
    for (let i = 0; i < 3; i++) {
      all.push(...feedSeconds(det, 2.0, 0.1, RATE, st))
      all.push(...feedSeconds(det, 0.2, 0, RATE, st))
    }
    // 合計 6.6s 時点では silence 切断がないこと（0.2s < 0.4s で無音蓄積がリセットされる）
    expect(all.filter((d) => d.shouldFlush && d.reason === 'silence')).toHaveLength(0)
  })

  it('4. 連続発話 12s は 10.0s で max_duration 強制切断', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    const d = feedSeconds(det, 12.0, 0.1, RATE, st)
    const flush = firstFlush(d)
    expect(flush).toBeDefined()
    expect(flush!.reason).toBe('max_duration')
    expect(flush!.chunkDurationSeconds).toBeGreaterThanOrEqual(9.95)
    expect(flush!.chunkDurationSeconds).toBeLessThanOrEqual(10.1)
  })

  it('5. 完全無音（RMS=0）25s は 3s 連打せず 10s 間隔で切断', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    const d = feedSeconds(det, 25.0, 0, RATE, st)
    const flushes = d.filter((x) => x.shouldFlush)
    // 10s / 20s の 2 回だけ（3 秒間隔なら 8 回切れる計算）
    expect(flushes).toHaveLength(2)
    expect(flushes[0].reason).toBe('max_duration')
    expect(flushes[0].chunkDurationSeconds).toBeGreaterThanOrEqual(9.95)
    expect(flushes[1].chunkDurationSeconds).toBeGreaterThanOrEqual(9.95)
    // 発話なしのまま
    expect(flushes[0].hasSpeech).toBe(false)
    // 閾値は 0 に潰れず下限で張り付く
    expect(flushes[0].threshold).toBeCloseTo(DEFAULT_SILENCE_DETECT_CONFIG.minSilenceThreshold, 5)
  })

  it('6. 録音冒頭から大声で発話してもノイズフロアが汚染されない', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    // いきなり amplitude 0.5（RMS ≈ 0.35）で 4s 発話
    const d1 = feedSeconds(det, 4.0, 0.5, RATE, st)
    // 発話中はフロアが初期値近辺を維持（声で持ち上がらない）
    const last = d1[d1.length - 1]
    expect(last.noiseFloor).toBeLessThan(0.01)

    const d2 = feedSeconds(det, 0.6, 0, RATE, st)
    const flush = firstFlush(d2)
    expect(flush).toBeDefined()
    expect(flush!.reason).toBe('silence')
    // 4.0 + 0.4 = 4.4s 付近
    expect(flush!.chunkDurationSeconds).toBeGreaterThanOrEqual(4.3)
    expect(flush!.chunkDurationSeconds).toBeLessThanOrEqual(4.5)
  })

  it('7. 環境ノイズ上昇（0.002 → 0.012）にフロアが追従し発話判定を維持する', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    // 定常ノイズ RMS 0.002（amplitude = 0.002*√2）に 5 秒さらす → フロア下方適応
    const amp1 = 0.002 * Math.sqrt(2)
    feedSeconds(det, 5.0, amp1, RATE, st, 100)
    // ノイズが 0.012 に上昇（amplitude 0.012*√2）: フロアは即座には跳ねず時定数 6s で追従
    const amp2 = 0.012 * Math.sqrt(2)
    const d1 = feedSeconds(det, 3.0, amp2, RATE, st, 100)
    const floorAt3s = d1[d1.length - 1].noiseFloor
    // 3 秒では追従途中（α はゆっくり）だが初期値 0.002 台からは上がっている
    expect(floorAt3s).toBeGreaterThan(0.003)
    expect(floorAt3s).toBeLessThan(0.012)
    // さらに 10 秒さらすと 0.012 近辺まで追従する
    const d2 = feedSeconds(det, 10.0, amp2, RATE, st, 100)
    const floorAt13s = d2[d2.length - 1].noiseFloor
    expect(floorAt13s).toBeGreaterThan(0.008)
    // このフロアでも閾値は上限 0.05 を超えず、強い発話（0.1）は無音扱いされない
    const d3 = feedSeconds(det, 1.0, 0.1, RATE, st)
    const anySpeech = d3.some((x) => x.hasSpeech)
    expect(anySpeech).toBe(true)
  })

  it('8. 切断後も noiseFloor は保持され reset() で初期化される', () => {
    const det = new SilenceChunkDetector()
    const st = { sampleOffset: 0 }
    // 静かな環境（RMS 0.001）に慣らしてフロアを下げる
    feedSeconds(det, 3.0, 0.001 * Math.sqrt(2), RATE, st, 100)
    // 発話 → 無音で切断
    feedSeconds(det, 3.5, 0.1, RATE, st)
    const d = feedSeconds(det, 0.6, 0.001 * Math.sqrt(2), RATE, st, 100)
    const flush = firstFlush(d)
    expect(flush).toBeDefined()
    const floorAfterFlush = flush!.noiseFloor
    expect(floorAfterFlush).toBeLessThan(DEFAULT_SILENCE_DETECT_CONFIG.initialNoiseFloor)
    // flush 直後のフレームでもフロアは保持されている（初期値に戻っていない）
    const dNext = feedSeconds(det, 0.1, 0, RATE, st)
    expect(dNext[0].noiseFloor).toBeLessThan(DEFAULT_SILENCE_DETECT_CONFIG.initialNoiseFloor)
    // reset() で初期値へ戻る（低下していた floorAfterFlush ≈ 0.001 から 0.005 付近へ復帰）
    det.reset()
    const dAfterReset = feedSeconds(det, 0.05, 0, RATE, st)
    expect(dAfterReset[0].noiseFloor).toBeGreaterThan(0.004)
    expect(dAfterReset[0].noiseFloor).toBeLessThanOrEqual(
      DEFAULT_SILENCE_DETECT_CONFIG.initialNoiseFloor + 1e-9
    )
  })

  it('9. 44.1kHz / 48kHz / 16kHz で同じ時間ルールが成立する', () => {
    for (const rate of [44100, 48000, 16000]) {
      const det = new SilenceChunkDetector()
      const st = { sampleOffset: 0 }
      feedSeconds(det, 3.5, 0.1, rate, st)
      const d = feedSeconds(det, 0.6, 0, rate, st)
      const flush = firstFlush(d)
      expect(flush, `rate=${rate}`).toBeDefined()
      expect(flush!.reason).toBe('silence')
      expect(flush!.chunkDurationSeconds).toBeGreaterThanOrEqual(3.8)
      expect(flush!.chunkDurationSeconds).toBeLessThanOrEqual(4.05)
    }
  })

  it('空フレーム・不正レートは状態を変えず継続判定を返す', () => {
    const det = new SilenceChunkDetector()
    const before = det.processFrame(new Float32Array(FRAME_LEN), 44100)
    const empty = det.processFrame(new Float32Array(0), 44100)
    expect(empty.shouldFlush).toBe(false)
    expect(empty.chunkDurationSeconds).toBe(before.chunkDurationSeconds)
    const badRate = det.processFrame(new Float32Array(FRAME_LEN), 0)
    expect(badRate.shouldFlush).toBe(false)
  })
})
