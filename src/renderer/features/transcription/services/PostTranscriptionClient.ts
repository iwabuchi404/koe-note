/**
 * PostTranscriptionClient - post 文字起こしキューの renderer 側クライアント
 *
 * main の TranscriptionQueue（transcription:enqueueJob）にジョブを登録し、
 * transcription:jobUpdate の push で完了を待つ。
 * file 対象は完了ジョブの result に結果が載る。
 * session 対象は transcriptId が返り、実体は sessions:loadTranscript で読む。
 */
import type { TranscriptionJob } from '@shared/transcriptionJob'
import type { TranscriptionResult } from '@shared/types'

const TERMINAL_STATES: ReadonlySet<TranscriptionJob['status']> = new Set([
  'completed',
  'failed',
  'cancelled'
])

/** 音声ファイルをキュー経由で文字起こしし、結果を待つ */
export async function transcribeFileAndWait(
  filePath: string,
  language: string = 'ja'
): Promise<TranscriptionResult> {
  const job = await window.electronAPI.transcriptionEnqueueJob({
    target: { type: 'file', filePath },
    language
  })
  const completed = await waitForJobCompletion(job.id)
  if (!completed.result) {
    throw new Error('文字起こし結果が返されませんでした')
  }
  return completed.result
}

/** セッションの post 文字起こしをキューへ登録する（完了は jobUpdate で追う） */
export async function enqueueSessionTranscription(
  sessionId: string,
  sourceId: string,
  language: string = 'ja',
  model?: string,
  engine?: string
): Promise<TranscriptionJob> {
  return window.electronAPI.transcriptionEnqueueJob({
    target: { type: 'session', sessionId, sourceId },
    language,
    model,
    engine
  })
}

/**
 * live transcript の欠けチャンク補完ジョブをキューへ登録する（F2）
 *
 * 新しい transcript は作らず、指定した transcript にセグメントをマージする。
 */
export async function enqueueSessionFill(
  sessionId: string,
  sourceId: string,
  transcriptId: string,
  language: string = 'ja',
  model?: string,
  engine?: string
): Promise<TranscriptionJob> {
  return window.electronAPI.transcriptionEnqueueJob({
    target: { type: 'session-fill', sessionId, sourceId, transcriptId },
    language,
    model,
    engine
  })
}

/** ジョブが終端状態（completed/failed/cancelled）になるまで待つ */
export function waitForJobCompletion(jobId: string): Promise<TranscriptionJob> {
  return new Promise((resolve, reject) => {
    const unsubscribe = window.electronAPI.onTranscriptionJobUpdate((job) => {
      if (job.id !== jobId || !TERMINAL_STATES.has(job.status)) return
      unsubscribe()
      if (job.status === 'completed') {
        resolve(job)
      } else {
        reject(new Error(job.error ?? `ジョブが ${job.status} になりました`))
      }
    })
  })
}
