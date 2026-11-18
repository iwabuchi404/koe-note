/**
 * audioFormat - バイト⇔時間 換算の SSOT
 *
 * 実測のエンコーダ設定（lamejs Mp3Encoder(1, 44100, 128)）に合わせて
 * 計算されていることを検証する。旧実装は圧縮率 0.12 を仮定しており
 * 約 35% ずれていたため、その回帰も塞いでおく。
 */
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_ENCODING,
  WAV_HEADER_SIZE,
  bytesFromDuration,
  bytesPerSecond,
  chunkBytesForDuration,
  durationFromBytes,
  float32ToWav16,
  mergeWavParts,
  resampleFloat32,
  roundSeconds
} from '../../src/shared/audioFormat'

describe('bytesPerSecond', () => {
  it('MP3 128kbps は 16,000 B/s', () => {
    expect(bytesPerSecond('mp3')).toBe(16_000)
  })

  it('WAV 44.1kHz/16bit/モノラル は 88,200 B/s', () => {
    expect(bytesPerSecond('wav')).toBe(88_200)
  })

  it('ビットレートを変えると随之変わる', () => {
    const encoding = { ...DEFAULT_ENCODING, mp3BitrateKbps: 64 }
    expect(bytesPerSecond('mp3', encoding)).toBe(8_000)
  })

  it('ステレオ化すると WAV は 2 倍になる', () => {
    const encoding = { ...DEFAULT_ENCODING, channels: 2 }
    expect(bytesPerSecond('wav', encoding)).toBe(176_400)
  })
})

describe('durationFromBytes / bytesFromDuration', () => {
  it('128kbps で 1 秒 = 16,000 バイト', () => {
    expect(durationFromBytes(16_000, 'mp3')).toBe(1)
    expect(bytesFromDuration(1, 'mp3')).toBe(16_000)
  })

  it('15 秒 = 240,000 バイト', () => {
    expect(bytesFromDuration(15, 'mp3')).toBe(240_000)
    expect(durationFromBytes(240_000, 'mp3')).toBe(15)
  })

  it('丸めにより往復しても 1 バイト未満の誤差に収まる', () => {
    for (const seconds of [0.5, 1, 2.5, 3, 7.3, 12.304, 60]) {
      const bytes = bytesFromDuration(seconds, 'mp3')
      const back = durationFromBytes(bytes, 'mp3')
      expect(Math.abs(back - seconds)).toBeLessThan(0.001)
    }
  })

  it('旧実装（圧縮率 0.12 仮定）ではないことを確認する', () => {
    // 圧縮率 0.12 だと 1 秒 = 10,584 バイトとなる
    const legacyBytes = 44_100 * 2 * 0.12
    expect(bytesFromDuration(1, 'mp3')).not.toBe(Math.round(legacyBytes))
    // 実際の 128kbps に対して約 51% 大きくなる
    expect(bytesFromDuration(1, 'mp3')).toBeGreaterThan(Math.round(legacyBytes))
  })

  it('0 バイトは 0 秒（無限大や NaN にしない）', () => {
    expect(durationFromBytes(0, 'mp3')).toBe(0)
    expect(bytesFromDuration(0, 'mp3')).toBe(0)
  })

  it('負数は 0 に丸める', () => {
    expect(durationFromBytes(-100, 'mp3')).toBe(0)
    expect(bytesFromDuration(-1, 'mp3')).toBe(0)
  })

  it('WAV でも整合する', () => {
    const bytes = bytesFromDuration(2, 'wav')
    expect(bytes).toBe(176_400)
    // WAV は RIFF ヘッダ (44B) 込みのファイルサイズを渡す
    expect(durationFromBytes(bytes + WAV_HEADER_SIZE, 'wav')).toBe(2)
  })
})

describe('chunkBytesForDuration', () => {
  it('1 秒のチャンクは 16,000 バイト', () => {
    expect(chunkBytesForDuration(1, 'mp3')).toBe(16_000)
  })

  it('0 秒を指定しても 0 バイトにしない（1 フレーム分は出す）', () => {
    expect(chunkBytesForDuration(0, 'mp3')).toBeGreaterThan(0)
  })

  it('要求が MP3 の 1 フレーム未満でも 1 フレーム以上を返す', () => {
    // 0.001 秒 -> 16 バイト要求だが MP3 1 フレーム(417) 未満なので 417
    expect(chunkBytesForDuration(0.001, 'mp3')).toBeGreaterThanOrEqual(417)
  })

  it('長さは単調増加する', () => {
    const values = [1, 2, 3, 5, 10, 15].map((s) => chunkBytesForDuration(s, 'mp3'))
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeGreaterThan(values[i - 1])
    }
  })
})

describe('roundSeconds', () => {
  it('小数第 3 位に丸める', () => {
    expect(roundSeconds(1.23456)).toBe(1.235)
    expect(roundSeconds(1.2)).toBe(1.2)
    expect(roundSeconds(0)).toBe(0)
  })
})

