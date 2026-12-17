/**
 * 左ペイン全文検索の共有ロジック。
 *
 * main 側の sessionSearch が本文を走査してヒットを返し、
 * レンダラーはヒットからスニペット表示・行ジャンプを行う。
 * ファイル I/O を持たない純粋関数のみを置く。
 */
import type { ConversationLine } from './conversation'
import type { TranscriptSegment } from './transcript'

/** 検索ヒットの1件（どの項目のどこにマッチしたか） */
export interface ConversationSearchHit {
  /** マッチ箇所 */
  where: 'title' | 'memo' | 'body'
  /** 本文ヒットの transcript id（legacy は undefined） */
  transcriptId?: string
  /** 本文ヒットのセグメント index */
  segmentIndex?: number
  /** 本文ヒットの開始秒（行ジャンプ用） */
  start?: number
  /** 本文ヒット元の音声ソース id（行絞り込み用） */
  sourceId?: string
  /** マッチ前後の抜粋テキスト */
  snippet: string
}

/** 一覧項目1件分の検索結果 */
export interface ConversationSearchResult {
  kind: 'session' | 'legacy'
  /** session: セッション id / legacy: 音声ファイル名 */
  key: string
  hits: ConversationSearchHit[]
}

/** 行ジャンプ先（検索結果クリック時に WorkspaceContext へ渡す） */
export interface ConversationFocus {
  /** 対象項目（選択との整合確認用） */
  kind: 'session' | 'legacy'
  key: string
  /** 本文ヒットの transcript id。null は transcript 切替なし（legacy 等） */
  transcriptId: string | null
  /** ジャンプ先の発言開始秒 */
  start: number
}

/** マッチ前後 radius 文字を抜粋する。マッチしない場合は null */
export function makeSnippet(text: string, query: string, radius = 30): string | null {
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  const at = hay.indexOf(needle)
  if (at < 0) return null
  const from = Math.max(0, at - radius)
  const to = Math.min(text.length, at + needle.length + radius)
  const prefix = from > 0 ? '…' : ''
  const suffix = to < text.length ? '…' : ''
  return `${prefix}${text.slice(from, to)}${suffix}`
}

/** セグメント列から本文ヒットを列挙する */
export function findSegmentHits(
  query: string,
  segments: ReadonlyArray<Pick<TranscriptSegment, 'start' | 'text'>>,
  transcriptId?: string,
  sourceId?: string
): ConversationSearchHit[] {
  const q = query.toLowerCase()
  const hits: ConversationSearchHit[] = []
  segments.forEach((segment, segmentIndex) => {
    const snippet = makeSnippet(segment.text, q)
    if (!snippet) return
    hits.push({ where: 'body', transcriptId, segmentIndex, start: segment.start, sourceId, snippet })
  })
  return hits
}

/**
 * フォーカス先に最も近い表示行の index を返す。見つからなければ -1。
 * 表示 lines は transcript 絞り込み済みを前提に、開始秒の近さで選ぶ。
 */
export function findHitLineIndex(
  lines: ReadonlyArray<Pick<ConversationLine, 'start' | 'sourceId'>>,
  focus: Pick<ConversationFocus, 'start'> & { sourceId?: string }
): number {
  let best = -1
  let bestDist = Number.POSITIVE_INFINITY
  lines.forEach((line, index) => {
    if (focus.sourceId && line.sourceId !== focus.sourceId) return
    const dist = Math.abs(line.start - focus.start)
    if (dist < bestDist) {
      bestDist = dist
      best = index
    }
  })
  return best
}
