/**
 * transcriptionJob - 文字起こしジョブの共有型（Phase 2）
 *
 * ライブ文字起こしは LiveTranscriptionEngine が WS セッションとして
 * 直接管理する（ジョブ化しない）。ここで扱うのは post（録音後）系:
 * サーバーは逐次1リクエストしか裁けないため、main 側の
 * TranscriptionQueue が直列実行し、状態遷移を transcription:jobUpdate
 * で push する。
 */
import type { TranscriptionResult } from './types'

export type TranscriptionJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'

/** 文字起こし対象。ファイルパス or v2 セッション（の音声ソース / live transcript の欠けチャンク） */
export type TranscriptionJobTarget =
  | { type: 'file'; filePath: string }
  | { type: 'session'; sessionId: string; sourceId?: string }
  /**
   * live transcript の欠けチャンクだけを文字起こしして既存 transcript に
   * マージする（F2）。新しい post-*.json は作らず transcriptId を更新する。
   */
  | SessionFillJobTarget

/** session-fill ジョブの対象（live transcript の欠けチャンク補完） */
export interface SessionFillJobTarget {
  type: 'session-fill'
  sessionId: string
  sourceId?: string
  transcriptId: string
}

export interface TranscriptionJob {
  id: string
  target: TranscriptionJobTarget
  /** エンジン識別子（'faster-whisper' | 'speech.cpp' 等） */
  engine: string
  model: string
  language: string
  status: TranscriptionJobStatus
  createdAt: string
  startedAt?: string
  completedAt?: string
  /** status='failed' の理由 */
  error?: string
  /** session 対象: 保存した transcripts/<id>.json の id */
  transcriptId?: string
  /** file 対象: 完了時の結果（session は transcriptId で永続化済みのため持たない） */
  result?: TranscriptionResult
}

/** transcription:enqueueJob の引数 */
export interface EnqueueTranscriptionJobRequest {
  target: TranscriptionJobTarget
  engine?: string
  model?: string
  language?: string
}
