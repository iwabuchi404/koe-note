/**
 * prompts - AI への頼みごと（プロンプト組み立て）の純粋関数
 *
 * 頼みごとは3つに絞る（doc/ui-renewal-plan.md §2）:
 *   解説      … 選択語句＋前後の発言（選択ツールバー）
 *   案を出す  … 直近の流れ（会話中の下部バー）
 *   まとめる  … 全体・印の箇所を重視（右の記録パネル）
 *
 * 文言は将来ユーザー編集可能にする想定で PROMPT_TEXT に集約する。
 * 純粋関数のみ（fs・Electron に触れない）。
 */

import type { SessionMark, SessionMarkKind } from './session'
import {
  MEMO_LABEL_TEXT,
  QUOTE_TAG_LABEL,
  resolveQuoteText,
  type BasePromptPresetId,
  type ContextPack
} from './contextBlocks'
import type { ConversationLine } from './conversation'
import { lineSpeakerLabel, markForLine } from './conversation'

/** プロンプト文言（編集 UI は未実装。変更はここを直す） */
export const PROMPT_TEXT = {
  explain: {
    request: (selection: string): string =>
      `会話の中に出た「${selection}」について、この会話の文脈を踏まえて簡潔に解説してください。`,
    contextHeading: '前後の発言:'
  },
  ideas: {
    request:
      '以下は進行中の会話の直近の発言です。議論が行き詰まっています。\n抜けている観点や、別の案を3つほど、短く挙げてください。'
  },
  summary: {
    request:
      'この会話の文字起こしから、要点をまとめてください。\n【決定】【重要】の印が付いた発言は特に重視してください。'
  }
} as const

// タグなし引用（quote）はプロンプト上の注釈を付けないため除外
const MARK_LABEL: Record<Exclude<SessionMarkKind, 'quote'>, string> = {
  important: '重要',
  decision: '決定',
  question: '疑問'
}

/** 「解説」に付ける選択文字列の上限（plan §2: 最大80字） */
export const EXPLAIN_SELECTION_MAX = 80

/** 「案を出す」に含める直近の時間窓（秒）。最新発言の start から遡る */
export const IDEAS_RECENT_SECONDS = 180
/** 時間窓内の発言が少ないときに末尾から確保する最小行数 */
export const IDEAS_MIN_LINES = 6
/** 細切れチャンクが過多にならないようかける上限行数 */
export const IDEAS_MAX_LINES = 40

/** 「解説」の前後の発言の広がり（前 N・後 M） */
export const EXPLAIN_CONTEXT_BEFORE = 2
export const EXPLAIN_CONTEXT_AFTER = 1

