/**
 * transcript - v2 の構造化文字起こし結果スキーマ（transcripts/*.json の SSOT）
 *
 * 旧形式の .trans.txt（ヘッダ+行形式）とは別に、複数エンジン・複数結果を
 * 同一構造で保持する（doc/v2-phase0-design.md §3）。
 *
 * - タイムスタンプはセッション開始からの相対秒で統一
 * - segments はイミュータブルに追記する
 * - 手動修正（edited）はモデル生成結果と別領域で管理する目印
 * - session.ts と同じく純粋関数のみ（fs・Electron に触れない）
 */

import type { TranscriptStatus } from './session'

export const TRANSCRIPT_VERSION = 1

export type TranscriptMode = 'live' | 'post'

export interface TranscriptSegment {
  /** 'seg-0001' のような連番 ID（appendTranscriptSegment が採番） */
  id: string
  /** 旧 manifest との対応付け用（Live チャンク由来の場合のみ） */
  chunkNumber?: number
  /** セッション開始からの開始位置（秒） */
  start: number
  /** セッション開始からの終了位置（秒） */
  end: number
  text: string
  /** 話者 ID（diarization 結果。未取得は undefined） */
  speakerId?: string | null
  /** モデルが返す信頼度 0-1（未取得は undefined） */
  confidence?: number | null
}

export interface TranscriptResult {
  version: number
  /** 'live-001' / 'post-001' のような ID（session.json の transcripts[].id と一致） */
  id: string
  sessionId: string
  mode: TranscriptMode
  /** エンジン識別子（'faster-whisper' | 'speech.cpp' 等） */
  engine: string
  model: string
  /** 対象音声ソース */
  sourceId: string
  language: string
  status: TranscriptStatus
  createdAt: string
  /** ユーザーが手動修正したか（修正内容は別領域に保持する運用） */
  edited: boolean
  segments: TranscriptSegment[]
}

/** セグメント ID の採番（seg-0001, seg-0002, …） */
export function transcriptSegmentId(index: number): string {
  return `seg-${String(index).padStart(4, '0')}`
}

export interface CreateTranscriptParams {
  id: string
  sessionId: string
  mode: TranscriptMode
  engine: string
  model: string
  sourceId: string
  language: string
  createdAt?: string
}

/** 空の文字起こし結果を作る（status='running'、segments は空） */
export function createTranscript(params: CreateTranscriptParams): TranscriptResult {
  return {
    version: TRANSCRIPT_VERSION,
    id: params.id,
    sessionId: params.sessionId,
    mode: params.mode,
    engine: params.engine,
    model: params.model,
    sourceId: params.sourceId,
    language: params.language,
    status: 'running',
    createdAt: params.createdAt ?? new Date().toISOString(),
    edited: false,
    segments: []
  }
}

/** セグメントを1件追記した次の結果を返す（id はこちらで採番） */
export function appendTranscriptSegment(
  transcript: TranscriptResult,
  segment: Omit<TranscriptSegment, 'id'>
): TranscriptResult {
  const next: TranscriptSegment = {
    ...segment,
    id: transcriptSegmentId(transcript.segments.length)
  }
  return { ...transcript, segments: [...transcript.segments, next] }
}

/** ステータス更新（running → completed / failed） */
export function withTranscriptStatus(
  transcript: TranscriptResult,
  status: TranscriptStatus
): TranscriptResult {
  return { ...transcript, status }
}

/**
 * live transcript で文字起こしが欠けているチャンク番号（1始まり）を返す
 *
 * `presentChunkNumbers` は対象ソースのチャンクが持つ送信側番号の一覧
 * （session.presentChunkNumbers を使う。旧形式は配列位置 + 1）。
 * 保存失敗で番号が飛んだチャンクは対象に含まれない
 * （ディスクに無いものは補完もできないため）。
 * transcript の segments[].chunkNumber に現れない番号を昇順で返す。
 * 無音等でセグメントが空のチャンクは常に「欠け」として残る
 * （補完してもセグメントが増えないだけで害はない）。
 */
export function missingLiveChunkNumbers(
  presentChunkNumbers: number[],
  segments: Array<Pick<TranscriptSegment, 'chunkNumber'>>
): number[] {
  const covered = new Set(
    segments.map((s) => s.chunkNumber).filter((n): n is number => typeof n === 'number')
  )
  return presentChunkNumbers.filter((n) => !covered.has(n)).sort((a, b) => a - b)
}

/**
 * 再生する音声ソースを選ぶ（表示中の transcript 群から）
 *
 * separate 録音ではトラックごとに音声が分かれる。表示している発言が
 * 載っているトラックを優先するため、セグメントのある最初の transcript の
 * sourceId を返す。全て空なら先頭 transcript の sourceId にフォールバック。
 */
export function audioSourceIdForPlayback(
  transcripts: Array<Pick<TranscriptResult, 'sourceId' | 'segments'>>
): string | undefined {
  const withSpeech = transcripts.find((t) => t.segments.length > 0)
  return (withSpeech ?? transcripts[0])?.sourceId
}

/**
 * 同期再生する音声ソース ID 一覧（separate 録音の複数トラック対応）
 *
 * 表示対象 transcript の sourceId のうち、対応するセッションソースに
 * 音声チャンクが1件以上あるものを、セッションソース順・重複なしで返す。
 * 表示対象が空のときは、音声のある有効ソース全件にフォールバックする。
 * 空配列は「sourceId 指定なしで1ファイル読み込み」（旧形式相当）を表す。
 */
