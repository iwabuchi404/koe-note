/**
 * audioBlocks - 通し音声清書（MT-1）の純粋ロジック
 *
 * セッションのチャンクを連続 PCM に復元し、清書用ブロックに分割する。
 * fs・Electron に触れない純粋関数のみ（デコードは main 側 audioContinuous）。
 *
 * 設計（doc/ux-improvement-plan.md §2.5）:
 *   - チャンクは audioOffsetSeconds の実位置に配置し、ギャップは無音補填する
 *     （欠落チャンクで後続のタイムスタンプがずれないように）
 *   - ブロック長は whisper の内部窓（30秒）に合わせる。
 *     3秒チャンク個別認識と違い、文脈が切れず精度が上がる
 */

/** post 清書ブロックの長さ（秒）。faster-whisper の内部窓と同じ 30 秒 */
export const POST_BLOCK_SECONDS = 30

/** デコード済みチャンクの PCM と音声上の配置位置 */
export interface ChunkPcm {
  /** セッション開始からの配置位置（秒） */
  offsetSeconds: number
  /** モノラル PCM（sampleRate は呼び出し側で統一済みであること） */
  samples: Float32Array
  /** 録音上の長さ（秒）。デコード結果がパディングで長い場合の切り詰めに使う */
  durationSeconds?: number
}

/**
 * チャンク PCM を実位置に配置した連続 PCM を構築する
 *
 * - ギャップ（欠落チャンク相当の時間）はゼロ＝無音で埋まる
 * - 重なりは後のチャンクで上書き（MP3 パディングの尻尾を自然に打ち消す）
 * - durationSeconds より長いデコード結果は切り詰める（エンコーダのパディング対策）
 */
export function assembleContinuousPcm(parts: ChunkPcm[], sampleRate: number): Float32Array {
  if (parts.length === 0) return new Float32Array(0)

  let total = 0
  for (const part of parts) {
    const len = trimmedLength(part, sampleRate)
    total = Math.max(total, Math.round(part.offsetSeconds * sampleRate) + len)
  }
  const out = new Float32Array(total)
  for (const part of parts) {
    const pos = Math.round(part.offsetSeconds * sampleRate)
    out.set(part.samples.subarray(0, trimmedLength(part, sampleRate)), pos)
  }
  return out
}

function trimmedLength(part: ChunkPcm, sampleRate: number): number {
  if (part.durationSeconds === undefined) return part.samples.length
  return Math.min(part.samples.length, Math.round(part.durationSeconds * sampleRate))
}

/** 連続音声の清書用ブロック */
export interface AudioBlock {
  /** 連続音声先頭（= セッション開始）からの開始位置（秒） */
  startSeconds: number
  samples: Float32Array
}

/** ブロック境界をチャンク境界へ吸着させる際の探索窓（秒。SD-4） */
export const BLOCK_SNAP_WINDOW_SECONDS = 5

/**
 * 連続 PCM をブロックに分割する（末尾は端数になる）
 *
 * 空入力は空配列。preferredBoundariesSeconds 省略時は従来どおり固定位置で切る。
 *
 * SD-4（無音切りシナジー）: preferredBoundariesSeconds に録音チャンクの
 * 境界（無音位置）を渡すと、目標位置 ±snapWindowSeconds の窓内で最も近い
 * 境界へ切断位置を吸着させる。無音位置でブロックが切れるため、
 * 発話途中での分断と認識精度の劣化を防ぐ。窓内に候補がなければ固定長へ
 * フォールバックする。吸着後の次ブロックは吸着位置から blockSeconds 先を
 * 目標にするため累積ズレは生じない。
 */
export function splitIntoBlocks(
  samples: Float32Array,
  sampleRate: number,
  blockSeconds: number = POST_BLOCK_SECONDS,
  preferredBoundariesSeconds?: number[],
  snapWindowSeconds: number = BLOCK_SNAP_WINDOW_SECONDS
): AudioBlock[] {
  if (samples.length === 0) return []
  const totalSeconds = samples.length / sampleRate

  // 候補の正規化: 有限・範囲内（0 より後ろ・末尾より前）・重複除去・ソート済みにする
  const boundaries =
    preferredBoundariesSeconds && preferredBoundariesSeconds.length > 0
      ? [...new Set(preferredBoundariesSeconds.filter((t) => Number.isFinite(t) && t > 0 && t < totalSeconds))].sort(
          (a, b) => a - b
        )
      : []

  const blocks: AudioBlock[] = []
  let pos = 0
  while (pos < samples.length) {
    const currentSeconds = pos / sampleRate
    const targetSeconds = currentSeconds + blockSeconds

    // 目標が末尾を超えるなら残り全部を最終ブロックにする
    if (targetSeconds >= totalSeconds) {
      blocks.push({ startSeconds: currentSeconds, samples: samples.subarray(pos) })
      break
    }

    // 窓内で目標に最も近い境界を探す（現在位置より後ろ・末尾より前のみ有効）
    let cutSeconds = targetSeconds
    if (boundaries.length > 0) {
      let best: number | null = null
      for (const b of boundaries) {
        if (b <= currentSeconds || b >= totalSeconds) continue
        if (b < targetSeconds - snapWindowSeconds || b > targetSeconds + snapWindowSeconds) continue
        if (best === null || Math.abs(b - targetSeconds) < Math.abs(best - targetSeconds)) {
          best = b
        }
      }
      if (best !== null) cutSeconds = best
    }

    // 丸めで現位置以下になる異常候補は固定位置へフォールバックし、最低 1 サンプルは進む
    let cutPos = Math.round(cutSeconds * sampleRate)
    if (cutPos <= pos) cutPos = Math.round(targetSeconds * sampleRate)
    if (cutPos <= pos) cutPos = pos + 1
    cutPos = Math.min(cutPos, samples.length)

    blocks.push({
      startSeconds: currentSeconds,
      samples: samples.subarray(pos, cutPos)
    })
    pos = cutPos
  }
  return blocks
}
