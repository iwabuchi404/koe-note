/**
 * sessionStore - sessions/<session-id>/ 以下の fs 永続化
 *
 * Electron 非依存（rootDir と fs のみ）。テストでは tmp ディレクトリを渡す。
 * IPC 層は workspaceRoot()/sessions を rootDir として渡す。
 *
 * 書き込みの不変条件（doc/v2-phase0-design.md §6）:
 *   - チャンクファイル → session.json の順で書く
 *   - session.json / transcript の JSON は tmp 書き込み→rename で原子化する
 *   - sessionId / transcriptId はファイル名安全文字のみ（パストラバーサル防止）
 */

import fs from 'fs'
import path from 'path'
import {
  addDiarizationRef,
  addTranscriptRef,
  appendChunkToSource,
  createSession,
  formatSession,
  mergeSessionMeta,
  parseSession,
  PERMANENT_SAVE_ERROR_PREFIX,
  transcriptFilePath,
  updateTranscriptRef,
  withRecordingEnded,
  withSessionState,
  type CreateSessionParams,
  type Session,
  type SessionTranscriptRef
} from '@shared/session'
import {
  formatTranscript,
  parseTranscript,
  type TranscriptResult
} from '@shared/transcript'
import {
  diarizationFilePath,
  formatDiarization,
  parseDiarization,
  type DiarizationResult,
  type SessionDiarizationRef
} from '@shared/diarization'
import type { SessionAppendChunkRequest, SessionUpdateRequest } from '@shared/ipcContract'
import { mergeWavParts } from '@shared/audioFormat'

/** ID に許す文字（sessionId・transcriptId・sourceId の検証に使う） */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

function assertSafeId(value: string, what: string): void {
  if (!SAFE_ID.test(value)) {
    throw new Error(`${what} が不正です: ${value}`)
  }
}

/** JSON を一時ファイル経由で原子的に書き込む */
function writeJsonAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, filePath)
}

function sessionDir(rootDir: string, sessionId: string): string {
  assertSafeId(sessionId, 'sessionId')
  return path.join(rootDir, sessionId)
}

function sessionFilePath(rootDir: string, sessionId: string): string {
  return path.join(sessionDir(rootDir, sessionId), 'session.json')
}

/** session.json をそのまま読む（正規化なし。書き込み系の内部処理から使う） */
function loadSessionRaw(rootDir: string, sessionId: string): Session {
  const filePath = sessionFilePath(rootDir, sessionId)
  if (!fs.existsSync(filePath)) {
    throw new Error(`セッションが見つかりません: ${sessionId}`)
  }
  return parseSession(fs.readFileSync(filePath, 'utf8'))
}

/**
 * session.json を読む。存在しない/壊れているものは投げる
 *
 * 読み出し側には 'recording'/'finalizing' のまま残った session を
 * 'interrupted' として見せる（書き戻さない・読み時正規化）。
 * 書き込み系は loadSessionRaw を使うこと（正規化した state を
 * 書き戻すと録音中のセッションが interrupted に汚染される）。
 */
export function loadSession(rootDir: string, sessionId: string): Session {
  return normalizeInterrupted(loadSessionRaw(rootDir, sessionId))
}

/**
 * クラッシュ復旧: 前回プロセスが 'recording'/'finalizing' のまま終了した
 * セッションは 'interrupted' として読み出す（書き戻さない・読み時正規化）。
 *
 * 進行中の録音は同一プロセス内で完結するため、main 側から見て
 * recording 状態の session.json は「前プロセスの残骸」と判断できる。
 */
function normalizeInterrupted(session: Session): Session {
  if (session.state === 'recording' || session.state === 'finalizing') {
    return { ...session, state: 'interrupted' }
  }
  return session
}

/**
 * セッションを作成する（ディレクトリ + session.json）
 *
 * id 指定時にディレクトリが既に存在すればエラー（上書きしない）。
 */
export function createSessionOnDisk(rootDir: string, meta: CreateSessionParams): Session {
  const session = createSession(meta)
  assertSafeId(session.id, 'sessionId')

  const dir = sessionDir(rootDir, session.id)
  if (fs.existsSync(dir)) {
    throw new Error(`セッション ${session.id} は既に存在します`)
  }
  fs.mkdirSync(dir, { recursive: true })

  try {
    writeJsonAtomic(sessionFilePath(rootDir, session.id), formatSession(session))
  } catch (error) {
    // session.json のない空のセッションを残さない。
    // ディレクトリはこの呼び出しで作成したものなので、中身は
    // 自分の書きかけ（tmp ファイル）だけであり既存データは含まない
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 後始末の失敗は元のエラーを隠さない
    }
    throw error
  }
  return session
}

