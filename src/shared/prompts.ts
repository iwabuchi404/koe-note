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
import type { ConversationLine } from './conversation'
import { markForLine } from './conversation'

/** プロンプト文言（編集 UI は未実装。変更はここを直す） */
export const PROMPT_TEXT = {
  explain: {
    request: (selection: string): string =>
      `会議中に出た「${selection}」について、この会話の文脈を踏まえて簡潔に解説してください。`,
    contextHeading: '前後の発言:'
  },
  ideas: {
    request:
      '以下は進行中の会議の直近の発言です。議論が行き詰まっています。\n抜けている観点や、別の案を3つほど、短く挙げてください。'
  },
  summary: {
    request:
      'この会議の文字起こしから、要点・決定事項・TODO（担当と期限があれば併記）をまとめてください。\n【決定】【重要】の印が付いた発言は特に重視してください。'
  }
} as const

const MARK_LABEL: Record<SessionMarkKind, string> = {
  important: '重要',
  decision: '決定'
}

const SPEAKER_LABEL: Record<NonNullable<ConversationLine['speaker']>, string> = {
  me: '自分',
  other: '相手'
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

/** 発言を `[HH:mm 自分] テキスト` 形式にする（話者不明は `[HH:mm]`） */
export function formatConversationLine(line: ConversationLine, startedAt: Date): string {
  const t = new Date(startedAt.getTime() + line.start * 1000)
  const hhmm = `${pad2(t.getHours())}:${pad2(t.getMinutes())}`
  const speaker = line.speaker ? ` ${SPEAKER_LABEL[line.speaker]}` : ''
  return `[${hhmm}${speaker}] ${line.text.trim()}`
}

/** ヘッダー行（タイトル・話者構成はあれば含める） */
function headerLines(input: PromptInput): string[] {
  const m = input.startedAt
  const date = `${m.getMonth() + 1}/${m.getDate()} ${pad2(m.getHours())}:${pad2(m.getMinutes())}`
  const speakers = [...new Set(input.lines.map((l) => l.speaker).filter((s): s is NonNullable<typeof s> => s !== null))]
    .sort((a, b) => (a === 'me' ? -1 : 1) - (b === 'me' ? -1 : 1))
    .map((s) => SPEAKER_LABEL[s])
  const speakerPart = speakers.length > 0 ? `、話者: ${speakers.join(' / ')}` : ''
  const title = input.title?.trim()
  const head = title
    ? `会議「${title}」（${date}${speakerPart}）`
    : `会議（${date}${speakerPart}）`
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
    const prefix = mark ? `【${MARK_LABEL[mark.kind]}】` : ''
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
