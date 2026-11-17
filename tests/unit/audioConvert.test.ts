/**
 * audioConvert - mp3 → 16kHz WAV 変換のテスト
 *
 * エンコードは本物の lamejs、デコードは本物の mpg123-decoder を使い、
 * mp3 → PCM → WAV の往復が成立することを実物検証する。
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { mp3ToWav16k } from '@main/services/audioConvert'
import { float32ToWav16 } from '@shared/audioFormat'

// lamejs は CJS/グローバルスクリプトのみ（renderer では script タグ読み込み）。
// npm パッケージの index.js はグローバル依存で壊れているため、
// renderer と同じく min 版を評価して API オブジェクトを得る。
const require2 = createRequire(import.meta.url)
const lameSrc = fs.readFileSync(require2.resolve('lamejs/lame.min.js'), 'utf-8')
const lamejs = new Function(`${lameSrc}; return lamejs`)() as {
  Mp3Encoder: new (channels: number, sampleRate: number, kbps: number) => {
    encodeBuffer(pcm: Int16Array): Int8Array
    flush(): Int8Array
  }
}

/** 正弦波の Float32 を lamejs で mp3 化する */
function encodeSineMp3(seconds = 1, sampleRate = 44100): Uint8Array {
  const total = Math.floor(seconds * sampleRate)
  const pcm = new Int16Array(total)
  for (let i = 0; i < total; i++) {
    pcm[i] = Math.round(Math.sin((i / sampleRate) * Math.PI * 2 * 440) * 16000)
  }
  // lamejs は Int16 モノラル PCM を受け取る
  const enc = new lamejs.Mp3Encoder(1, sampleRate, 128)
  const chunks: Uint8Array[] = []
  for (let i = 0; i < pcm.length; i += 1152) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + 1152))
    if (out.length > 0) chunks.push(new Uint8Array(out))
  }
  const tail = enc.flush()
  if (tail.length > 0) chunks.push(new Uint8Array(tail))
  const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0))
  let off = 0
  for (const c of chunks) {
    all.set(c, off)
    off += c.length
  }
  return all
}

describe('mp3ToWav16k', () => {
  it('lamejs で作った mp3 を 16kHz モノラル WAV に変換できる', async () => {
    const wav = await mp3ToWav16k(encodeSineMp3(1))

    // RIFF/WAVE ヘッダ
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE')
    // サンプルレート（offset 24）= 16000、16bit モノラル
    expect(wav.readUInt32LE(24)).toBe(16000)
    expect(wav.readUInt16LE(22)).toBe(1)
    expect(wav.readUInt16LE(34)).toBe(16)
    // サイズ整合
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8)
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44)
    // 1秒 @16kHz ≒ 16000 サンプル（エンコーダ遅延分は含まない）
    const samples = (wav.length - 44) / 2
    expect(samples).toBeGreaterThan(15000)
    expect(samples).toBeLessThan(17000)
    // 無音でないこと（正弦波がデコードできている）
    const pcm = wav.subarray(44)
    let peak = 0
    for (let i = 0; i < pcm.length; i += 2) {
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)))
    }
    expect(peak).toBeGreaterThan(4000)
  })

  it('空データはエラーになる', async () => {
    await expect(mp3ToWav16k(new Uint8Array(0))).rejects.toThrow()
  })

  it('mp3 ではないデータはエラーになる', async () => {
    await expect(mp3ToWav16k(new Uint8Array(128).fill(0x7f))).rejects.toThrow()
  })
})

describe('float32ToWav16', () => {
  it('ヘッダが正しく、クリッピングされる', () => {
    const wav = Buffer.from(float32ToWav16(new Float32Array([0, 0.5, -0.5, 2, -2]), 16000))
    expect(wav.length).toBe(44 + 10)
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8)
    expect(wav.readUInt32LE(40)).toBe(10)
    // ±1 超過はクリップ
    expect(wav.readInt16LE(44 + 6)).toBe(0x7fff)
    expect(wav.readInt16LE(44 + 8)).toBe(-0x7fff)
  })
})
