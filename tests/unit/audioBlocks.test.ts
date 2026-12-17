/**
 * audioBlocks - 通し音声清書の純粋ロジック（MT-1）
 *
 * assembleContinuousPcm: チャンクを実位置に配置しギャップを無音補填する
 * splitIntoBlocks: 連続 PCM を固定長ブロックに分割する
 */
import { describe, it, expect } from 'vitest'
import { assembleContinuousPcm, splitIntoBlocks, POST_BLOCK_SECONDS } from '@shared/audioBlocks'

const ones = (len: number): Float32Array => new Float32Array(len).fill(1)

describe('assembleContinuousPcm', () => {
  it('隙間なく並んだチャンクはそのまま連結される', () => {
    // 16kHz 前提: 1秒 = 16000 サンプル
    const pcm = assembleContinuousPcm(
      [
        { offsetSeconds: 0, samples: ones(16000) },
        { offsetSeconds: 1, samples: ones(16000) }
      ],
      16000
    )
    expect(pcm.length).toBe(32000)
    expect(pcm[0]).toBe(1)
    expect(pcm[31999]).toBe(1)
  })

  it('ギャップは無音（0）で埋まる', () => {
    // 0-1秒 と 3-4秒: 1-3秒は欠落
    const pcm = assembleContinuousPcm(
      [
        { offsetSeconds: 0, samples: ones(16000) },
        { offsetSeconds: 3, samples: ones(16000) }
      ],
      16000
    )
    expect(pcm.length).toBe(64000)
    expect(pcm[8000]).toBe(1) // 0.5秒: 1個目の中
    expect(pcm[16000]).toBe(0) // 1.0秒: ギャップ先頭
    expect(pcm[24000]).toBe(0) // 1.5秒: ギャップ中
    expect(pcm[48000]).toBe(1) // 3.0秒: 2個目の先頭
  })

  it('durationSeconds より長いデコード結果は切り詰める', () => {
    // MP3 パディングで 1.1秒分デコードされたが録音上は 1秒
    const pcm = assembleContinuousPcm(
      [
        { offsetSeconds: 0, samples: ones(17600), durationSeconds: 1 },
        { offsetSeconds: 1, samples: ones(16000), durationSeconds: 1 }
      ],
      16000
    )
    expect(pcm.length).toBe(32000)
  })

  it('デコードが duration より長くても重なりは後のチャンクで上書きされる', () => {
    // duration 未指定: 1.5秒分デコード → 次チャンクの先頭 1秒位置で上書き
    const pcm = assembleContinuousPcm(
      [
        { offsetSeconds: 0, samples: ones(24000) },
        { offsetSeconds: 1, samples: new Float32Array(16000).fill(0.5) }
      ],
      16000
    )
    expect(pcm[8000]).toBe(1) // 0.5秒: 1個目
    expect(pcm[16000]).toBe(0.5) // 1.0秒: 2個目で上書き
    expect(pcm[31999]).toBe(0.5)
  })

  it('空入力は空配列', () => {
    expect(assembleContinuousPcm([], 16000).length).toBe(0)
  })
})

describe('splitIntoBlocks', () => {
  it('固定長で分割し末尾は端数になる', () => {
    // 75秒分（30 + 30 + 15）
    const samples = ones(16000 * 75)
    const blocks = splitIntoBlocks(samples, 16000, POST_BLOCK_SECONDS)

    expect(blocks).toHaveLength(3)
    expect(blocks[0].startSeconds).toBe(0)
    expect(blocks[0].samples.length).toBe(16000 * 30)
    expect(blocks[1].startSeconds).toBe(30)
    expect(blocks[1].samples.length).toBe(16000 * 30)
    expect(blocks[2].startSeconds).toBe(60)
    expect(blocks[2].samples.length).toBe(16000 * 15)
  })

  it('ブロック長ちょうどなら端数なし', () => {
    const blocks = splitIntoBlocks(ones(16000 * 60), 16000, 30)
    expect(blocks).toHaveLength(2)
  })

  it('空入力は空配列', () => {
    expect(splitIntoBlocks(new Float32Array(0), 16000)).toHaveLength(0)
  })

  it('ブロック長未満でも1ブロック返る', () => {
    const blocks = splitIntoBlocks(ones(16000 * 5), 16000, 30)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].samples.length).toBe(16000 * 5)
  })
})
