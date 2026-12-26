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
  recentLinesForIdeas,
  EXPLAIN_SELECTION_MAX,
  type PromptInput
} from '../../src/shared/prompts'
import type { ConversationLine } from '../../src/shared/conversation'
import { buildContextPackPrompt, BASE_PROMPT_PRESETS } from '../../src/shared/prompts'
import type { ContextPack } from '../../src/shared/contextBlocks'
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
    expect(out).toContain('会話「定例ミーティング」（11/23 14:00、話者: 自分 / 相手）')
    expect(out).toContain('メモ: 次期リリースの優先度を決める回')
  })

  it('タイトル・メモが無ければ省略する', () => {
    const out = buildSummaryPrompt({ ...baseInput, title: undefined, memo: undefined })
    expect(out).toContain('会話（11/23 14:00、話者: 自分 / 相手）')
    expect(out).not.toContain('メモ:')
    expect(out).not.toContain('「')
  })
})

describe('buildExplainPrompt', () => {
  it('選択文字列＋前2・後1発言を含む', () => {
    const out = buildExplainPrompt(baseInput, 'OOUI', [4])
    expect(out).toContain('会話の中に出た「OOUI」について、この会話の文脈を踏まえて簡潔に解説してください。')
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

describe('recentLinesForIdeas（ST-4: 時間窓）', () => {
  const secLine = (startSec: number, text: string): ConversationLine => ({
    start: startSec,
    end: startSec + 2,
    text,
    speaker: 'me',
    sourceId: 'microphone'
  })

  it('3秒刻みのライブ発言は3分窓に6行超が入る', () => {
    // 30行×3秒=87秒分 → 全行が180秒窓内
    const lines = Array.from({ length: 30 }, (_, i) => secLine(i * 3, `発言${i}`))
    const picked = recentLinesForIdeas(lines)
    expect(picked).toHaveLength(30)
    expect(picked[0].text).toBe('発言0')
  })

  it('窓内が6行未満なら末尾6行を確保する（1分間隔の通常会話）', () => {
    const lines = Array.from({ length: 10 }, (_, i) => secLine(i * 60, `発言${i}`))
    const picked = recentLinesForIdeas(lines)
    // 最新 start=540、cutoff=360 → 窓内は4行 → 末尾6行へフォールバック
    expect(picked.map((l) => l.text)).toEqual([
      '発言4', '発言5', '発言6', '発言7', '発言8', '発言9'
    ])
  })

  it('3分窓の細切れが上限を超える場合は最新40行に締める', () => {
    // 60行×3秒=180秒 → 全行窓内だが40行に上限
    const lines = Array.from({ length: 60 }, (_, i) => secLine(i * 3, `発言${i}`))
    const picked = recentLinesForIdeas(lines)
    expect(picked).toHaveLength(40)
    expect(picked[0].text).toBe('発言20')
    expect(picked[39].text).toBe('発言59')
  })

  it('6行以下なら全行そのまま', () => {
    const lines = Array.from({ length: 4 }, (_, i) => secLine(i * 300, `発言${i}`))
    expect(recentLinesForIdeas(lines)).toHaveLength(4)
  })

  it('buildIdeasPrompt は時間窓の行を使う（6行超のライブ発言が入る）', () => {
    const lines = Array.from({ length: 30 }, (_, i) => secLine(i * 3, `発言${i}`))
    const out = buildIdeasPrompt({ ...baseInput, lines })
    expect(out).toContain('発言0')
    expect(out).toContain('発言29')
  })
})

describe('buildSummaryPrompt', () => {
  const marks: SessionMark[] = [
    { id: 'm1', kind: 'decision', start: 5 * 60, end: 5 * 60 + 30 },
    { id: 'm2', kind: 'important', start: 2 * 60, end: 2 * 60 + 30 }
  ]

  it('全発言を含み、印の発言には【決定】【重要】を先頭に付ける', () => {
    const out = buildSummaryPrompt({ ...baseInput, marks })
    expect(out).toContain('この会話の文字起こしから、要点をまとめてください')
    expect(out).toContain('【決定】【重要】の印が付いた発言は特に重視してください。')
    expect(out).toContain('【決定】[14:05 自分] 刷新を先にやりましょう。')
    expect(out).toContain('【重要】[14:02 相手] UI が使いにくいという声が多いです。')
    // 印なし発言には接頭辞なし
    expect(out).toContain('[14:00 自分] 定例始めます。')
    expect(out).not.toContain('【決定】[14:00')
  })
})
describe('buildContextPackPrompt', () => {
  const packOf = (blocks: ContextPack['blocks'], preset: ContextPack['basePromptPreset'] = 'summary'): ContextPack => ({
    id: 'p1',
    basePromptPreset: preset,
    blocks
  })

  it('ブロック 0 件なら注目箇所セクションを出さず会話記録全体を載せる', () => {
    const out = buildContextPackPrompt(packOf([]), baseInput)
    expect(out).not.toContain('## 注目箇所・メモ')
    expect(out).toContain('## 会話全体')
    expect(out).toContain('[14:00 自分] 定例始めます。')
    expect(out).toContain(BASE_PROMPT_PRESETS.summary.request.split('\n')[0].slice(0, 10))
  })

  it('引用・メモブロックは並び順どおりに出力されタグ/ラベルの接頭辞が付く', () => {
    const pack = packOf([
      { id: 'q1', type: 'quote', tag: 'decision', start: 5 * 60, end: 5 * 60 + 30 },
      { id: 'm1', type: 'memo', label: 'correction', text: '「コエノト」は正しくは KoeNote' },
      { id: 'q2', type: 'quote', tag: 'question', start: 2 * 60, end: 2 * 60 + 30, note: '後で確認' }
    ])
    const out = buildContextPackPrompt(pack, baseInput)
    expect(out).toContain('## 注目箇所・メモ')
    // 【訂正】はリクエスト文言内にも出るため注目箇所セクション以降で順序を見る
    const section = out.slice(out.indexOf('## 注目箇所・メモ'))
    const decisionIdx = section.indexOf('【決定】')
    const correctionIdx = section.indexOf('【訂正】')
    const questionIdx = section.indexOf('【疑問】')
    expect(decisionIdx).toBeGreaterThanOrEqual(0)
    expect(correctionIdx).toBeGreaterThan(decisionIdx)
    expect(questionIdx).toBeGreaterThan(correctionIdx)
    expect(out).toContain('【訂正】「コエノト」は正しくは KoeNote')
    expect(out).toContain('補足: 後で確認')
    // 引用は時刻プレフィックス付きで本文テキストを引く
    expect(out).toContain('[14:05 自分] 刷新を先にやりましょう。')
  })

  it('引用が本文未解決のとき fallbackText を使う', () => {
    const pack = packOf([
      { id: 'q1', type: 'quote', tag: 'important', start: 9999, end: 10000, fallbackText: '退避テキスト' }
    ])
    const out = buildContextPackPrompt(pack, baseInput)
    expect(out).toContain('退避テキスト')
    expect(out).not.toContain('（本文未解決）')
  })

  it('plain プリセットでは指示文を出力しない', () => {
    const out = buildContextPackPrompt(packOf([], 'plain'), baseInput)
    expect(out).not.toContain('整理してください')
    expect(out).toContain('## 会話全体')
  })

  it('summary プリセットは訂正優先の指示を含む', () => {
    const out = buildContextPackPrompt(packOf([], 'summary'), baseInput)
    expect(out).toContain('【訂正】のメモがある場合は')
  })

  it('customPrompt があるときプリセット既定文言を上書きする', () => {
    const pack: ContextPack = {
      id: 'p1',
      basePromptPreset: 'summary',
      customPrompt: '3行で要約して',
      blocks: []
    }
    const out = buildContextPackPrompt(pack, baseInput)
    expect(out).toContain('3行で要約して')
    expect(out).not.toContain('要点・決定事項・TODO')
  })

  it('includeFullTranscript: false かつブロックがあれば会話全体を省略する', () => {
    const pack: ContextPack = {
      id: 'p1',
      basePromptPreset: 'summary',
      includeFullTranscript: false,
      blocks: [{ id: 'm1', type: 'memo', label: 'note', text: 'メモだけ' }]
    }
    const out = buildContextPackPrompt(pack, baseInput)
    expect(out).toContain('## 注目箇所・メモ')
    expect(out).not.toContain('## 会話全体')
    expect(out).not.toContain('[14:00 自分] 定例始めます。')
  })

  it('includeFullTranscript: false でもブロック 0 件なら空コピー防止で全文を載せる', () => {
    const pack: ContextPack = {
      id: 'p1',
      basePromptPreset: 'summary',
      includeFullTranscript: false,
      blocks: []
    }
    const out = buildContextPackPrompt(pack, baseInput)
    expect(out).toContain('## 会話全体')
  })
})
describe('話者分離の名前（DZ-5）', () => {
  const namedLine = (
    startMin: number,
    speaker: ConversationLine['speaker'],
    text: string,
    speakerName: string,
    speakerKey = 'desktop#dia-001#0'
  ): ConversationLine => ({
    ...line(startMin, speaker, text),
    speakerName,
    speakerKey
  })

  it('話者名がある行は [HH:mm 名前] になる', () => {
    expect(formatConversationLine(namedLine(0, 'other', 'あ', '田中さん'), startedAt)).toBe(
      '[14:00 田中さん] あ'
    )
  })

  it('ヘッダーの話者一覧は自分が先頭・残りは初登場順', () => {
    const input: PromptInput = {
      ...baseInput,
      lines: [
        // 初登場は田中さん → 佐藤さん → 自分 の順だが、自分が先頭に来る
        namedLine(0, 'other', 'おはようございます', '田中さん', 'desktop#dia-001#0'),
        namedLine(1, 'other', 'おはようございます', '佐藤さん', 'desktop#dia-001#1'),
        line(2, 'me', '始めましょう'),
        namedLine(3, 'other', 'はい', '田中さん', 'desktop#dia-001#0')
      ]
    }
    const out = buildSummaryPrompt(input)
    expect(out).toContain('話者: 自分 / 田中さん / 佐藤さん')
    // 発言にも名前が出る
    expect(out).toContain('[14:00 田中さん] おはようございます')
    expect(out).toContain('[14:01 佐藤さん] おはようございます')
  })

  it('既定名（相手 1 等）もそのままヘッダーと発言に出る', () => {
    const input: PromptInput = {
      ...baseInput,
      lines: [
        line(0, 'me', '始めます'),
        namedLine(1, 'other', 'よろしくお願いします', '相手 1', 'desktop#dia-001#0'),
        namedLine(2, 'other', 'お願いします', '相手 2', 'desktop#dia-001#1')
      ]
    }
    const out = buildSummaryPrompt(input)
    expect(out).toContain('話者: 自分 / 相手 1 / 相手 2')
    expect(out).toContain('[14:01 相手 1] よろしくお願いします')
  })

  it('話者分離なしの既存形式は変わらない', () => {
    const out = buildSummaryPrompt(baseInput)
    expect(out).toContain('話者: 自分 / 相手')
    expect(out).toContain('[14:00 自分] 定例始めます。')
    expect(out).toContain('[14:01 相手] 先週のヒアリング結果です。')
  })
})
