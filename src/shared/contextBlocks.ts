/**
 * contextBlocks - 右ペイン「コンテキストノート」の共有データモデル
 *
 * AI へ渡す素材をブロック列として組み立てる（doc/archive/context-builder-plan.md §2）。
 * - 引用ブロック … 文字起こし本文の時間範囲への参照（本文はコピーしない。
 *   インライン修正 MT-5 に追従し、クリックで該当発言へジャンプできる）
 * - メモブロック … ユーザーが自由に書く補足・訂正・背景
 *
 * 純粋関数のみ（fs・Electron に触れない）。更新はすべてイミュータブル。
 */

import type { ConversationLine } from './conversation'
import type { SessionMark, SessionMeta } from './session'

/** ベースプロンプト用途プリセット（Step 1 は4種。文言は prompts.ts に集約） */
export type BasePromptPresetId = 'summary' | 'decisions' | 'followup' | 'plain'

/** 引用ブロックの種類。important/decision は印（SessionMark）の色に対応 */
export type QuoteTag = 'important' | 'decision' | 'question' | 'none'

/** メモブロックの種類 */
export type MemoLabel = 'note' | 'correction' | 'context'

export type ContextBlockType = 'quote' | 'memo'

/** 引用ブロック: 文字起こし本文の範囲参照＋タグ＋補足 */
export interface QuoteContextBlock {
  id: string
  type: 'quote'
  tag: QuoteTag
  /** セッション開始からの開始位置（秒）。参考表示用に保持 */
  start: number
  /** セッション開始からの終了位置（秒） */
  end: number
  /** 引用が指す発言に付随する補足メモ（オプション） */
  note?: string
  /**
   * 引用追加時点のテキスト。SSOT は時間範囲参照だが、本文が未文字起こしや
   * 将来の編集で消えた場合にプロンプトへ載せる退避用。
   */
  fallbackText?: string
  /** 追加日時（ISO8601・任意） */
  createdAt?: string
}

/** メモブロック: ユーザーが自由入力する補足・訂正・背景 */
export interface MemoContextBlock {
  id: string
  type: 'memo'
  label: MemoLabel
  text: string
  /** 録音中に書いた場合などの関連時刻（セッション相対秒・任意） */
  atSeconds?: number
  /** 追加日時（ISO8601・任意） */
  createdAt?: string
}

export type ContextBlock = QuoteContextBlock | MemoContextBlock

/** ベースプロンプト用途とブロック列を束ねるパック（session.meta.contextPacks の要素） */
export interface ContextPack {
  id: string
  basePromptPreset: BasePromptPresetId
  /** パック表示名（Step 2 の複数パック時に使用。未設定ならプリセット名） */
  title?: string
  /** カスタム指示文（空ならプリセット既定文言を使う） */
  customPrompt?: string
  /** 引用・メモに加えて会話全文も添付するか（既定 true） */
  includeFullTranscript?: boolean
  blocks: ContextBlock[]
}

/* ---------- ラベル ---------- */

export const QUOTE_TAG_LABEL: Record<QuoteTag, string> = {
  important: '重要',
  decision: '決定',
  question: '疑問',
  none: '引用'
}

export const MEMO_LABEL_TEXT: Record<MemoLabel, string> = {
  note: 'メモ',
  correction: '訂正',
  context: '背景'
}

export const BASE_PROMPT_PRESET_LABEL: Record<BasePromptPresetId, string> = {
  summary: 'まとめる',
  decisions: '決定・TODO 抽出',
  followup: '確認事項の整理',
  plain: 'そのまま'
}

/* ---------- 後方互換・初期化 ---------- */

const DEFAULT_PACK_ID = 'pack-default'
const DEFAULT_BASE_PRESET: BasePromptPresetId = 'summary'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function sanitizeQuoteTag(value: unknown): QuoteTag {
  return value === 'important' || value === 'decision' || value === 'question' || value === 'none'
    ? value
    : 'none'
}

function sanitizeMemoLabel(value: unknown): MemoLabel {
  return value === 'correction' || value === 'context' ? value : 'note'
}