/** プロンプト入力（ヘッダー＋発言列の素材） */
export interface PromptInput {
  /** 会話タイトル（未設定なら省略） */
  title?: string
  /** 自分用メモ（あればヘッダーに含める） */
  memo?: string
  /** セッション開始時刻（発言の [HH:mm] 表示に使う） */
  startedAt: Date
  lines: ConversationLine[]
  marks?: SessionMark[]
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/**
 * 発言の時刻・話者プレフィックス（`[HH:mm 自分]`。話者不明は `[HH:mm]`）
 *
 * 話者は lineSpeakerLabel を使うため、話者分離の名前
 * （既定名・ユーザー命名を含む）がそのまま出る。
 */
export function formatLineTimePrefix(line: ConversationLine, startedAt: Date): string {
  const t = new Date(startedAt.getTime() + line.start * 1000)
  const hhmm = `${pad2(t.getHours())}:${pad2(t.getMinutes())}`
  const label = lineSpeakerLabel(line)
  const speaker = label ? ` ${label}` : ''
  return `[${hhmm}${speaker}]`
}

/** 発言を `[HH:mm 自分] テキスト` 形式にする（話者不明は `[HH:mm]`） */
export function formatConversationLine(line: ConversationLine, startedAt: Date): string {
  return `${formatLineTimePrefix(line, startedAt)} ${line.text.trim()}`
}

/** ヘッダー行（タイトル・話者構成はあれば含める） */
function headerLines(input: PromptInput): string[] {
  const m = input.startedAt
  const date = `${m.getMonth() + 1}/${m.getDate()} ${pad2(m.getHours())}:${pad2(m.getMinutes())}`
  // 話者一覧: 「自分」を先頭、残りは初登場順（話者分離の名前を含む）
  const labels: string[] = []
  for (const line of input.lines) {
    const label = lineSpeakerLabel(line)
    if (label && !labels.includes(label)) labels.push(label)
  }
  const speakers = [
    ...labels.filter((label) => label === '自分'),
    ...labels.filter((label) => label !== '自分')
  ]
  const speakerPart = speakers.length > 0 ? `、話者: ${speakers.join(' / ')}` : ''
  const title = input.title?.trim()
  const head = title
    ? `会話「${title}」（${date}${speakerPart}）`
    : `会話（${date}${speakerPart}）`
  const lines = [head]
  const memo = input.memo?.trim()
  if (memo) lines.push(`メモ: ${memo}`)
  return lines
}

/**
 * 解説: 選択文字列＋選択発言の前後（前 EXPLAIN_CONTEXT_BEFORE・後 EXPLAIN_CONTEXT_AFTER）
 */
export function buildExplainPrompt(
  input: PromptInput,
  selection: string,
  selectedLineIndexes: number[]
): string {
  const sel = selection.trim().slice(0, EXPLAIN_SELECTION_MAX)
  const first = Math.max(0, Math.min(...selectedLineIndexes) - EXPLAIN_CONTEXT_BEFORE)
  const last = Math.min(input.lines.length - 1, Math.max(...selectedLineIndexes) + EXPLAIN_CONTEXT_AFTER)
  const context = input.lines
    .slice(first, last + 1)
    .map((l) => formatConversationLine(l, input.startedAt))
  return [
    ...headerLines(input),
    '',
    PROMPT_TEXT.explain.request(sel),
    '',
    PROMPT_TEXT.explain.contextHeading,
    ...context
  ].join('\n')
}

/**
 * 「案を出す」に含める直近の発言を時間窓で選ぶ
 *
 * 最新発言の start から IDEAS_RECENT_SECONDS 秒遡った行を使う。
 * 窓内が IDEAS_MIN_LINES 未満なら末尾から最小行数を確保し、
 * 細切れチャンク過多は IDEAS_MAX_LINES で締める。
 */
export function recentLinesForIdeas(lines: ConversationLine[]): ConversationLine[] {
  if (lines.length <= IDEAS_MIN_LINES) return lines
  const cutoff = lines[lines.length - 1].start - IDEAS_RECENT_SECONDS
  const inWindow = lines.filter((l) => l.start >= cutoff)
  const picked = inWindow.length >= IDEAS_MIN_LINES ? inWindow : lines.slice(-IDEAS_MIN_LINES)
  return picked.slice(-IDEAS_MAX_LINES)
}

/** 案を出す: 直近 IDEAS_RECENT_SECONDS 秒の発言（最小 IDEAS_MIN_LINES・最大 IDEAS_MAX_LINES） */
export function buildIdeasPrompt(input: PromptInput): string {
  const context = recentLinesForIdeas(input.lines)
    .map((l) => formatConversationLine(l, input.startedAt))
  return [
    ...headerLines(input),
    '',
    PROMPT_TEXT.ideas.request,
    '',
    ...context
  ].join('\n')
}

/** まとめる: 全発言（印の発言は【決定】【重要】を先頭に付ける） */
export function buildSummaryPrompt(input: PromptInput): string {
  const body = input.lines.map((l) => {
    const mark = input.marks ? markForLine(l, input.marks) : undefined
    const prefix = mark && mark.kind !== 'quote' ? `【${MARK_LABEL[mark.kind]}】` : ''
    return `${prefix}${formatConversationLine(l, input.startedAt)}`
  })
  return [
    ...headerLines(input),
    '',
    PROMPT_TEXT.summary.request,
    '',
    ...body
  ].join('\n')
}

/* ---------- コンテキストノート（右ペイン）のプロンプト成形 ---------- */

/**
 * ベースプロンプト用途プリセットの文言
 *
 * すべてのプリセットで【訂正】メモを文字起こし本文より優先するよう指示する
 * （音声認識の誤認識を本文ごと手直しせずに済ませるため）。
 */
export const BASE_PROMPT_PRESETS: Record<BasePromptPresetId, { label: string; request: string }> = {
  summary: {
    label: 'まとめる',
    request:
      '以下の注目箇所・補足メモおよび会話記録をもとに、話の流れと要点を簡潔にまとめてください。\n【訂正】のメモがある場合は、文字起こしの誤認識より訂正内容を優先してください。'
  },
  decisions: {
    label: '決定・TODO 抽出',
    request:
      '以下の注目箇所・メモおよび会話記録から、決定事項とTODO（担当・期限があれば併記）だけを簡潔に抽出してください。\n【訂正】のメモがある場合は、文字起こしの誤認識より訂正内容を優先してください。'
  },
  followup: {
    label: '確認事項の整理',
    request:
      '以下の注目箇所・メモおよび会話記録から、未解決の確認事項・質問・宿題を整理してください。各項目に関連する発言の時刻を添えてください。\n【訂正】のメモがある場合は、文字起こしの誤認識より訂正内容を優先してください。'
  },
  plain: {
    label: 'そのまま',
    request: ''
  }
}

/**
 * コンテキストノート用プロンプトを成形する
 *
 * ブロック列はユーザーが並べた順序を100%保持する（タグによる並べ替えはしない）。
 * ブロックが 0 件なら会話全体を「会話記録」に載せる（0〜1 クリックの既定動作）。
 */
export function buildContextPackPrompt(pack: ContextPack, input: PromptInput): string {
  const preset = BASE_PROMPT_PRESETS[pack.basePromptPreset]
  // カスタム指示文があればプリセット既定文言を上書きする
  const request = pack.customPrompt?.trim() || preset.request
  const out: string[] = [...headerLines(input), '']
  if (request.length > 0) {
    out.push(request, '')
  }

  if (pack.blocks.length > 0) {
    out.push('## 注目箇所・メモ')
    for (const block of pack.blocks) {
      if (block.type === 'quote') {
        const resolved = resolveQuoteText(block, input.lines)
        const tagPrefix = block.tag !== 'none' ? `【${QUOTE_TAG_LABEL[block.tag]}】` : ''
        const text = resolved.text.length > 0 ? resolved.text : '（本文未解決）'
        const timePart = resolved.firstLine
          ? formatLineTimePrefix(resolved.firstLine, input.startedAt)
          : `[${formatRangeSeconds(block.start)}]`
        out.push(`- ${tagPrefix}${timePart} ${text}`)
        if (block.note && block.note.trim().length > 0) {
          out.push(`  補足: ${block.note.trim()}`)
        }
      } else {
        const prefix = `【${MEMO_LABEL_TEXT[block.label]}】`
        out.push(`- ${prefix}${block.text.trim()}`)
      }
    }
    out.push('')
  }

  // includeFullTranscript は既定 true。false かつブロックがあれば会話全体を省き、
  // 選んだブロック＋メモだけをコンパクトに渡せる。ブロック 0 件では空コピーを防ぐため必ず全文を載せる
  const includeFull = pack.includeFullTranscript !== false || pack.blocks.length === 0
  if (includeFull) {
    if (pack.blocks.length > 0) {
      out.push('（必要に応じて後述の会話全体も参照してください）', '')
    }
    out.push('## 会話全体')
    const body = input.lines.map((l) => formatConversationLine(l, input.startedAt))
    out.push(...body)
  }
  return out.join('\n')
}

/** 秒を m:ss 表記にする（本文未解決時の時刻表示用） */
function formatRangeSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const sec = total % 60
  return `${m}:${String(sec).padStart(2, '0')}`
}
