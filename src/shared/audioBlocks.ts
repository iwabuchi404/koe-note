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

/**
 * 連続 PCM を固定長ブロックに分割する（末尾は端数になる）
 *
 * 空入力は空配列。ブロック境界は固定位置（VAD 区切りは後続ステップ）。
 */
export function splitIntoBlocks(
  samples: Float32Array,
  sampleRate: number,
  blockSeconds: number = POST_BLOCK_SECONDS
): AudioBlock[] {
  const blockLen = Math.max(1, Math.round(blockSeconds * sampleRate))
  const blocks: AudioBlock[] = []
  for (let pos = 0; pos < samples.length; pos += blockLen) {
    blocks.push({
      startSeconds: pos / sampleRate,
      samples: samples.subarray(pos, Math.min(pos + blockLen, samples.length))
    })
  }
  return blocks
}
