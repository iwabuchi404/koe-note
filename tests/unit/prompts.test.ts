/**
 * prompts - AI への頼みごとの組み立て（doc/ui-renewal-plan.md §2）
 *
 * 固定する挙動:
 *   - ヘッダーはタイトル・日時・話者構成・メモを含む（無い要素は省略）
 *   - 発言は [HH:mm 自分] 形式（話者不明は [HH:mm]）
 *   - 解説は選択文字列（最大80字）＋前2・後1発言
 *   - 案を出すは直近6発言
 *   - まとめるは全発言で、印の発言は【決定】【重要】を先頭に
 */
import { describe, it, expect } from 'vitest'
import {
  buildExplainPrompt,
  buildIdeasPrompt,
  buildSummaryPrompt,
  formatConversationLine,
  EXPLAIN_SELECTION_MAX,
  type PromptInput
} from '../../src/shared/prompts'
import type { ConversationLine } from '../../src/shared/conversation'
import type { SessionMark } from '../../src/shared/session'

const startedAt = new Date('2026-11-23T14:00:00')

const line = (
  startMin: number,
  speaker: ConversationLine['speaker'],
  text: string
): ConversationLine => ({
  start: startMin * 60,
  end: startMin * 60 + 30,
  text,
  speaker,
  sourceId: speaker === 'me' ? 'microphone' : speaker === 'other' ? 'desktop' : 'mix'
})

const baseInput: PromptInput = {
  title: '定例ミーティング',
  memo: '次期リリースの優先度を決める回',
  startedAt,
  lines: [
    line(0, 'me', '定例始めます。'),
    line(1, 'other', '先週のヒアリング結果です。'),
    line(2, 'other', 'UI が使いにくいという声が多いです。'),
    line(3, 'me', '設定を一箇所にまとめたい。'),
    line(4, 'other', '書き出し対応が遅れます。'),
    line(5, 'me', '刷新を先にやりましょう。'),
    line(6, 'other', '了解です。見積もり出します。')
  ]
}

describe('formatConversationLine', () => {
  it('話者付きは [HH:mm 自分]、不明は [HH:mm]', () => {
    expect(formatConversationLine(line(0, 'me', 'あ'), startedAt)).toBe('[14:00 自分] あ')
    expect(formatConversationLine(line(61, 'other', 'い'), startedAt)).toBe('[15:01 相手] い')
    expect(formatConversationLine(line(0, null, 'う'), startedAt)).toBe('[14:00] う')
  })
})

describe('ヘッダー', () => {
  it('タイトル・日時・話者構成・メモを含む', () => {
    const out = buildSummaryPrompt(baseInput)
    expect(out).toContain('会議「定例ミーティング」（11/23 14:00、話者: 自分 / 相手）')
    expect(out).toContain('メモ: 次期リリースの優先度を決める回')
  })

  it('タイトル・メモが無ければ省略する', () => {
    const out = buildSummaryPrompt({ ...baseInput, title: undefined, memo: undefined })
    expect(out).toContain('会議（11/23 14:00、話者: 自分 / 相手）')
    expect(out).not.toContain('メモ:')
    expect(out).not.toContain('「')
  })
})

describe('buildExplainPrompt', () => {
  it('選択文字列＋前2・後1発言を含む', () => {
    const out = buildExplainPrompt(baseInput, 'OOUI', [4])
    expect(out).toContain('会議中に出た「OOUI」について、この会話の文脈を踏まえて簡潔に解説してください。')
    expect(out).toContain('前後の発言:')
    // index 4 の前2 (2,3) ・後1 (5) → 2..5 の4発言
    const section = out.split('前後の発言:')[1]
    expect(section).toContain('UI が使いにくいという声が多いです。')
    expect(section).toContain('刷新を先にやりましょう。')
    expect(section).not.toContain('定例始めます。')
    expect(section).not.toContain('了解です。')
  })

  it('選択文字列は最大80字に切り詰める', () => {
    const long = 'あ'.repeat(120)
    const out = buildExplainPrompt(baseInput, long, [0])
    expect(out).toContain(`「${'あ'.repeat(EXPLAIN_SELECTION_MAX)}」`)
    expect(out).not.toContain('あ'.repeat(EXPLAIN_SELECTION_MAX + 1))
  })

  it('先頭・末尾では範囲がクランプされる', () => {
    const out = buildExplainPrompt(baseInput, 'x', [0])
    const section = out.split('前後の発言:')[1]
    // index 0 の前2は存在しない → 0..1 の2発言
    expect(section).toContain('定例始めます。')
    expect(section).toContain('先週のヒアリング結果です。')
    expect(section).not.toContain('UI が使いにくい')
  })
})

describe('buildIdeasPrompt', () => {
  it('直近6発言のみを含む', () => {
    const out = buildIdeasPrompt(baseInput)
    expect(out).toContain('議論が行き詰まっています。')
    expect(out).not.toContain('定例始めます。')
    expect(out).toContain('了解です。見積もり出します。')
  })

  it('発言が6未満なら全件使う', () => {
    const small = { ...baseInput, lines: baseInput.lines.slice(0, 2) }
    const out = buildIdeasPrompt(small)
    expect(out).toContain('定例始めます。')
    expect(out).toContain('先週のヒアリング結果です。')
  })
})

describe('buildSummaryPrompt', () => {
  const marks: SessionMark[] = [
    { id: 'm1', kind: 'decision', start: 5 * 60, end: 5 * 60 + 30 },
    { id: 'm2', kind: 'important', start: 2 * 60, end: 2 * 60 + 30 }
  ]

  it('全発言を含み、印の発言には【決定】【重要】を先頭に付ける', () => {
    const out = buildSummaryPrompt({ ...baseInput, marks })
    expect(out).toContain('この会議の文字起こしから、要点・決定事項・TODO')
    expect(out).toContain('【決定】【重要】の印が付いた発言は特に重視してください。')
    expect(out).toContain('【決定】[14:05 自分] 刷新を先にやりましょう。')
    expect(out).toContain('【重要】[14:02 相手] UI が使いにくいという声が多いです。')
    // 印なし発言には接頭辞なし
    expect(out).toContain('[14:00 自分] 定例始めます。')
    expect(out).not.toContain('【決定】[14:00')
  })
})
