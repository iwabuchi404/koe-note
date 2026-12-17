/**
 * postTranscription - post 文字起こし（録音後）の executor
 *
 * TranscriptionQueue から呼ばれる。対象は2種類:
 *   - file:    既存の音声ファイルを丸ごと文字起こしし、結果を job.result で返す
 *   - session: v2 セッションのチャンクを連続 PCM に復元（MT-1 通し音声）し、
 *              固定長ブロックごとに文字起こし。音声上の実値タイムスタンプ
 *              （block.startSeconds + segment.start）を持つ TranscriptResult を
 *              transcripts/post-NNN.json として保存する
 *
 * WS の足回りは whisperClient.whisperCall を再利用する。
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { TranscriptionResult } from '@shared/types'
import type { SessionFillJobTarget, TranscriptionJob } from '@shared/transcriptionJob'
import {
  appendTranscriptSegment,
  createTranscript,
  mergeTranscriptSegments,
  missingLiveChunkNumbers,
  withTranscriptStatus
} from '@shared/transcript'
import type { TranscriptResult, TranscriptSegment } from '@shared/transcript'
import { splitIntoBlocks } from '@shared/audioBlocks'
import { float32ToWav16 } from '@shared/audioFormat'
import { AppError } from '../core/errors'
import { whisperCall } from './whisperClient'
import { loadSession, loadSessionTranscript, saveSessionTranscript } from './sessionStore'
import { presentChunkNumbers } from '@shared/session'
import { writeLog } from './appLog'
import { loadContinuousAudio } from './audioContinuous'
import type { ContinuousAudio } from './audioContinuous'
import type { TranscriptionJobExecutor } from './transcriptionQueue'

export type TranscribeFileFn = (
  filePath: string,
  language: string
) => Promise<TranscriptionResult>

/**
 * 音声ファイルを丸ごと文字起こしする（transcribe_file リクエスト）
 *
 * 旧 speech:transcribe ハンドラと同じリクエスト・応答解釈。
 * キュー経由の呼び出しで直列化される前提。
 */
export function transcribeAudioFile(
  filePath: string,
  language: string
): Promise<TranscriptionResult> {
  if (!fs.existsSync(filePath)) {
    return Promise.reject(new AppError('NOT_FOUND', '音声ファイルが見つかりません'))
  }

  return whisperCall<TranscriptionResult>({
    request: {
      type: 'transcribe_file',
      file_path: filePath,
      language
    },
    timeoutMs: 120000,
    timeoutMessage: '音声認識がタイムアウトしました（120秒）',
    sendFailureMessage: '音声認識リクエストの送信に失敗しました',
    closeMessage: '音声認識サーバーとの接続が切断されました',
    mapError: (error) =>
      error.message.includes('ECONNREFUSED') || error.message.includes('connect')
        ? new AppError(
            'SERVER_UNAVAILABLE',
            '音声認識サーバーが起動していません。「サーバー起動」ボタンを押してサーバーを起動してください。'
          )
        : new AppError('UNKNOWN', `音声認識サーバーとの通信に失敗しました: ${error.message}`),
    onResponse: (response) => {
      if (response.type === 'transcription_result') {
        if (response.status === 'completed') {
          return { type: 'resolve', value: response.result as TranscriptionResult }
        }
        if (response.status === 'failed') {
          return { type: 'reject', message: response.message || '音声認識に失敗しました' }
        }
      } else if (response.type === 'error') {
        return { type: 'reject', message: response.message || 'サーバーエラーが発生しました' }
      }
      // connection / transcription_progress / 未知のタイプは無視して待ち続ける
    }
  })
}

/** 連続音声ローダの型（テスト注入用） */
export type LoadContinuousFn = (
  sessionDirPath: string,
  chunks: Array<{ file: string; audioOffsetSeconds: number; durationSeconds: number }>
) => Promise<ContinuousAudio>

export interface PostTranscriptionDeps {
  /** sessions/ のルート（resolveWithinRoot 済みの絶対パス） */
  sessionsRoot: () => string
  /** テスト用に差し替え可能（engine 振り分けをバイパスする旧来の注入） */
  transcribeFile?: TranscribeFileFn
  /**
   * engine id + model → TranscribeFileFn の振り分け（Phase 3）。
   * 未指定なら faster-whisper のみ受け付ける既定実装を使う。
   */
  transcribeFileFor?: (engine: string, model: string) => TranscribeFileFn
  /**
   * 連続音声の復元（MT-1 通し音声清書）。未指定なら実デコード。
   * テストでは合成 PCM を返す偽物を注入する。
   */
  loadContinuous?: LoadContinuousFn
}

