/**
 * audioContinuous - セッションチャンクから連続音声 PCM を復元する（main・MT-1）
 *
 * 録音時に3秒固定で分割された音声チャンクを、audioOffsetSeconds の
 * 実位置に並べ直して1本の連続 PCM（16kHz モノラル Float32）に復元する。
 * 欠落チャンクのギャップは無音で埋まり、後続のタイムスタンプがずれない。
 *
 * デコードは mp3（mpg123-decoder）と wav（PCM16 パーサ）に対応。
 * 壊れたチャンクはスキップして無音扱いにする（全体を失敗させない）。
 */
import fs from 'fs'
import path from 'path'
import { assembleContinuousPcm } from '@shared/audioBlocks'
import type { ChunkPcm } from '@shared/audioBlocks'
import { resampleFloat32 } from '@shared/audioFormat'
import { mp3ToPcm16k, SPEECH_INPUT_RATE } from './audioConvert'
import { writeLog } from './appLog'

/** 復元された連続音声（16kHz モノラル） */
export interface ContinuousAudio {
  samples: Float32Array
  sampleRate: number
}

interface ChunkRef {
  file: string
  audioOffsetSeconds: number
  durationSeconds: number
}

/**
 * チャンク群を連続 PCM に復元する
 *
 * chunks はセッション manifest の順（audioOffsetSeconds 昇順）を前提。
 * デコードに失敗したチャンクは durationSeconds 分の無音として扱う。
 */
export async function loadContinuousAudio(
  sessionDirPath: string,
  chunks: ChunkRef[]
): Promise<ContinuousAudio> {
  const parts: ChunkPcm[] = []
  for (const chunk of chunks) {
    const chunkPath = path.join(sessionDirPath, chunk.file)
    try {
      const data = new Uint8Array(fs.readFileSync(chunkPath))
      const samples = await decodeToPcm16k(data, chunk.file)
      parts.push({
        offsetSeconds: chunk.audioOffsetSeconds,
        durationSeconds: chunk.durationSeconds,
        samples
      })
    } catch (error) {
      // 壊れたチャンクは無音扱い（samples 空でも位置は確保されるよう
      // duration を渡す。assemble 側で後続は正しい位置に載る）
      writeLog(
        `連続音声復元: ${chunk.file} のデコードに失敗（無音として扱います）: ` +
          (error instanceof Error ? error.message : String(error))
      )
      parts.push({
        offsetSeconds: chunk.audioOffsetSeconds,
        durationSeconds: chunk.durationSeconds,
        samples: new Float32Array(Math.round(chunk.durationSeconds * SPEECH_INPUT_RATE))
      })
    }
  }
  return {
    samples: assembleContinuousPcm(parts, SPEECH_INPUT_RATE),
    sampleRate: SPEECH_INPUT_RATE
  }
}

/** 拡張子でフォーマットを判別して 16kHz モノラル PCM にデコードする */
async function decodeToPcm16k(data: Uint8Array, fileName: string): Promise<Float32Array> {
  if (/\.wav$/i.test(fileName)) {
    return wavToPcm16k(data)
  }
  return mp3ToPcm16k(data)
}

/**
 * WAV（PCM16）を 16kHz モノラル PCM に変換する
 *
 * 録音チャンクの WAV は自前ライタ（float32ToWav16 互換の RIFF/PCM16）前提。
 * ステレオは平均でモノラル化、非16kHz は線形補間でリサンプルする。
 */
export function wavToPcm16k(wav: Uint8Array): Float32Array {
  if (wav.length < 44 || ascii(wav, 0, 4) !== 'RIFF' || ascii(wav, 8, 12) !== 'WAVE') {
    throw new Error('WAV ではないデータです')
  }
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const channels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  const bitDepth = view.getUint16(34, true)
  if (bitDepth !== 16) {
    throw new Error(`16bit PCM 以外の WAV には対応していません（${bitDepth}bit）`)
  }

  // data チャンクを探す（fmt の後に余計なチャンクが入ることがある）
  let pos = 12
  let dataOffset = -1
  let dataBytes = 0
  while (pos + 8 <= wav.length) {
    const id = ascii(wav, pos, pos + 4)
    const size = view.getUint32(pos + 4, true)
    if (id === 'data') {
      dataOffset = pos + 8
      dataBytes = Math.min(size, wav.length - dataOffset)
      break
    }
    pos += 8 + size + (size % 2)
  }
  if (dataOffset < 0 || dataBytes <= 0) {
    throw new Error('WAV の data チャンクが見つかりません')
  }

  const frames = Math.floor(dataBytes / (2 * channels))
  const mono = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let ch = 0; ch < channels; ch++) {
      sum += view.getInt16(dataOffset + (i * channels + ch) * 2, true)
    }
    mono[i] = sum / channels / 0x8000
  }
  return resampleFloat32(mono, sampleRate, SPEECH_INPUT_RATE)
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let out = ''
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i])
  return out
}
