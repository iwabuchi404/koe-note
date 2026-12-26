/**
 * conversation - 会話表示用の純粋関数
 *
 * 複数ソース（microphone/desktop/mixed）の transcript を時刻順に
 * マージして 1 本の会話にする（doc/ui-renewal-plan.md §4）。
 * - microphone = 自分 / desktop = 相手 / mixed・不明 = null（話者表示なし）
 * - 無音行などの空テキストは除く（P4: AI が読みやすい形）
 * - 旧形式（.trans.txt）も同じ行構造に変換して会話画面で共通に扱う
 * - 純粋関数のみ（fs・Electron に触れない）
 */

import type { SessionSource, SessionMark } from './session'
import type { TranscriptResult } from './transcript'
import type { TranscriptionFile } from './types'

/** 話者。microphone=自分 / desktop=相手 / 不明=null */
export type ConversationSpeaker = 'me' | 'other' | null

/** 会話本文の1行（1発言） */
export interface ConversationLine {
  /** セッション開始からの開始位置（秒） */
  start: number
  /** セッション開始からの終了位置（秒） */
  end: number
  text: string
  speaker: ConversationSpeaker
  /** 行が属する音声ソース（microphone/desktop/…） */
  sourceId: string
  /** インライン編集用の逆引き（旧形式行は undefined） */
  transcriptId?: string
  segmentIndex?: number
  /** 話者分離の話者キー（例: 'desktop#dia-001#1'）。話者分離なしは undefined */
  speakerKey?: string
  /** 表示名（ユーザーが付けた名前 or 「相手 2」「話者 1」）。話者分離なしは undefined */
  speakerName?: string
}

/**
 * 行の表示ラベルを返す（見出し・AI 用コピーで共通）
 *
 * 話者分離の名前があればそれを優先し、なければ従来の
 * speaker（自分/相手）にフォールバックする。
 */
export function lineSpeakerLabel(line: ConversationLine): string | null {
  if (line.speakerName) return line.speakerName
  if (line.speaker === 'me') return '自分'
  if (line.speaker === 'other') return '相手'
  return null
}

/** ソース kind の表示ラベル（transcript 選択・音源選択で共通） */
export const SOURCE_KIND_LABELS: Record<string, string> = {
  microphone: 'マイク',
  desktop: 'PC音声',
  mixed: 'ミックス',
  imported: 'ファイル'
}

/** セッションの transcript 群を時刻順にマージして会話行にする */
export function mergeConversation(
  transcripts: TranscriptResult[],
  sources: SessionSource[]
): ConversationLine[] {
  const kindById = new Map(sources.map((s) => [s.id, s.kind]))
  const lines: ConversationLine[] = []

  for (const transcript of transcripts) {
    const kind = kindById.get(transcript.sourceId)
    const speaker: ConversationSpeaker =
      kind === 'microphone' ? 'me' : kind === 'desktop' ? 'other' : null
    transcript.segments.forEach((segment, segmentIndex) => {
      if (segment.text.trim().length === 0) return
      lines.push({
        start: segment.start,
        end: segment.end,
        text: segment.text,
        speaker,
        sourceId: transcript.sourceId,
        transcriptId: transcript.id,
        segmentIndex
      })
    })
  }

  // 時刻順。同時刻は sourceId で安定させる
  lines.sort((a, b) => a.start - b.start || a.sourceId.localeCompare(b.sourceId))
  return lines
}

/**
 * 旧形式（.trans.txt）を会話行に変換する
 *
 * 話者情報はないため speaker は常に null（見出しを出さない）。
 */
export function legacyToConversationLines(file: TranscriptionFile): ConversationLine[] {
  return file.segments
    .filter((s) => s.text.trim().length > 0)
    .map((s) => ({ start: s.start, end: s.end, text: s.text, speaker: null, sourceId: 'legacy' }))
    .sort((a, b) => a.start - b.start)
}

/**
 * 行に付いている印を返す
 *
 * 隣接する発言の境界は微小に重なることがあるため、単純な区間の重なり
 * 判定だと印が前後の行に波及する。次のいずれかで対応付ける:
 *   - 行の中心時刻が印の範囲内
 *   - 印の中心時刻が行の範囲内（行より小さい印）
 * （doc/ui-renewal-plan.md §4「印の対応付け」）。
 */
export function markForLine(
  line: ConversationLine,
  marks: SessionMark[]
): SessionMark | undefined {
  const lineCenter = (line.start + line.end) / 2
  return marks.find((m) => {
    if (m.start <= lineCenter && lineCenter <= m.end) return true
    const markCenter = (m.start + m.end) / 2
    return line.start <= markCenter && markCenter <= line.end
  })
}

/** 行がいずれかの印と重なるか */
export function isLineMarked(line: ConversationLine, marks: SessionMark[]): boolean {
  return markForLine(line, marks) !== undefined
}