/** TranscriptionQueue へ渡す executor を組み立てる */
export function createPostTranscriptionExecutor(
  deps: PostTranscriptionDeps
): TranscriptionJobExecutor {
  const resolveTranscriber =
    deps.transcribeFileFor ??
    ((engine: string, _model: string) => {
      if (engine !== 'faster-whisper') {
        throw new AppError('INVALID_ARGUMENT', `未対応の文字起こしエンジンです: ${engine}`)
      }
      return deps.transcribeFile ?? transcribeAudioFile
    })

  return async (job: TranscriptionJob) => {
    const transcribeFile = resolveTranscriber(job.engine, job.model)

    if (job.target.type === 'file') {
      writeLog(`post文字起こし: file ${job.target.filePath}（engine=${job.engine}）`)
      const result = await transcribeFile(job.target.filePath, job.language)
      writeLog(`post文字起こし完了: file セグメント数 ${result.segments.length}`)
      return { result }
    }

    const rootDir = deps.sessionsRoot()

    if (job.target.type === 'session-fill') {
      return await fillMissingChunks(rootDir, job.target, job, transcribeFile)
    }

    const { sessionId, sourceId } = job.target
    const session = loadSession(rootDir, sessionId)
    const source = sourceId
      ? session.sources.find((s) => s.id === sourceId)
      : session.sources[0]
    if (!source) {
      throw new AppError('NOT_FOUND', `セッション ${sessionId} に音声ソースがありません`)
    }
    if (source.audio.chunks.length === 0) {
      throw new AppError('NOT_FOUND', `セッション ${sessionId} のソース ${source.id} にチャンクがありません`)
    }

    const outcome = await transcribeSessionSource(
      rootDir,
      path.join(rootDir, sessionId),
      session,
      source.id,
      source.audio.chunks,
      job,
      transcribeFile,
      deps.loadContinuous ?? loadContinuousAudio
    )

    saveSessionTranscript(rootDir, sessionId, outcome.transcript)
    if (outcome.error) {
      writeLog(
        `post文字起こし失敗: session ${sessionId} → ${outcome.transcript.id} ${outcome.error}` +
          `（部分結果 ${outcome.transcript.segments.length} セグメントは保存済み）`
      )
      throw new AppError('UNKNOWN', outcome.error)
    }

    writeLog(
      `post文字起こし完了: session ${sessionId} → ${outcome.transcript.id}` +
        ` セグメント数 ${outcome.transcript.segments.length}`
    )
    return { transcriptId: outcome.transcript.id }
  }
}

/** post-NNN 形式の transcript ID を採番する（既存の post-* 参照数 + 1） */
function nextPostTranscriptId(session: { transcripts: Array<{ id: string }> }): string {
  const count = session.transcripts.filter((t) => t.id.startsWith('post-')).length
  return `post-${String(count + 1).padStart(3, '0')}`
}

interface SessionSourceOutcome {
  transcript: TranscriptResult
  /** 失敗時の理由（transcript.status は 'failed'。部分結果は残す） */
  error?: string
}

/**
 * セッションの1ソースを通し音声で文字起こしする（MT-1）
 *
 * チャンクを連続 PCM に復元 → 固定長ブロックに分割 → ブロックごとに
 * 一時 WAV を書き出して transcribe_file に流す。3秒チャンク個別認識と違い
 * whisper の内部窓（30秒）いっぱいの文脈で認識できる。
 * 各セグメントのタイムスタンプはブロック先頭オフセットを足した実値
 * （ライブと同じ座標系）。ブロック完了ごとに部分保存し、
 * 途中失敗は部分結果を failed として返す。
 */