/**
 * 次のチャンクファイル番号を返す
 *
 * manifest の件数ではなく「manifest 件数・ディスク上の最大番号 + 1」の
 * 大きい方を採用する。音声書き込み成功→session.json 更新失敗の場合、
 * ディスクに原本だけが残り manifest に載らないため、件数ベースだと
 * 次回のチャンクがその原本を上書きしてしまう。
 */
function nextChunkFileIndex(sessionDirPath: string, source: Session['sources'][number]): number {
  const dir = path.join(sessionDirPath, source.audio.dir)
  let maxOnDisk = -1
  try {
    for (const name of fs.readdirSync(dir)) {
      const match = name.match(/^chunk_(\d+)\./)
      if (match) {
        maxOnDisk = Math.max(maxOnDisk, Number(match[1]))
      }
    }
  } catch {
    // ディレクトリがまだ無ければ manifest 件数だけで決める
  }
  return Math.max(source.audio.chunks.length, maxOnDisk + 1)
}

/** chunk ファイルを tmp→rename で原子的に書く（既存の原子書き込みと同じ手順） */
const writeChunkFile = (chunkPath: string, data: Buffer): void => {
  const chunkDir = path.dirname(chunkPath)
  if (!fs.existsSync(chunkDir)) {
    fs.mkdirSync(chunkDir, { recursive: true })
  }
  const tmp = `${chunkPath}.tmp`
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, chunkPath)
}

/** manifest に登録された session 相対パス（POSIX 区切り）をファイルシステムのパスに変換する */
const chunkPathForExisting = (sessionDirPath: string, sessionRelativeFile: string): string =>
  path.join(sessionDirPath, sessionRelativeFile)

/**
 * チャンクを保存し session.json を更新する
 *
 * 書き込み順: chunk ファイル（tmp→rename）→ session.json 更新。
 * session.json 更新に失敗してもチャンクファイルは原本として残る。
 */
