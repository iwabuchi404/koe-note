/**
 * audioContinuous - セッションチャンクからの連続音声復元（MT-1）
 *
 * エンコードは本物の lamejs、デコードは本物の mpg123-decoder を使い、
 * mp3/wav チャンク → 連続 PCM の復元が実物で成立することを検証する。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import fs from 'fs'
import os from 'os'
import path from 'path'
import { Mp3Encoder } from '@breezystack/lamejs'
import { loadContinuousAudio, wavToPcm16k } from '@main/services/audioContinuous'
import { float32ToWav16 } from '@shared/audioFormat'

/** 正弦波の Float32 を lamejs で mp3 化する（audioConvert.test.ts と同じ手法） */
function encodeSineMp3(seconds: number, sampleRate = 44100): Uint8Array {
  const total = Math.floor(seconds * sampleRate)
  const pcm = new Int16Array(total)
  for (let i = 0; i < total; i++) {
    pcm[i] = Math.round(Math.sin((i / sampleRate) * Math.PI * 2 * 440) * 16000)
  }
  const enc = new Mp3Encoder(1, sampleRate, 128)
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

/** 正弦波の Float32 PCM */
function sineFloat32(seconds: number, sampleRate = 16000): Float32Array {
  const total = Math.floor(seconds * sampleRate)
  const out = new Float32Array(total)
  for (let i = 0; i < total; i++) {
    out[i] = Math.sin((i / sampleRate) * Math.PI * 2 * 440) * 0.5
  }
  return out
}

const writeChunk = (dir: string, name: string, data: Uint8Array): void => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), data)
}

describe('loadContinuousAudio', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-cont-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('mp3 チャンクを実位置に並べた連続 PCM（16kHz）に復元する', async () => {
    writeChunk(dir, 'chunk_000.mp3', encodeSineMp3(2))
    writeChunk(dir, 'chunk_001.mp3', encodeSineMp3(2))

    const result = await loadContinuousAudio(dir, [
      { file: 'chunk_000.mp3', audioOffsetSeconds: 0, durationSeconds: 2 },
      { file: 'chunk_001.mp3', audioOffsetSeconds: 2, durationSeconds: 2 }
    ])

    expect(result.sampleRate).toBe(16000)
    // 4秒 = 64000 サンプル（切り詰めでちょうどになる）
    expect(result.samples.length).toBe(64000)
    // 後半（2個目のチャンク）に信号がある
    let peak = 0
    for (let i = 34000; i < 36000; i++) {
      peak = Math.max(peak, Math.abs(result.samples[i]))
    }
    expect(peak).toBeGreaterThan(0.1)
  })

  it('ギャップは無音で埋まる', async () => {
    writeChunk(dir, 'chunk_000.mp3', encodeSineMp3(2))
    writeChunk(dir, 'chunk_001.mp3', encodeSineMp3(2))

    // 0-2秒 と 6-8秒（2-6秒は欠落）
    const result = await loadContinuousAudio(dir, [
      { file: 'chunk_000.mp3', audioOffsetSeconds: 0, durationSeconds: 2 },
      { file: 'chunk_001.mp3', audioOffsetSeconds: 6, durationSeconds: 2 }
    ])

    expect(result.samples.length).toBe(16000 * 8)
    // ギャップ中（4秒付近）は無音
    let gapPeak = 0
    for (let i = 16000 * 3; i < 16000 * 5; i++) {
      gapPeak = Math.max(gapPeak, Math.abs(result.samples[i]))
    }
    expect(gapPeak).toBe(0)
    // 6秒以降に信号が戻る
    let peak = 0
    for (let i = 16000 * 6 + 8000; i < 16000 * 6 + 10000; i++) {
      peak = Math.max(peak, Math.abs(result.samples[i]))
    }
    expect(peak).toBeGreaterThan(0.1)
  })

  it('wav チャンクも復元できる', async () => {
    writeChunk(dir, 'chunk_000.wav', float32ToWav16(sineFloat32(2), 16000))

    const result = await loadContinuousAudio(dir, [
      { file: 'chunk_000.wav', audioOffsetSeconds: 0, durationSeconds: 2 }
    ])

    expect(result.samples.length).toBe(32000)
    let peak = 0
    for (let i = 8000; i < 10000; i++) {
      peak = Math.max(peak, Math.abs(result.samples[i]))
    }
    expect(peak).toBeGreaterThan(0.2)
  })

  it('壊れたチャンクは無音扱いで全体は復元される', async () => {
    writeChunk(dir, 'chunk_000.mp3', new Uint8Array([1, 2, 3])) // デコード不能
    writeChunk(dir, 'chunk_001.mp3', encodeSineMp3(2))

    const result = await loadContinuousAudio(dir, [
      { file: 'chunk_000.mp3', audioOffsetSeconds: 0, durationSeconds: 2 },
      { file: 'chunk_001.mp3', audioOffsetSeconds: 2, durationSeconds: 2 }
    ])

    expect(result.samples.length).toBe(64000)
    // 前半は無音、後半に信号
    let headPeak = 0
    for (let i = 8000; i < 16000; i++) {
      headPeak = Math.max(headPeak, Math.abs(result.samples[i]))
    }
    expect(headPeak).toBe(0)
    let tailPeak = 0
    for (let i = 40000; i < 42000; i++) {
      tailPeak = Math.max(tailPeak, Math.abs(result.samples[i]))
    }
    expect(tailPeak).toBeGreaterThan(0.1)
  })
})

describe('wavToPcm16k', () => {
  it('16kHz WAV はそのまま PCM になる', () => {
    const pcm = wavToPcm16k(float32ToWav16(sineFloat32(1), 16000))
    expect(pcm.length).toBe(16000)
  })

  it('44.1kHz WAV は 16kHz にリサンプルされる', () => {
    const pcm = wavToPcm16k(float32ToWav16(sineFloat32(1, 44100), 44100))
    expect(pcm.length).toBeGreaterThan(15000)
    expect(pcm.length).toBeLessThan(17000)
  })

  it('WAV でないデータはエラー', () => {
    expect(() => wavToPcm16k(new Uint8Array(100))).toThrow('WAV ではない')
  })
})