async function transcribeSessionSource(
  rootDir: string,
  sessionDirPath: string,
  session: { id: string; transcripts: Array<{ id: string }> },
  sourceId: string,
  chunks: Array<{ file: string; audioOffsetSeconds: number; durationSeconds: number }>,
  job: TranscriptionJob,
  transcribeFile: TranscribeFileFn,
  loadContinuous: LoadContinuousFn
): Promise<SessionSourceOutcome> {
  let transcript = createTranscript({
    id: nextPostTranscriptId(session),
    sessionId: session.id,
    mode: 'post',
    engine: job.engine,
    model: job.model,
    sourceId,
    language: job.language
  })

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-post-'))
  try {
    const continuous = await loadContinuous(sessionDirPath, chunks)
    // SD-4: 録音チャンクの境界（無音切り導入後は無音位置）を優先切断候補として渡す。
    // 先頭チャンクの 0 は境界として意味を持たないので除外する
    const preferredBoundaries = chunks.map((c) => c.audioOffsetSeconds).filter((t) => t > 0)
    const blocks = splitIntoBlocks(continuous.samples, continuous.sampleRate, undefined, preferredBoundaries)
    writeLog(
      `post文字起こし: session ${session.id}/${sourceId} 連続音声 ` +
        `${(continuous.samples.length / continuous.sampleRate).toFixed(1)}秒 → ${blocks.length} ブロック`
    )

    for (const [index, block] of blocks.entries()) {
      const blockPath = path.join(tmpDir, `block_${String(index).padStart(3, '0')}.wav`)
      fs.writeFileSync(blockPath, Buffer.from(float32ToWav16(block.samples, continuous.sampleRate)))
      const result = await transcribeFile(blockPath, job.language)
      for (const segment of result.segments) {
        transcript = appendTranscriptSegment(transcript, {
          start: block.startSeconds + segment.start,
          end: block.startSeconds + segment.end,
          text: segment.text
        })
      }
      // ブロックごとに部分保存（途中でアプリが落ちてもここまでの結果は残る）
      saveSessionTranscript(rootDir, session.id, transcript)
    }
    return { transcript: withTranscriptStatus(transcript, 'completed') }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      transcript: withTranscriptStatus(transcript, 'failed'),
      error: `通し音声の文字起こしに失敗しました: ${message}`
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

/**
 * session-fill: live transcript の欠けチャンクだけを文字起こししてマージする
 *
 * 新しい post-*.json は作らず、対象 transcript（通常 live-*）を
 * その場で更新する。チャンクは1始まりの chunkNumber と
 * source.audio.chunks の配列（0始まり）で対応する。
 * 途中で失敗した場合は、それまでに埋まった分を保存してから投げる
 * （部分補完を残し、残りはリトライできる）。
 */
async function fillMissingChunks(
  rootDir: string,
  target: SessionFillJobTarget,
  job: TranscriptionJob,
  transcribeFile: TranscribeFileFn
): Promise<{ transcriptId: string }> {
  const { sessionId, transcriptId } = target
  const session = loadSession(rootDir, sessionId)
  const transcript = loadSessionTranscript(rootDir, sessionId, transcriptId)

  const sourceId = target.sourceId ?? transcript.sourceId
  const source = session.sources.find((s) => s.id === sourceId)
  if (!source) {
    throw new AppError('NOT_FOUND', `セッション ${sessionId} にソース ${sourceId} がありません`)
  }

  // 欠け判定とチャンク参照は送信側番号（chunkNumber）で行う。
  // 保存失敗で配列位置と番号がずれていると、位置+1 で引くと
  // 別チャンクを誤った番号で文字起こししてしまう
  const present = presentChunkNumbers(source.audio.chunks)
  const missing = missingLiveChunkNumbers(present, transcript.segments)
  if (missing.length === 0) {
    writeLog(`session-fill: ${sessionId}/${transcriptId} に欠けチャンクはありません`)
    return { transcriptId }
  }
  writeLog(`session-fill: ${sessionId}/${transcriptId} の欠けチャンク ${missing.length} 件を補完`)

  const sessionDirPath = path.join(rootDir, sessionId)
  const additions: Array<Omit<TranscriptSegment, 'id'>> = []
  try {
    for (const chunkNumber of missing) {
      const chunk = source.audio.chunks.find(
        (c, i) => (c.chunkNumber ?? i + 1) === chunkNumber
      )
      if (!chunk) continue
      const chunkPath = path.join(sessionDirPath, chunk.file)
      const result = await transcribeFile(chunkPath, job.language)
      for (const segment of result.segments) {
        additions.push({
          chunkNumber,
          start: chunk.audioOffsetSeconds + segment.start,
          end: chunk.audioOffsetSeconds + segment.end,
          text: segment.text
        })
      }
    }
  } catch (error) {
    // ここまでに埋まった分は保存して残してから失敗として返す
    if (additions.length > 0) {
      saveSessionTranscript(rootDir, sessionId, mergeTranscriptSegments(transcript, additions))
      writeLog(`session-fill: ${sessionId}/${transcriptId} を途中まで補完（${additions.length} セグメント）`)
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new AppError('UNKNOWN', `欠けチャンクの文字起こしに失敗しました: ${message}`)
  }

  const merged = mergeTranscriptSegments(transcript, additions)
  saveSessionTranscript(rootDir, sessionId, merged)
  writeLog(
    `session-fill完了: ${sessionId}/${transcriptId} ` +
      `追加 ${additions.length} セグメント（合計 ${merged.segments.length}）`
  )
  return { transcriptId }
}
