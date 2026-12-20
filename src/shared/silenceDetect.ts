/**
 * silenceDetect - ノイズフロア適応型の無音検出によるチャンク境界判定（SD-1）
 *
 * 録音パイプラインのチャンク分割を「固定バイト閾値」から
 * 「発話終了の無音で切る可変長」へ置き換えるための純粋ロジック。
 * Electron / DOM / Node に依存しない（テストで合成波形を直接流せる）。
 *
 * 不変条件（doc/archive/silence-chunking-plan.md §1）:
 * - 無音は「チャンクを閉じる位置」を決めるだけで、音声そのものは捨てない
 * - 純無音チャンクは maxChunkSeconds まで引っ張り、無音チャンクの連打を間引く
 * - 完全無音（RMS=0: デスクトップ無言）でも閾値が 0 に潰れないよう絶対下限を持つ
 * - 明確な発話フレームではノイズフロアを上げない（フロア汚染防止）
 *
 * 検出器は ChunkBoundaryDetector インターフェース越しに使い、
 * 将来 WebRTC VAD 等へ差し替えられる構造とする。
 */

/** チャンク境界判定の結果 */
export interface ChunkBoundaryDecision {
  /** 今このフレーム末尾でチャンクを閉じるべきか */
  shouldFlush: boolean
  /** 切断理由（ログ・テスト・デバッグ用） */
  reason: 'none' | 'silence' | 'max_duration'
  /** 現在のチャンク蓄積時間（秒）。flush 発火フレームではリセット前の値 */
  chunkDurationSeconds: number
  /** 現在フレームの RMS（0.0〜1.0） */
  rms: number
  /** 現在の無音判定閾値 */
  threshold: number
  /** 推定ノイズフロア */
  noiseFloor: number
  /** このチャンク内に発話（非無音フレーム）が 1 度でもあったか */
  hasSpeech: boolean
}

/** 差し替え可能なチャンク境界検出器インターフェース */
export interface ChunkBoundaryDetector {
  processFrame(samples: Float32Array, sampleRate: number): ChunkBoundaryDecision
  reset(): void
}

/** 無音検出パラメータ（DEFAULT_SILENCE_DETECT_CONFIG の型） */
export interface SilenceDetectConfig {
  /** ライブ認識の最小文脈長。これ未満では無音でも切らない */
  minChunkSeconds: number
  /** レイテンシ上限。無音が来なくてもここで強制切断 */
  maxChunkSeconds: number
  /** 無音とみなす継続時間（息継ぎの瞬断で切らないため） */
  silenceDurationSeconds: number
  /** noiseFloor × 倍率 = 動的閾値 */
  silenceMultiplier: number
  /** 絶対下限（約 -50dBFS。RMS=0 の完全無音で閾値が 0 に潰れるのを防ぐ） */
  minSilenceThreshold: number
  /** 絶対上限（約 -26dBFS。騒音環境で通常の話し声まで無音扱いされるのを防ぐ） */
  maxSilenceThreshold: number
  /** 録音開始直後の初期推定値 */
  initialNoiseFloor: number
  /** rms < noiseFloor 時の EMA 時定数（静寂への素早い追従） */
  noiseFloorDownTauSeconds: number
  /** rms >= noiseFloor 時の EMA 時定数（環境ノイズ上昇への緩やかな追従） */
  noiseFloorUpTauSeconds: number
  /** 明確な発話とみなす倍率（この発話フレームではフロアを上げない） */
  speechRejectMultiplier: number
}

/** 既定パラメータ（doc/archive/silence-chunking-plan.md §2.2） */
export const DEFAULT_SILENCE_DETECT_CONFIG: SilenceDetectConfig = {
  minChunkSeconds: 3.0,
  maxChunkSeconds: 10.0,
  silenceDurationSeconds: 0.4,
  silenceMultiplier: 2.5,
  minSilenceThreshold: 0.003,
  maxSilenceThreshold: 0.05,
  initialNoiseFloor: 0.005,
  noiseFloorDownTauSeconds: 0.4,
  noiseFloorUpTauSeconds: 6.0,
  speechRejectMultiplier: 4.0
}

/** フレームの RMS（二乗平均平方根）を返す。空なら 0 */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    sumSq += v * v
  }
  return Math.sqrt(sumSq / samples.length)
}

