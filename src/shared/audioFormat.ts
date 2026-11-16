/**
 * audioFormat - 録音音声のフォーマット定義とバイト⇔時間の換算（SSOT）
 *
 * 以前は換算が2系統あり、互いに食い違っていた:
 *   - transcriptFile.ts: MP3_BYTES_PER_SECOND = 16,000（128kbps として正確）
 *   - AudioChunkCalculator: 圧縮率 0.12 を仮定 → 約 10,585 B/s（約 35% ずれる）
 *
 * 実際のエンコーダ設定は lamejs の `Mp3Encoder(1, 44100, 128)`
 * （モノラル / 44.1kHz / 128kbps）なので、これを唯一の前提とする。
 * manifest・trans.txt・チャンクサイズ表示はすべてこの値を使う。
 */

export type AudioFormat = 'mp3' | 'wav'

export interface AudioEncoding {
  /** サンプルレート (Hz) */
  sampleRate: number
  /** チャンネル数（1=モノラル） */
  channels: number
  /** 量子化ビット深度（WAV のみ使用） */
  bitDepth: number
  /** MP3 のビットレート (kbps, CBR) */
  mp3BitrateKbps: number
}

/** 実際のエンコーダ設定（AudioWorkletRecordingService.initializeMp3Encoder と一致） */
export const DEFAULT_ENCODING: AudioEncoding = {
  sampleRate: 44100,
  channels: 1,
  bitDepth: 16,
  mp3BitrateKbps: 128
}

/** WAV 出力で選択可能なサンプルレート（UI の選択肢） */
export const WAV_SAMPLE_RATES = [16000, 22050, 44100, 48000] as const
export type WavSampleRate = (typeof WAV_SAMPLE_RATES)[number]
export const DEFAULT_WAV_SAMPLE_RATE: WavSampleRate = 44100

/**
 * Float32 PCM を線形補間でリサンプルする
 *
 * 音声処理ワークレットは AudioContext のレート（44100）で PCM を渡すため、
 * WAV 出力で別レートが選ばれた場合はここで変換する。
 * 線形補間はローパス特性が弱いが、録音用途のリサンプルとしては十分。
 * 同一レートなら入力をそのまま返す（コピーしない）。
 */
export function resampleFloat32(
  input: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (fromRate === toRate || input.length === 0) {
    return input
  }
  const ratio = fromRate / toRate
  const outLength = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLength)
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = input[Math.min(idx, input.length - 1)]
    const b = input[Math.min(idx + 1, input.length - 1)]
    out[i] = a + (b - a) * frac
  }
  return out
}

/** 1 秒あたりのバイト数 */
export function bytesPerSecond(
  format: AudioFormat,
  encoding: AudioEncoding = DEFAULT_ENCODING
): number {
  if (format === 'mp3') {
    // CBR 前提: kbps -> bit/s -> byte/s
    return Math.round((encoding.mp3BitrateKbps * 1000) / 8)
  }
  const bytesPerSample = encoding.bitDepth / 8
  return encoding.sampleRate * encoding.channels * bytesPerSample
}

/**
 * バイト数から再生時間（秒）を求める
 *
 * MP3 は CBR なのでフレーム境界の都合で数十ミリ秒の誤差が出る。
 * manifest ではこの値を「バイト数からの推定値」として扱い、
 * 録音時間で計測した durationSeconds（RecordingContext が持つ）を
 * 正とする。
 */
export function durationFromBytes(
  bytes: number,
  format: AudioFormat,
  encoding: AudioEncoding = DEFAULT_ENCODING
): number {
  if (bytes <= 0) {
    return 0
  }
  return roundSeconds(bytes / bytesPerSecond(format, encoding))
}

/** 再生時間（秒）からバイト数を求める */
export function bytesFromDuration(
  seconds: number,
  format: AudioFormat,
  encoding: AudioEncoding = DEFAULT_ENCODING
): number {
  if (seconds <= 0) {
    return 0
  }
  return Math.round(seconds * bytesPerSecond(format, encoding))
}

/**
 * 指定した時間幅になるチャンクのバイト数
 *
 * 最低 1 フレーム分（MP3 は 1 フレーム ≈ 26ms 分）を確保する。
 * 0 byte のチャンクを作ると後続の処理が壊れるため。
 */
export function chunkBytesForDuration(
  seconds: number,
  format: AudioFormat,
  encoding: AudioEncoding = DEFAULT_ENCODING
): number {
  const perSecond = bytesPerSecond(format, encoding)
  // MP3 の 1 フレームは 1152 サンプル = 26.12ms
  const minBytes = format === 'mp3' ? Math.round((perSecond * 1152) / 44100) : 1
  return Math.max(minBytes, bytesFromDuration(seconds, format, encoding))
}

/** 秒は小数第 3 位までに丸める（manifest と trans.txt で表記を揃える） */
export function roundSeconds(seconds: number): number {
  return Math.round(seconds * 1000) / 1000
}