export function appendSessionChunk(
  rootDir: string,
  req: SessionAppendChunkRequest
): { file: string; session: Session } {
  const session = loadSessionRaw(rootDir, req.sessionId)
  assertSafeId(req.sourceId, 'sourceId')

  const source = session.sources.find((s) => s.id === req.sourceId)
  if (!source) {
    throw new Error(`セッション ${req.sessionId} にソース ${req.sourceId} がありません`)
  }

  // 冪等性: 保存対象は (sessionId, sourceId, chunkNumber) で一意に識別する。
  // 同一判定は実際のバイト列で行う（A1/A2: サイズ一致だけで成功扱いしない）。
  // 内容の不一致は再試行しても変わらない恒久エラーなので接頭辞を付ける
  const permanent = (message: string): Error =>
    new Error(`${PERMANENT_SAVE_ERROR_PREFIX}: ${message}`)

  // chunkNumber が渡される場合はファイル名もその番号から決める:
  // 異なる chunkNumber が同じ原本ファイルを参照することはなく、
  // rename 成功後に manifest 更新だけ失敗した場合の再送も
  // 同じ名前を参照するため冪等に回復できる。
  // chunkNumber の無い旧クライアントのために従来の採番も残す
  const chunkIndex =
    req.chunkNumber !== undefined
      ? req.chunkNumber - 1
      : nextChunkFileIndex(sessionDir(rootDir, req.sessionId), source)
  if (req.chunkNumber !== undefined && chunkIndex < 0) {
    throw permanent(`不正な chunkNumber です: ${req.chunkNumber}`)
  }
  const fileName = `chunk_${String(chunkIndex).padStart(3, '0')}.${source.audio.format}`
  const chunkPath = path.join(sessionDir(rootDir, req.sessionId), source.audio.dir, fileName)
  const dataBuffer = Buffer.from(req.data)

  // 原本ファイルの書き込みが必要かどうか。
  // 既に同一内容の原本がある場合は再書き込みを避ける
  let needWrite = true

  if (req.chunkNumber !== undefined) {
    const existing = source.audio.chunks.find((c) => c.chunkNumber === req.chunkNumber)
    if (existing) {
      // manifest 登録済み: 登録された file を参照する
      const registeredPath = path.join(sessionDir(rootDir, req.sessionId), existing.file)
      const sameTiming =
        existing.audioOffsetSeconds === req.audioOffsetSeconds &&
        existing.durationSeconds === req.durationSeconds
      if (fs.existsSync(registeredPath)) {
        const onDisk = fs.readFileSync(registeredPath)
        if (onDisk.equals(dataBuffer) && sameTiming) {
          // 同一内容の再送（IPC 応答失敗後の再試行など）: 成功 no-op
          return { file: existing.file, session }
        }
        throw permanent(
          `セッション ${req.sessionId} [${req.sourceId}] チャンク#${req.chunkNumber} は` +
            '既に異なる内容で保存されています'
        )
      }
      // manifest 登録済みで原本が無い: 安全に復旧できる場合のみ復旧する。
      // メタデータが完全一致する再送は、キューに保持されていた同一 blob の
      // 再送であり復旧して安全と判断できる。一致しない場合はデータを
      // 推測で置けないため明示的エラーにする
      if (sameTiming && existing.bytes === dataBuffer.length) {
        writeChunkFile(chunkPathForExisting(sessionDir(rootDir, req.sessionId), existing.file), dataBuffer)
        return { file: existing.file, session }
      }
      throw permanent(
        `セッション ${req.sessionId} [${req.sourceId}] チャンク#${req.chunkNumber} の` +
          '原本ファイルが失われており、再送データと manifest の記録が一致しません'
      )
    }
    // manifest 未登録で原本ファイルが既にある場合:
    // 同一内容なら原本を再利用して manifest のみ更新する
    // （rename 成功後に manifest 更新だけ失敗した状態からの復旧）。
    // 異なる内容なら別の録音のデータかもしれず、黙って上書きしない
    if (fs.existsSync(chunkPath)) {
      const onDisk = fs.readFileSync(chunkPath)
      if (onDisk.equals(dataBuffer)) {
        needWrite = false
      } else {
        throw permanent(
          `セッション ${req.sessionId} [${req.sourceId}] チャンク#${req.chunkNumber} の保存先に` +
            'manifest 未登録の異なる原本ファイルがあります。上書きせず中止しました'
        )
      }
    }
  }

  // 1) チャンクファイルを書く（不変ファイル。tmp→rename）。
  //    通常の新規保存で不要な原本読み込みは行わず、
  //    同一内容の原本が既にある場合は再書き込みも避ける
  if (needWrite) {
    writeChunkFile(chunkPath, dataBuffer)
  }

  // 2) session.json を更新
  //    録音側の chunkNumber が渡されていれば永続化する
  //    （保存失敗で配列位置と送信番号がずれても対応付けを失わないため）
  const next = appendChunkToSource(
    session,
    req.sourceId,
    {
      bytes: req.data.length,
      audioOffsetSeconds: req.audioOffsetSeconds,
      durationSeconds: req.durationSeconds,
      recordedAt: req.recordedAt,
      chunkNumber: req.chunkNumber ?? source.audio.chunks.length + 1
    },
    chunkIndex
  )
  writeJsonAtomic(sessionFilePath(rootDir, req.sessionId), formatSession(next))

  // session 相対パスはスキーマどおり POSIX 区切りで返す
  return { file: `${source.audio.dir}/${fileName}`, session: next }
}

/** 録音状態・transcript 参照の部分更新 */
export function updateSession(
  rootDir: string,
  sessionId: string,
  patch: SessionUpdateRequest
): Session {
  let session = loadSessionRaw(rootDir, sessionId)

  if (patch.state) {
    session = withSessionState(session, patch.state)
  }
  if (patch.endedAt !== undefined || patch.durationSeconds !== undefined) {
    session = withRecordingEnded(
      session,
      patch.endedAt ?? session.recording.endedAt ?? new Date().toISOString(),
      patch.durationSeconds
    )
  }
  if (patch.transcriptRef) {
    session = updateTranscriptRef(session, patch.transcriptRef.id, {
      status: patch.transcriptRef.status,
      error: patch.transcriptRef.error
    })
  }
  if (patch.meta) {
    // title/memo/marks を既存 meta にマージする（他の任意キーは保持）
    session = mergeSessionMeta(session, patch.meta)
  }

  writeJsonAtomic(sessionFilePath(rootDir, sessionId), formatSession(session))
  return session
}

