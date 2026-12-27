/**
 * diarization - 話者分離結果スキーマ（diarization/dia-NNN.json の SSOT）
 *
 * ASR 結果（transcripts/）とは別ファイルに保存する。ASR をやり直しても
 * 話者分離の結果は残り、話者分離だけをやり直すこともできる
 * （doc/speaker-diarization-plan.md §3.2）。
 *
 * - タイムスタンプはセッション開始からの相対秒（transcript と同じ座標系）
 * - speaker はモデルが返す 0 始まりの番号（そのソース内で話し始めた順）
 * - session.ts / transcript.ts と同じく純粋関数のみ（fs・Electron に触れない）
 */

export const DIARIZATION_VERSION = 1

/** セッション内の配置ディレクトリ名 */
export const DIARIZATION_DIR = 'diarization'

/** 既定の話者分離モデル（speech.cpp カタログの diarization タスク） */
export const DEFAULT_DIARIZATION_MODEL = 'nemotron-3-diarization'

export type DiarizationStatus = 'completed' | 'failed'

export interface DiarizationSegment {
  /** セッション開始からの開始位置（秒） */
  start: number
  /** セッション開始からの終了位置（秒） */
  end: number
  /** モデルの話者番号（0 始まり、ソース内で話し始めた順） */
  speaker: number
}

export interface DiarizationResult {
  version: number
  /** 'dia-001' 形式の ID（session.json の diarizations[].id と一致） */
  id: string
  sessionId: string
  /** 対象音声ソース */
  sourceId: string
  model: string
  status: DiarizationStatus
  createdAt: string
  segments: DiarizationSegment[]
  /** status='failed' の理由 */
  error?: string
}

/** session.json 側のインデックス（diarizations[] の要素） */
export interface SessionDiarizationRef {
  id: string
  /** session 相対パス（例: diarization/dia-001.json） */
  file: string
  sourceId: string
  model: string
  status: DiarizationStatus
  createdAt: string
  /** 検出された話者数（表示・判定用の派生値だが一覧で使うため保持） */
  speakerCount: number
  error?: string
}

/* ---------- ID・ファイル名 ---------- */

/** diarization 参照からファイルパスを作る（例: diarization/dia-001.json） */
export function diarizationFilePath(diarizationId: string): string {
  return `${DIARIZATION_DIR}/${diarizationId}.json`
}

/**
 * 次の diarization ID を採番する（dia-001, dia-002, …）
 *
 * 既存参照の番号の最大値 + 1 を使う。件数 + 1 だと、参照が欠けた
 * session で既存 ID と衝突しうるため。
 */
export function nextDiarizationId(session: {
  diarizations?: SessionDiarizationRef[]
}): string {
  let max = 0
  for (const ref of session.diarizations ?? []) {
    const match = ref.id.match(/^dia-(\d+)$/)
    if (match) {
      max = Math.max(max, Number(match[1]))
    }
  }
  return `dia-${String(max + 1).padStart(3, '0')}`
}

/* ---------- 解析対象ソースの選択 ---------- */

/**
 * 話者分離を実行するソース ID 一覧を返す（§3.1）
 *
 * - enabled=false・チャンク 0 のソースは除外
 * - microphone + desktop の「両方」録音では desktop のみ
 *   （マイクは「自分」固定のため解析しない）
 * - desktop が無ければ eligible なソースをすべて対象にする
 */
export function diarizationTargetSourceIds(
  sources: Array<{
    id: string
    kind: string
    enabled: boolean
    audio: { chunks: unknown[] }
  }>
): string[] {
  const eligible = sources.filter((s) => s.enabled && s.audio.chunks.length > 0)
  const desktops = eligible.filter((s) => s.kind === 'desktop')
  if (desktops.length > 0) {
    return desktops.map((s) => s.id)
  }
  return eligible.map((s) => s.id)
}

/* ---------- CLI 出力のパース ---------- */

/**
 * `speech diarize --format json` の stdout をパースする
 *
 * 出力はファイルごとに 1 行の JSON（{"file": ..., "segments": [...]}）。
 * 複数行ある場合は segments 配列を持つ最初の有効な行を使う
 * （ロード時のログ等が混ざってもよいように）。
 * 数値でない値・end <= start の区間は捨て、start 昇順に正規化する。
 * 有効な行が 1 つも無ければ例外。
 */