function sanitizePreset(value: unknown): BasePromptPresetId {
  return value === 'summary' || value === 'decisions' || value === 'followup' || value === 'plain'
    ? value
    : DEFAULT_BASE_PRESET
}

/** 保存済みブロックの最低限のサニタイズ（壊れた要素は落とす） */
function sanitizeBlock(value: unknown): ContextBlock | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  if (value.type === 'quote') {
    if (typeof value.start !== 'number' || typeof value.end !== 'number') return null
    return {
      id: value.id,
      type: 'quote',
      tag: sanitizeQuoteTag(value.tag),
      start: value.start,
      end: value.end,
      ...(typeof value.note === 'string' && value.note.length > 0 ? { note: value.note } : {}),
      ...(typeof value.fallbackText === 'string' ? { fallbackText: value.fallbackText } : {}),
      ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {})
    }
  }
  if (value.type === 'memo') {
    if (typeof value.text !== 'string') return null
    return {
      id: value.id,
      type: 'memo',
      label: sanitizeMemoLabel(value.label),
      text: value.text,
      ...(typeof value.atSeconds === 'number' ? { atSeconds: value.atSeconds } : {}),
      ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {})
    }
  }
  return null
}

function sanitizePack(value: unknown): ContextPack | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !Array.isArray(value.blocks)) return null
  const blocks = value.blocks
    .map(sanitizeBlock)
    .filter((b): b is ContextBlock => b !== null)
  return {
    id: value.id,
    basePromptPreset: sanitizePreset(value.basePromptPreset),
    ...(typeof value.title === 'string' && value.title.length > 0 ? { title: value.title } : {}),
    ...(typeof value.customPrompt === 'string' && value.customPrompt.length > 0
      ? { customPrompt: value.customPrompt }
      : {}),
    ...(typeof value.includeFullTranscript === 'boolean'
      ? { includeFullTranscript: value.includeFullTranscript }
      : {}),
    blocks
  }
}

let legacyIdCounter = 0

/** 旧データ変換用の決定的でないが一意な ID（通常時のみ使用） */
function nextLegacyId(prefix: string): string {
  legacyIdCounter += 1
  return `${prefix}-${legacyIdCounter}`
}

/**
 * meta から ContextPack[] を解決する（後方互換の要）
 *
 * - meta.contextPacks があればサニタイズしてそのまま返す（読み取りは非破壊）
 * - 無ければ旧仕様の meta.marks / meta.memo から既定パックを合成する
 *   （この変換は読み込み時のみで、session.json は書き換えない）
 */
export function resolveContextPacks(meta: SessionMeta | undefined): ContextPack[] {
  if (meta && Array.isArray(meta.contextPacks)) {
    const packs = meta.contextPacks
      .map(sanitizePack)
      .filter((p): p is ContextPack => p !== null)
    if (packs.length > 0) return packs
  }

  const blocks: ContextBlock[] = []
  const memo = meta?.memo?.trim()
  if (memo) {
    blocks.push({ id: nextLegacyId('legacy-memo'), type: 'memo', label: 'note', text: memo })
  }
  if (meta?.marks) {
    for (const mark of [...meta.marks].sort((a, b) => a.start - b.start)) {
      blocks.push({
        id: `legacy-mark-${mark.id}`,
        type: 'quote',
        // quote 種は派生データにのみ現れる。旧データ変換ではタグなし引用に倒す
        tag: mark.kind === 'quote' ? 'none' : mark.kind,
        start: mark.start,
        end: mark.end
      })
    }
  }

  return [{
    id: DEFAULT_PACK_ID,
    basePromptPreset: DEFAULT_BASE_PRESET,
    includeFullTranscript: true,
    blocks
  }]
}

/* ---------- 印（SessionMark）への射影 ---------- */

/**
 * パック群から従来の印一覧を導出する（Step 1 は先頭パックのみを編集対象とする）
 *
 * quote ブロックを SessionMark へ射影し、中央ペインの行ハイライト・タイムライン・
 * 従来プロンプトに流用する。タグなし（none）は kind='quote' として含め、
 * 薄いアクセント色でハイライトする（クリックで「外す」に辿り着けるようにするため）。
 */