/**
 * 文字起こし結果を保存する
 *
 * transcripts/<id>.json を書き、session.json の transcripts[] に
 * 参照を upsert する（無ければ追加、あれば status/error を更新）。
 */
export function saveSessionTranscript(
  rootDir: string,
  sessionId: string,
  transcript: TranscriptResult
): Session {
  if (transcript.sessionId !== sessionId) {
    throw new Error(
      `transcript の sessionId ${transcript.sessionId} と対象セッション ${sessionId} が一致しません`
    )
  }
  assertSafeId(transcript.id, 'transcriptId')

  // 1) 結果ファイルを書く
  const dir = sessionDir(rootDir, sessionId)
  const filePath = path.join(dir, transcriptFilePath(transcript.id))
  writeJsonAtomic(filePath, formatTranscript(transcript))

  // 2) session.json の参照を upsert
  let session = loadSessionRaw(rootDir, sessionId)
  const existing = session.transcripts.find((t) => t.id === transcript.id)
  if (existing) {
    session = updateTranscriptRef(session, transcript.id, {
      status: transcript.status
    })
  } else {
    const ref: Omit<SessionTranscriptRef, 'file'> = {
      id: transcript.id,
      mode: transcript.mode,
      engine: transcript.engine,
      model: transcript.model,
      sourceId: transcript.sourceId,
      language: transcript.language,
      status: transcript.status,
      createdAt: transcript.createdAt
    }
    session = addTranscriptRef(session, ref)
  }

  writeJsonAtomic(sessionFilePath(rootDir, sessionId), formatSession(session))
  return session
}

/** transcripts/<id>.json を読む */
export function loadSessionTranscript(
  rootDir: string,
  sessionId: string,
  transcriptId: string
): TranscriptResult {
  assertSafeId(transcriptId, 'transcriptId')
  const filePath = path.join(sessionDir(rootDir, sessionId), transcriptFilePath(transcriptId))
  if (!fs.existsSync(filePath)) {
    throw new Error(`transcript が見つかりません: ${sessionId}/${transcriptId}`)
  }
  return parseTranscript(fs.readFileSync(filePath, 'utf8'))
}

/**
 * 話者分離結果を保存する
 *
 * diarization/<id>.json を書き、session.json の diarizations[] に
 * 参照を upsert する（saveSessionTranscript と同じ流儀）。
 * speakerCount は segments から導出して参照に保持する。
 */
export function saveSessionDiarization(
  rootDir: string,
  sessionId: string,
  result: DiarizationResult
): Session {
  if (result.sessionId !== sessionId) {
    throw new Error(
      `diarization の sessionId ${result.sessionId} と対象セッション ${sessionId} が一致しません`
    )
  }
  assertSafeId(result.id, 'diarizationId')

  // 1) 結果ファイルを書く
  const dir = sessionDir(rootDir, sessionId)
  const filePath = path.join(dir, diarizationFilePath(result.id))
  writeJsonAtomic(filePath, formatDiarization(result))

  // 2) session.json の参照を upsert
  const speakerCount = new Set(result.segments.map((s) => s.speaker)).size
  const refBase: Omit<SessionDiarizationRef, 'file'> = {
    id: result.id,
    sourceId: result.sourceId,
    model: result.model,
    status: result.status,
    createdAt: result.createdAt,
    speakerCount,
    ...(result.error ? { error: result.error } : {})
  }

  let session = loadSessionRaw(rootDir, sessionId)
  const existing = (session.diarizations ?? []).find((d) => d.id === result.id)
  if (existing) {
    session = {
      ...session,
      diarizations: (session.diarizations ?? []).map((d) =>
        d.id === result.id ? { ...refBase, file: diarizationFilePath(result.id) } : d
      )
    }
  } else {
    session = addDiarizationRef(session, refBase)
  }

  writeJsonAtomic(sessionFilePath(rootDir, sessionId), formatSession(session))
  return session
}

/** diarization/<id>.json を読む */
export function loadSessionDiarization(
  rootDir: string,
  sessionId: string,
  diarizationId: string
): DiarizationResult {
  assertSafeId(diarizationId, 'diarizationId')
  const filePath = path.join(sessionDir(rootDir, sessionId), diarizationFilePath(diarizationId))
  if (!fs.existsSync(filePath)) {
    throw new Error(`diarization が見つかりません: ${sessionId}/${diarizationId}`)
  }
  return parseDiarization(fs.readFileSync(filePath, 'utf8'))
}

