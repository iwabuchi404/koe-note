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

/** 自前の WAV ライタが出力する RIFF ヘッダのサイズ */
export const WAV_HEADER_SIZE = 44

/**
 * バイト数から再生時間（秒）を求める
 *
 * MP3 は CBR なのでフレーム境界の都合で数十ミリ秒の誤差が出る。
 * manifest ではこの値を「バイト数からの推定値」として扱い、
 * 録音時間で計測した durationSeconds（RecordingContext が持つ）を
 * 正とする。
 * WAV はファイル先頭の RIFF ヘッダ（44 バイト）を差し引く。
 * ヘッダを含めて換算すると 1 秒チャンクが 1.001 秒と評価され、
 * チャンク単位の丸めと合わせて offset が累積してずれる。
 */
export function durationFromBytes(
  bytes: number,
  format: AudioFormat,
  encoding: AudioEncoding = DEFAULT_ENCODING
): number {
  if (bytes <= 0) {
    return 0
  }
  const payloadBytes = format === 'wav' ? Math.max(0, bytes - WAV_HEADER_SIZE) : bytes
  return roundSeconds(payloadBytes / bytesPerSecond(format, encoding))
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

/**
 * Float32 PCM（モノラル）を 16bit PCM の WAV ファイルとしてエンコードする
 *
 * 44 バイトの RIFF ヘッダ + PCM16 LE。Buffer 非依存（Uint8Array 返却）なので
 * renderer/main どちらでも使える。speech.cpp 等の「WAV 入力のみ」の
 * エンジンへ渡す中間フォーマットとしても使う。
 */
export function float32ToWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2
  const out = new Uint8Array(44 + dataBytes)
  const view = new DataView(out.buffer)

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt チャンクサイズ
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // モノラル
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // バイトレート
  view.setUint16(32, 2, true) // ブロックアライン
  view.setUint16(34, 16, true) // 16bit
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(clamped * 0x7fff), true)
  }
  return out
}

/**
 * 複数の WAV ファイル（各々 RIFF ヘッダ付き）を1つの WAV に結合する
 *
 * 先頭チャンクのヘッダを土台に data サイズだけ書き換え、
 * 以降のチャンクは PCM 部分のみ連結する。素のまま連結すると
 * 途中にヘッダが混入し先頭の data 長も実態と合わない。
 * 先頭が RIFF でない（PCM フォールバック等）場合は素直に全連結する。
 * Buffer も Uint8Array の一種なので main/renderer 両方で使える。
 */
export function mergeWavParts(parts: Uint8Array[]): Uint8Array {
  const first = parts[0]
  if (!first || first.length < WAV_HEADER_SIZE || !isRiff(first)) {
    return concatBytes(parts)
  }
  const pcms = parts.map((part) =>
    part.length > WAV_HEADER_SIZE && isRiff(part) ? part.subarray(WAV_HEADER_SIZE) : part
  )
  const dataSize = pcms.reduce((total, part) => total + part.length, 0)
  // Buffer.slice はビューを返すので from() で明示コピーする
  // （書き換えが元チャンクのバッファを汚さないように）
  const header = Uint8Array.from(first.subarray(0, WAV_HEADER_SIZE))
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  view.setUint32(4, 36 + dataSize, true)
  view.setUint32(40, dataSize, true)
  return concatBytes([header, ...pcms])
}

function isRiff(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x52 && // 'R'
    bytes[1] === 0x49 && // 'I'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x46 // 'F'
  )
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}