describe('resampleFloat32（WAV サンプルレート可変の基礎）', () => {
  it('同一レートは入力をそのまま返す', () => {
    const input = new Float32Array([0, 0.5, -0.5, 1])
    expect(resampleFloat32(input, 44100, 44100)).toBe(input)
  })

  it('44100→22050 はほぼ半分のサンプル数になる', () => {
    const input = new Float32Array(44100).fill(0)
    const out = resampleFloat32(input, 44100, 22050)
    expect(out.length).toBe(22050)
  })

  it('44100→16000 は比率どおりに縮む', () => {
    const input = new Float32Array(44100).fill(0)
    const out = resampleFloat32(input, 44100, 16000)
    expect(out.length).toBe(16000)
  })

  it('一定値の信号はリサンプル後も一定値を保つ', () => {
    const input = new Float32Array(1000).fill(0.25)
    const out = resampleFloat32(input, 44100, 16000)
    for (const v of out) {
      expect(v).toBeCloseTo(0.25, 5)
    }
  })

  it('線形補間: 0→1 のランプを半分に落とすと中間値が残る', () => {
    const input = new Float32Array([0, 0, 1, 1])
    const out = resampleFloat32(input, 4, 2)
    expect(out.length).toBe(2)
    // pos=0→0, pos=2→1
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(1)
  })

  it('空入力は空を返す', () => {
    expect(resampleFloat32(new Float32Array(0), 44100, 16000).length).toBe(0)
  })
})

describe('WAV サンプルレート可変時の換算', () => {
  it('16kHz WAV は 32,000 B/s', () => {
    const encoding = { ...DEFAULT_ENCODING, sampleRate: 16000 }
    expect(bytesPerSecond('wav', encoding)).toBe(32_000)
  })

  it('16kHz WAV の 1 秒 = 32,000 バイトで往復する', () => {
    const encoding = { ...DEFAULT_ENCODING, sampleRate: 16000 }
    const bytes = bytesFromDuration(1, 'wav', encoding)
    expect(bytes).toBe(32_000)
    expect(durationFromBytes(bytes + WAV_HEADER_SIZE, 'wav', encoding)).toBe(1)
  })

  it('WAV のヘッダ44バイトは音声時間に含めない', () => {
    // かつてはヘッダも音声として計上し 1.001s のずれが生じていた
    const encoding = { ...DEFAULT_ENCODING, sampleRate: 16000 }
    const fileBytes = 32_000 + WAV_HEADER_SIZE // ちょうど1秒のデータ+ヘッダ
    expect(durationFromBytes(fileBytes, 'wav', encoding)).toBe(1)
    // ペイロードより小さいファイルは 0
    expect(durationFromBytes(WAV_HEADER_SIZE - 1, 'wav', encoding)).toBe(0)
  })

  it('48kHz WAV モノラル は 96,000 B/s', () => {
    const encoding = { ...DEFAULT_ENCODING, sampleRate: 48000 }
    expect(bytesPerSecond('wav', encoding)).toBe(96_000)
  })
})

describe('mergeWavParts', () => {
  const wav16k = (samples: number[]) => float32ToWav16(Float32Array.from(samples), 16_000)

  it('複数 WAV の PCM を連結しヘッダは1つ・サイズは合計になる', () => {
    // 各チャンク 0.25 秒 (4,000 サンプル) × 3
    const parts = [
      wav16k(new Array(4_000).fill(0.1)),
      wav16k(new Array(4_000).fill(-0.2)),
      wav16k(new Array(4_000).fill(0.3))
    ]
    const merged = mergeWavParts(parts)

    expect(merged.length).toBe(WAV_HEADER_SIZE + 4_000 * 2 * 3)
    const view = new DataView(merged.buffer, merged.byteOffset, merged.byteLength)
    expect(view.getUint32(4, true)).toBe(36 + merged.length - WAV_HEADER_SIZE) // RIFF サイズ
    expect(view.getUint32(40, true)).toBe(merged.length - WAV_HEADER_SIZE) // data サイズ
    expect(view.getUint32(24, true)).toBe(16_000) // サンプルレート保持
    // 途中に RIFF ヘッダが混入しない
    const asText = Array.from(merged.subarray(WAV_HEADER_SIZE)).slice(0, 4)
    expect(asText).not.toEqual([0x52, 0x49, 0x46, 0x46])
  })

  it('結合後の再生時間が各パートの合計と一致する', () => {
    const parts = [
      wav16k(new Array(16_000).fill(0)), // 1秒
      wav16k(new Array(8_000).fill(0)) // 0.5秒
    ]
    const merged = mergeWavParts(parts)
    const encoding = { ...DEFAULT_ENCODING, sampleRate: 16_000 }
    expect(durationFromBytes(merged.length, 'wav', encoding)).toBe(1.5)
  })

  it('元パートのバッファを書き換えない', () => {
    const part = wav16k(new Array(100).fill(0))
    const originalSize = new DataView(part.buffer).getUint32(4, true)
    mergeWavParts([part, part])
    expect(new DataView(part.buffer).getUint32(4, true)).toBe(originalSize)
  })

  it('単一パートはヘッダを書き直してそのまま返る', () => {
    const part = wav16k(new Array(1_000).fill(0.5))
    const merged = mergeWavParts([part])
    expect(merged.length).toBe(part.length)
    expect(Array.from(merged.subarray(0, 4))).toEqual([0x52, 0x49, 0x46, 0x46])
  })

  it('RIFF でないデータは素連結にフォールバックする', () => {
    const a = Uint8Array.from([1, 2, 3])
    const b = Uint8Array.from([4, 5])
    expect(Array.from(mergeWavParts([a, b]))).toEqual([1, 2, 3, 4, 5])
  })

  it('空配列は空を返す', () => {
    expect(mergeWavParts([]).length).toBe(0)
  })
})