/**
 * セッションの音声を結合して返す（再生用）
 *
 * mp3 チャンクはフレーム連結で有効なのでそのまま結合する。
 * wav チャンクは各ファイルの 44byte RIFF ヘッダを除いた PCM 部分を
 * 連結し、先頭ヘッダのサイズを書き換える（自前の writer は
 * 常に 44byte ヘッダなのでその前提でよい）。
 *
 * sessionDirPath は sessions/<session-id>/ の絶対パス。
 */
export function readSessionAudio(
  sessionDirPath: string,
  sourceId?: string
): { data: Buffer; mimeType: string } {
  const sessionFile = path.join(sessionDirPath, 'session.json')
  if (!fs.existsSync(sessionFile)) {
    throw new Error(`セッションが見つかりません: ${sessionDirPath}`)
  }
  const session = parseSession(fs.readFileSync(sessionFile, 'utf8'))

  const source = sourceId
    ? session.sources.find((s) => s.id === sourceId)
    : session.sources.find((s) => s.enabled) ?? session.sources[0]
  if (!source) {
    throw new Error(`セッション ${session.id} に音声ソース${sourceId ? ` ${sourceId}` : ''}がありません`)
  }
  if (source.audio.chunks.length === 0) {
    throw new Error(`セッション ${session.id} に音声チャンクがありません`)
  }

  const chunks = source.audio.chunks.map((chunk) =>
    fs.readFileSync(path.join(sessionDirPath, chunk.file))
  )

  if (source.audio.format === 'wav') {
    return { data: mergeWavChunks(chunks), mimeType: 'audio/wav' }
  }
  return { data: Buffer.concat(chunks), mimeType: 'audio/mpeg' }
}

/**
 * セッション音声を結合してファイルに書き出す（F3: MP3/WAV 再構成）
 *
 * destPath はユーザーの保存ダイアログが選んだ任意の場所を想定する
 * （workspace ルート外を許可するのは「書き出し」の目的そのもの）。
 * tmp→rename の原子書き込みで中途半端なファイルを残さない。
 *
 * 戻り値は書き込んだバイト数。
 */
export function exportSessionAudio(
  sessionDirPath: string,
  destPath: string,
  sourceId?: string
): number {
  const { data } = readSessionAudio(sessionDirPath, sourceId)
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const tmp = `${destPath}.tmp`
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, destPath)
  return data.length
}

/** WAV チャンクの PCM 部分を連結し、先頭ヘッダを書き換えて返す */
function mergeWavChunks(chunks: Buffer[]): Buffer {
  // 実体は shared の mergeWavParts（renderer の全チャンク結合と同じ実装）
  return Buffer.from(mergeWavParts(chunks))
}

/**
 * セッション一覧を返す（session.json を持つディレクトリのみ）
 *
 * 壊れた session.json はスキップしてログに残さない（呼び出し側が
 * 個別に load して診断する）。大量セッションでの一覧性能は
 * 後続フェーズで要再検討（計画§6.4 のメタデータ管理）。
 */
export function listSessions(rootDir: string): Session[] {
  if (!fs.existsSync(rootDir)) {
    return []
  }

  const sessions: Session[] = []
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const filePath = path.join(rootDir, entry.name, 'session.json')
    if (!fs.existsSync(filePath)) {
      continue
    }
    try {
      const session = parseSession(fs.readFileSync(filePath, 'utf8'))
      sessions.push(normalizeInterrupted(session))
    } catch {
      // 壊れた session.json は一覧から外す
    }
  }

  // 新しい順（id は日時ソート可能）
  sessions.sort((a, b) => b.id.localeCompare(a.id))
  return sessions
}

/**
 * セッションをディレクトリごと削除する
 *
 * assertSafeId で sessions/ 直下の1段に限定し、rootDir 外への脱出を防ぐ。
 */
export function deleteSession(rootDir: string, sessionId: string): void {
  assertSafeId(sessionId, 'sessionId')
  const dir = sessionDir(rootDir, sessionId)
  if (!fs.existsSync(path.join(dir, 'session.json'))) {
    throw new Error(`セッションが見つかりません: ${sessionId}`)
  }
  fs.rmSync(dir, { recursive: true })
}
