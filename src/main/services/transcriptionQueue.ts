/**
 * TranscriptionQueue - 文字起こしジョブの直列キュー（Phase 2）
 *
 * 文字起こしサーバーは1リクエストずつしか裁けないため、post 系
 * ジョブをここで直列化する。Electron に依存せず、executor を
 * 注入してテストできる。
 *
 * 状態遷移: queued → running → completed / failed
 *                        queued → cancelled（実行前のみ取り消し可）
 */
import type {
  EnqueueTranscriptionJobRequest,
  TranscriptionJob
} from '@shared/transcriptionJob'
import type { TranscriptionResult } from '@shared/types'
import { generateSessionId } from '@shared/session'

/** executor の戻り値（どちらかは必須ではない: file は result、session は transcriptId、diarize は diarizationId） */
export interface TranscriptionJobOutput {
  transcriptId?: string
  diarizationId?: string
  result?: TranscriptionResult
}

export type TranscriptionJobExecutor = (
  job: TranscriptionJob
) => Promise<TranscriptionJobOutput>

export interface TranscriptionQueueOptions {
  /** ジョブID生成（既定: job-<YYYYMMDD_HHMMSS_rand4>）。テストで決定的にできる */
  makeId?: () => string
  now?: () => string
  /** 保持するジョブ数の上限（古い順に捨てる。既定 200） */
  maxJobs?: number
}

export class TranscriptionQueue {
  private readonly executor: TranscriptionJobExecutor
  private readonly makeId: () => string
  private readonly now: () => string
  private readonly maxJobs: number

  private readonly jobs: TranscriptionJob[] = []
  private readonly listeners = new Set<(job: TranscriptionJob) => void>()
  private running = false

  constructor(executor: TranscriptionJobExecutor, options: TranscriptionQueueOptions = {}) {
    this.executor = executor
    this.makeId = options.makeId ?? (() => `job-${generateSessionId()}`)
    this.now = options.now ?? (() => new Date().toISOString())
    this.maxJobs = options.maxJobs ?? 200
  }

  /** ジョブをキューに追加する。受理したジョブ（queued）を返す */
  enqueue(req: EnqueueTranscriptionJobRequest): TranscriptionJob {
    const job: TranscriptionJob = {
      id: this.makeId(),
      target: req.target,
      engine: req.engine ?? 'speech.cpp',
      model: req.model ?? 'kanaria-v1.0',
      language: req.language ?? 'ja',
      status: 'queued',
      createdAt: this.now()
    }
    this.jobs.push(job)
    if (this.jobs.length > this.maxJobs) {
      this.jobs.splice(0, this.jobs.length - this.maxJobs)
    }
    this.emit(job)
    void this.drain()
    return job
  }

  /**
   * 実行前（queued）のジョブを取り消す
   * 実行中のジョブは取り消せない（WS リクエストが進行中のため）。成功したかを返す
   */
  cancel(jobId: string): boolean {
    const job = this.jobs.find((j) => j.id === jobId)
    if (!job || job.status !== 'queued') return false
    this.update(job, { status: 'cancelled', completedAt: this.now() })
    return true
  }

  list(): TranscriptionJob[] {
    return [...this.jobs]
  }

  get(jobId: string): TranscriptionJob | undefined {
    return this.jobs.find((j) => j.id === jobId)
  }

  /** 状態遷移ごとに通知する。戻り値は購読解除関数 */
  onUpdate(listener: (job: TranscriptionJob) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** キューを直列に消化する。executor 失敗はジョブを failed にするだけで次へ進む */
  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        const job = this.jobs.find((j) => j.status === 'queued')
        if (!job) break

        this.update(job, { status: 'running', startedAt: this.now() })
        try {
          const output = await this.executor(job)
          this.update(job, {
            status: 'completed',
            completedAt: this.now(),
            transcriptId: output.transcriptId,
            diarizationId: output.diarizationId,
            result: output.result
          })
        } catch (error) {
          this.update(job, {
            status: 'failed',
            completedAt: this.now(),
            error: error instanceof Error ? error.message : String(error)
          })
        }
      }
    } finally {
      this.running = false
    }
  }

  private update(job: TranscriptionJob, patch: Partial<TranscriptionJob>): void {
    Object.assign(job, patch)
    this.emit(job)
  }

  private emit(job: TranscriptionJob): void {
    const snapshot = { ...job }
    this.listeners.forEach((listener) => listener(snapshot))
  }
}
