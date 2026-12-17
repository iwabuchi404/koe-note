/**
 * audioConvert - 音声フォーマット変換（main プロセス）
 *
 * speech.cpp が WAV しか受け付けないため、mp3 チャンクを
 * 16kHz モノラル WAV にデコード・リサンプルする中間層。
 * デコーダは mpg123-decoder（wasm 内蔵・外部バイナリ不要）。
 */
import fs from 'fs'
import { resampleFloat32, float32ToWav16 } from '@shared/audioFormat'
import { MPEGDecoder } from 'mpg123-decoder'

/** speech.cpp への入力レート（whisper 系の標準） */
export const SPEECH_INPUT_RATE = 16000

interface MpegDecoded {
  channelData: Float32Array[]
  samplesDecoded: number
  sampleRate: number
  errors: Array<{ message: string }>
}

interface MpegDecoderInstance {
  ready: Promise<unknown>
  decode(data: Uint8Array): MpegDecoded
}

let decoderPromise: Promise<MpegDecoderInstance> | null = null

/** デコーダは wasm の instantiate が必要なので遅延シングルトンにする */
function getDecoder(): Promise<MpegDecoderInstance> {
  if (!decoderPromise) {
    const decoder = new MPEGDecoder() as MpegDecoderInstance
    decoderPromise = decoder.ready.then(() => decoder)
  }
  return decoderPromise
}

/**
 * mp3 データを 16kHz モノラル PCM（Float32）にデコードする
 *
 * ステレオは 2ch 平均でモノラル化し、線形補間で 16kHz にリサンプル。
 * 3秒チャンクならデコードは数 ms〜数十 ms で済む。
 * 通し音声清書（MT-1）の連続 PCM 復元でも使う。
 */
export async function mp3ToPcm16k(mp3: Uint8Array): Promise<Float32Array> {
  const decoder = await getDecoder()
  const decoded = decoder.decode(mp3)
  if (decoded.samplesDecoded === 0 || decoded.channelData.length === 0) {
    throw new Error('mp3 のデコードに失敗しました（音声データを取得できません）')
  }

  const [left, right] = decoded.channelData
  const frames = left.length
  const mono = new Float32Array(frames)
  if (right && right.length === frames) {
    for (let i = 0; i < frames; i++) {
      mono[i] = (left[i] + right[i]) / 2
    }
  } else {
    mono.set(left)
  }

  return resampleFloat32(mono, decoded.sampleRate, SPEECH_INPUT_RATE)
}

/**
 * mp3 データを 16kHz モノラル WAV（16bit PCM）に変換する
 */
export async function mp3ToWav16k(mp3: Uint8Array): Promise<Buffer> {
  const resampled = await mp3ToPcm16k(mp3)
  return Buffer.from(float32ToWav16(resampled, SPEECH_INPUT_RATE))
}

/** mp3 ファイルを読み込んで 16kHz WAV に変換する */
export async function mp3FileToWav16k(filePath: string): Promise<Buffer> {
  return mp3ToWav16k(new Uint8Array(fs.readFileSync(filePath)))
}