export function audioSourceIdsForPlayback(
  shownTranscripts: Array<Pick<TranscriptResult, 'sourceId'>>,
  sessionSources: Array<{ id: string; enabled: boolean; audio: { chunks: unknown[] } }>
): string[] {
  const withAudio = sessionSources.filter((s) => s.enabled && s.audio.chunks.length > 0)
  if (shownTranscripts.length === 0) {
    return withAudio.map((s) => s.id)
  }
  const wanted = new Set(shownTranscripts.map((t) => t.sourceId))
  return withAudio.filter((s) => wanted.has(s.id)).map((s) => s.id)
}

/**
 * 「すべて」表示用に sourceId ごとの代表 transcript を1本ずつ選ぶ
 *
 * live と post が両方 loadedTranscripts にあると、同じ発言が2重・3重に
 * 表示されてしまう。ソースごとに代表を1本に絞る。
 * 優先順位: completed の post（配列末尾=最新）→ live の最新 → そのソースの最新。
 */
export function selectRepresentativeTranscripts(
  transcripts: TranscriptResult[]
): TranscriptResult[] {
  const bySource = new Map<string, TranscriptResult[]>()
  transcripts.forEach((t) => {
    const list = bySource.get(t.sourceId) ?? []
    list.push(t)
    bySource.set(t.sourceId, list)
  })
  const lastMatching = (
    list: TranscriptResult[],
    pred: (t: TranscriptResult) => boolean
  ): TranscriptResult | undefined => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (pred(list[i])) return list[i]
    }
    return undefined
  }
  const picked: TranscriptResult[] = []
  bySource.forEach((list) => {
    picked.push(
      lastMatching(list, (t) => t.status === 'completed' && t.mode === 'post') ??
        lastMatching(list, (t) => t.mode === 'live') ??
        list[list.length - 1]
    )
  })
  return picked
}

/**
 * transcript にセグメントをマージし、開始位置順に並べ替えて id を採番し直す
 *
 * 途中の欠けチャンクを後から埋める（session-fill）用途。
 * appendTranscriptSegment は末尾採番のため、中挿しには使えない。
 * `start` が同値の場合は新しいセグメントを後ろに置く。
 */
export function mergeTranscriptSegments(
  transcript: TranscriptResult,
  additions: Array<Omit<TranscriptSegment, 'id'>>
): TranscriptResult {
  const merged = [
    ...transcript.segments.map((s) => ({ ...s })),
    ...additions.map((s, i) => ({ ...s, id: `__new-${i}` }))
  ]
    .sort((a, b) => a.start - b.start)
    .map((s, i) => ({ ...s, id: transcriptSegmentId(i) }))
  return { ...transcript, segments: merged }
}

/** 手動修正フラグを立てる */
export function markTranscriptEdited(transcript: TranscriptResult): TranscriptResult {
  return { ...transcript, edited: true }
}

/* ---------- シリアライズ ---------- */

export function formatTranscript(transcript: TranscriptResult): string {
  return JSON.stringify(transcript, null, 2) + '\n'
}

/**
 * transcripts/*.json のパース
 *
 * session.json と同じ方針: 壊れたファイルは投げ、黙って無視しない。
 */
export function parseTranscript(text: string): TranscriptResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `transcript json を JSON として解釈できません: ${error instanceof Error ? error.message : String(error)}`
    )
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('transcript のトップレベルがオブジェクトではありません')
  }

  const transcript = parsed as Partial<TranscriptResult>
  if (typeof transcript.version !== 'number') {
    throw new Error('transcript に version がありません')
  }
  if (transcript.version > TRANSCRIPT_VERSION) {
    throw new Error(
      `transcript の version ${transcript.version} は このアプリの対応 version ${TRANSCRIPT_VERSION} より新しいです`
    )
  }
  if (typeof transcript.id !== 'string' || transcript.id.length === 0) {
    throw new Error('transcript に id がありません')
  }
  if (typeof transcript.sessionId !== 'string' || transcript.sessionId.length === 0) {
    throw new Error('transcript に sessionId がありません')
  }
  if (!Array.isArray(transcript.segments)) {
    throw new Error('transcript に segments 配列がありません')
  }

  return transcript as TranscriptResult
}

/** transcript の整合性検証（テスト・診断用） */
export function validateTranscript(transcript: TranscriptResult): string[] {
  const problems: string[] = []

  transcript.segments.forEach((segment, index) => {
    const expectedId = transcriptSegmentId(index)
    if (segment.id !== expectedId) {
      problems.push(
        `segments[${index}].id ${segment.id} が採番規則 ${expectedId} と一致しません`
      )
    }
    if (!(segment.end >= segment.start)) {
      problems.push(
        `segments[${index}] の end ${segment.end} が start ${segment.start} より小さいです`
      )
    }
    if (index > 0 && segment.start < transcript.segments[index - 1].start) {
      problems.push(`segments[${index}] の start が前のセグメントより小さいです（順序異常）`)
    }
    if (segment.confidence != null && (segment.confidence < 0 || segment.confidence > 1)) {
      problems.push(`segments[${index}].confidence が範囲外です: ${segment.confidence}`)
    }
  })

  if (transcript.mode !== 'live' && transcript.mode !== 'post') {
    problems.push(`mode が不正です: ${String(transcript.mode)}`)
  }

  return problems
}
