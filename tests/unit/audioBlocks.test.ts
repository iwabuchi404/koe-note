/**
 * audioBlocks - 通し音声清書の純粋ロジック（MT-1）
 *
 * assembleContinuousPcm: チャンクを実位置に配置しギャップを無音補填する
 * splitIntoBlocks: 連続 PCM を固定長ブロックに分割する
 */
import { describe, it, expect } from 'vitest'
import { assembleContinuousPcm, splitIntoBlocks, POST_BLOCK_SECONDS, BLOCK_SNAP_WINDOW_SECONDS } from '@shared/audioBlocks'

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

describe('splitIntoBlocks（SD-4: チャンク境界吸着）', () => {
  const RATE = 16000
  const sec = (t: number) => Math.round(t * RATE)

  it('目標30秒の±5秒窓内にあるチャンク境界へ吸着する（28.4秒）', () => {
    // 75秒の音声、チャンク境界が 28.4 秒にある
    const blocks = splitIntoBlocks(ones(RATE * 75), RATE, 30, [28.4])
    // 1 ブロック目は 30 秒ではなく 28.4 秒で切れる
    expect(blocks[0].samples.length).toBe(sec(28.4))
    expect(blocks[0].startSeconds).toBe(0)
    // 全サンプルが漏れなく重複なくカバーされる
    const total = blocks.reduce((sum, b) => sum + b.samples.length, 0)
    expect(total).toBe(RATE * 75)
  })

  it('目標より後ろの境界（31.2秒）にも吸着する', () => {
    const blocks = splitIntoBlocks(ones(RATE * 75), RATE, 30, [31.2])
    expect(blocks[0].samples.length).toBe(sec(31.2))
  })

  it('窓内に複数候補があれば目標に最も近い境界を選ぶ', () => {
    // 目標 30 秒に対し 28.0（差 2.0）と 31.5（差 1.5）→ 31.5 を選ぶ
    const blocks = splitIntoBlocks(ones(RATE * 75), RATE, 30, [28.0, 31.5])
    expect(blocks[0].samples.length).toBe(sec(31.5))
  })

  it('窓の外（±5秒超）の候補は無視して固定 30 秒へフォールバックする', () => {
    // 24.9 秒は 30-5=25 より前なので窓外
    const blocks = splitIntoBlocks(ones(RATE * 75), RATE, 30, [24.9])
    expect(blocks[0].samples.length).toBe(sec(30))
  })

  it('吸着後の次ブロックは吸着位置から blockSeconds 先を目標にする（累積ズレなし）', () => {
    // 1 ブロック目が 28.4 に吸着 → 次の目標は 28.4+30=58.4
    // 58.4 ±5 の窓内にある 57.0 の境界に吸着するはず
    const blocks = splitIntoBlocks(ones(RATE * 100), RATE, 30, [28.4, 57.0])
    expect(blocks[0].samples.length).toBe(sec(28.4))
    expect(blocks[1].startSeconds).toBeCloseTo(28.4, 5)
    expect(blocks[1].samples.length).toBe(sec(57.0) - sec(28.4))
    // 全サンプルが漏れなく重複なくカバーされる
    const total = blocks.reduce((sum, b) => sum + b.samples.length, 0)
    expect(total).toBe(RATE * 100)
    // startSeconds が単調増加
    for (let i = 1; i < blocks.length; i++) {
      expect(blocks[i].startSeconds).toBeGreaterThan(blocks[i - 1].startSeconds)
    }
  })

  it('未ソート・重複・範囲外の候補を含んでも安全に動作する', () => {
    // 範囲外（負・末尾超）、重複、未ソート、現位置以前の候補を混ぜる
    const boundaries = [57.0, -3, 28.4, 28.4, 200, 5]
    const blocks = splitIntoBlocks(ones(RATE * 100), RATE, 30, boundaries)
    expect(blocks[0].samples.length).toBe(sec(28.4))
    const total = blocks.reduce((sum, b) => sum + b.samples.length, 0)
    expect(total).toBe(RATE * 100)
  })

  it('preferredBoundariesSeconds 省略時は従来と完全に同一の固定分割', () => {
    const samples = ones(RATE * 75)
    const legacy = splitIntoBlocks(samples, RATE, POST_BLOCK_SECONDS)
    const explicit = splitIntoBlocks(samples, RATE, POST_BLOCK_SECONDS, undefined)
    expect(explicit.map((b) => [b.startSeconds, b.samples.length])).toEqual(
      legacy.map((b) => [b.startSeconds, b.samples.length])
    )
    // 空配列を渡しても固定分割（フォールバックと同じ）
    const empty = splitIntoBlocks(samples, RATE, POST_BLOCK_SECONDS, [])
    expect(empty.map((b) => [b.startSeconds, b.samples.length])).toEqual(
      legacy.map((b) => [b.startSeconds, b.samples.length])
    )
  })

  it('BLOCK_SNAP_WINDOW_SECONDS は 5 秒', () => {
    expect(BLOCK_SNAP_WINDOW_SECONDS).toBe(5)
  })
})