export function parseSpeechDiarizeJson(stdout: string): DiarizationSegment[] {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      Array.isArray((parsed as { segments?: unknown }).segments)
    ) {
      const segments = (parsed as { segments: unknown[] }).segments
        .map((raw): DiarizationSegment | null => {
          if (typeof raw !== 'object' || raw === null) {
            return null
          }
          const segment = raw as Partial<DiarizationSegment>
          if (
            typeof segment.start !== 'number' ||
            typeof segment.end !== 'number' ||
            typeof segment.speaker !== 'number' ||
            !Number.isFinite(segment.start) ||
            !Number.isFinite(segment.end) ||
            !(segment.end > segment.start)
          ) {
            return null
          }
          return { start: segment.start, end: segment.end, speaker: segment.speaker }
        })
        .filter((s): s is DiarizationSegment => s !== null)
      return segments.sort((a, b) => a.start - b.start)
    }
  }
  throw new Error('speech diarize の出力に有効な JSON 行がありません')
}

/* ---------- 参照の選択 ---------- */

/**
 * ソースごとの最新の話者分離参照を返す
 *
 * status='completed' の中で createdAt が最新のものをソースごとに 1 つ選ぶ。
 * failed は表示に使わない（再実行で新しい ID が発行される運用）。
 */
export function latestDiarizationBySource(
  refs: SessionDiarizationRef[]
): Map<string, SessionDiarizationRef> {
  const latest = new Map<string, SessionDiarizationRef>()
  for (const ref of refs) {
    if (ref.status !== 'completed') {
      continue
    }
    const current = latest.get(ref.sourceId)
    if (!current || ref.createdAt > current.createdAt) {
      latest.set(ref.sourceId, ref)
    }
  }
  return latest
}

/* ---------- シリアライズ ---------- */

export function formatDiarization(result: DiarizationResult): string {
  return JSON.stringify(result, null, 2) + '\n'
}

/**
 * diarization/*.json のパース
 *
 * session.json / transcript と同じ方針: 壊れたファイルは投げ、黙って無視しない。
 */
export function parseDiarization(text: string): DiarizationResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(
      `diarization json を JSON として解釈できません: ${error instanceof Error ? error.message : String(error)}`
    )
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('diarization のトップレベルがオブジェクトではありません')
  }

  const result = parsed as Partial<DiarizationResult>
  if (typeof result.version !== 'number') {
    throw new Error('diarization に version がありません')
  }
  if (result.version > DIARIZATION_VERSION) {
    throw new Error(
      `diarization の version ${result.version} は このアプリの対応 version ${DIARIZATION_VERSION} より新しいです`
    )
  }
  if (typeof result.id !== 'string' || result.id.length === 0) {
    throw new Error('diarization に id がありません')
  }
  if (typeof result.sessionId !== 'string' || result.sessionId.length === 0) {
    throw new Error('diarization に sessionId がありません')
  }
  if (!Array.isArray(result.segments)) {
    throw new Error('diarization に segments 配列がありません')
  }

  return result as DiarizationResult
}

/** diarization の整合性検証（テスト・診断用） */
export function validateDiarization(result: DiarizationResult): string[] {
  const problems: string[] = []

  result.segments.forEach((segment, index) => {
    if (!(segment.end > segment.start)) {
      problems.push(
        `segments[${index}] の end ${segment.end} が start ${segment.start} 以下です`
      )
    }
    if (!Number.isInteger(segment.speaker) || segment.speaker < 0) {
      problems.push(`segments[${index}].speaker が不正です: ${segment.speaker}`)
    }
    if (index > 0 && segment.start < result.segments[index - 1].start) {
      problems.push(`segments[${index}] の start が前のセグメントより小さいです（順序異常）`)
    }
  })

  if (result.status !== 'completed' && result.status !== 'failed') {
    problems.push(`status が不正です: ${String(result.status)}`)
  }
  if (result.status === 'failed' && !result.error) {
    problems.push('status が failed ですが error がありません')
  }

  return problems
}