export function deriveMarksFromPacks(packs: ContextPack[]): SessionMark[] {
  const first = packs[0]
  if (!first) return []
  return first.blocks
    .filter((b): b is QuoteContextBlock => b.type === 'quote')
    .map((b) => ({
      id: b.id,
      kind: (b.tag === 'none' ? 'quote' : b.tag) as SessionMark['kind'],
      start: b.start,
      end: b.end
    }))
    .sort((a, b) => a.start - b.start)
}

/** 既定の空パックを作る（初回のブロック追加時など、パック未生成のときの種） */
export function createDefaultPack(): ContextPack {
  return {
    id: DEFAULT_PACK_ID,
    basePromptPreset: DEFAULT_BASE_PRESET,
    includeFullTranscript: true,
    blocks: []
  }
}

/* ---------- ブロック操作（すべてイミュータブル） ---------- */


export function addBlock(blocks: ContextBlock[], block: ContextBlock): ContextBlock[] {
  return [...blocks, block]
}

export function updateBlock(
  blocks: ContextBlock[],
  id: string,
  patch: Partial<Pick<MemoContextBlock, 'text' | 'label'>> & Partial<Pick<QuoteContextBlock, 'note' | 'tag'>>
): ContextBlock[] {
  return blocks.map((b) => (b.id === id ? ({ ...b, ...patch } as ContextBlock) : b))
}

export function removeBlock(blocks: ContextBlock[], id: string): ContextBlock[] {
  return blocks.filter((b) => b.id !== id)
}

/** 1 つ上/下へ移動。端では変化なし */
export function moveBlock(blocks: ContextBlock[], id: string, direction: -1 | 1): ContextBlock[] {
  const index = blocks.findIndex((b) => b.id === id)
  if (index < 0) return blocks
  const target = index + direction
  if (target < 0 || target >= blocks.length) return blocks
  const next = [...blocks]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

/** 任意位置へ移動する（DnD 並べ替え用。index は除去後の配列基準） */
export function moveBlockTo(blocks: ContextBlock[], id: string, index: number): ContextBlock[] {
  const from = blocks.findIndex((b) => b.id === id)
  if (from < 0) return blocks
  const next = [...blocks]
  const [item] = next.splice(from, 1)
  const clamped = Math.max(0, Math.min(index, next.length))
  next.splice(clamped, 0, item)
  return next
}

/** 指定ブロックの直後に複製を挿入する（複製の id は呼び出し側が採番） */

export function duplicateBlock(blocks: ContextBlock[], id: string, newId: string): ContextBlock[] {
  const index = blocks.findIndex((b) => b.id === id)
  if (index < 0) return blocks
  const copy: ContextBlock = { ...blocks[index], id: newId }
  const next = [...blocks]
  next.splice(index + 1, 0, copy)
  return next
}

/* ---------- 引用テキスト解決 ---------- */

/**
 * 引用ブロックが参照する本文テキストを行一覧から解決する
 *
 * 対応付けは時間範囲の重なり（中心時刻ベース。markForLine と同じ考え方）。
 * 該当行が無ければ fallbackText、それも無ければ null。
 */
export function resolveQuoteText(
  block: QuoteContextBlock,
  lines: ConversationLine[]
): { text: string; firstLine: ConversationLine | null } {
  const center = (block.start + block.end) / 2
  const matched = lines.filter((line) => {
    const lineCenter = (line.start + line.end) / 2
    if (block.start <= lineCenter && lineCenter <= block.end) return true
    return line.start <= center && center <= line.end
  })
  if (matched.length > 0) {
    const text = matched.map((l) => l.text.trim()).filter((t) => t.length > 0).join(' ')
    if (text.length > 0) return { text, firstLine: matched[0] }
  }
  if (block.fallbackText && block.fallbackText.trim().length > 0) {
    return { text: block.fallbackText.trim(), firstLine: null }
  }
  return { text: '', firstLine: null }
}