const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v))

/**
 * ノイズフロア適応型の無音検出チャンク境界検出器
 *
 * フレーム時間 dt = samples.length / sampleRate で時間積分するため、
 * 128 サンプル単位の AudioWorklet でも任意長のテスト供給でも同一動作する。
 */
export class SilenceChunkDetector implements ChunkBoundaryDetector {
  private readonly config: SilenceDetectConfig
  private noiseFloor: number
  private chunkDurationSeconds = 0
  private silenceSeconds = 0
  private hasSpeechInChunk = false

  constructor(config: Partial<SilenceDetectConfig> = {}) {
    this.config = { ...DEFAULT_SILENCE_DETECT_CONFIG, ...config }
    this.noiseFloor = this.config.initialNoiseFloor
  }

  processFrame(samples: Float32Array, sampleRate: number): ChunkBoundaryDecision {
    // 空入力・不正レート防御: 状態を変えず継続判定を返す
    if (samples.length === 0 || sampleRate <= 0) {
      return this.decision(false, 'none', 0)
    }

    const c = this.config
    const dt = samples.length / sampleRate
    const rms = computeRms(samples)

    // 1. 非対称 EMA でノイズフロアを更新
    if (rms < this.noiseFloor) {
      const alphaDown = 1 - Math.exp(-dt / c.noiseFloorDownTauSeconds)
      this.noiseFloor += alphaDown * (rms - this.noiseFloor)
    } else {
      // 明確な発話フレームではフロアを上げない（声で汚染されるのを防ぐ）
      const speechLevel = Math.max(c.minSilenceThreshold, this.noiseFloor) * c.speechRejectMultiplier
      if (rms <= speechLevel) {
        const alphaUp = 1 - Math.exp(-dt / c.noiseFloorUpTauSeconds)
        this.noiseFloor += alphaUp * (rms - this.noiseFloor)
      }
    }

    // 2. 動的閾値（絶対下限・上限でクランプ）
    const threshold = clamp(
      this.noiseFloor * c.silenceMultiplier,
      c.minSilenceThreshold,
      c.maxSilenceThreshold
    )

    // 3. 蓄積更新
    this.chunkDurationSeconds += dt
    if (rms < threshold) {
      this.silenceSeconds += dt
    } else {
      this.silenceSeconds = 0
      this.hasSpeechInChunk = true
    }

    // 4. 切断判定（最長キャップ優先）
    let shouldFlush = false
    let reason: ChunkBoundaryDecision['reason'] = 'none'
    if (this.chunkDurationSeconds >= c.maxChunkSeconds) {
      shouldFlush = true
      reason = 'max_duration'
    } else if (
      this.hasSpeechInChunk &&
      this.chunkDurationSeconds >= c.minChunkSeconds &&
      this.silenceSeconds >= c.silenceDurationSeconds
    ) {
      shouldFlush = true
      reason = 'silence'
    }

    const decision = this.decision(shouldFlush, reason, rms, threshold)

    // 5. flush 発火時はチャンク蓄積だけリセットする（noiseFloor は学習結果として保持）
    if (shouldFlush) {
      this.chunkDurationSeconds = 0
      this.silenceSeconds = 0
      this.hasSpeechInChunk = false
    }

    return decision
  }

  /** 録音開始/停止時の完全初期化（noiseFloor も初期値へ戻す） */
  reset(): void {
    this.noiseFloor = this.config.initialNoiseFloor
    this.chunkDurationSeconds = 0
    this.silenceSeconds = 0
    this.hasSpeechInChunk = false
  }

  private decision(
    shouldFlush: boolean,
    reason: ChunkBoundaryDecision['reason'],
    rms: number,
    threshold?: number
  ): ChunkBoundaryDecision {
    const c = this.config
    return {
      shouldFlush,
      reason,
      chunkDurationSeconds: this.chunkDurationSeconds,
      rms,
      threshold:
        threshold ??
        clamp(this.noiseFloor * c.silenceMultiplier, c.minSilenceThreshold, c.maxSilenceThreshold),
      noiseFloor: this.noiseFloor,
      hasSpeech: this.hasSpeechInChunk
    }
  }
}
