// @vitest-environment jsdom
/**
 * PostTranscriptionClient - post 文字起こしキューの renderer クライアント
 *
 * 検証対象:
 * - transcriptionEnqueueJob の呼び出し引数（file/session ターゲット）
 * - jobUpdate イベントで終端を待ち、result / transcriptId を取り出す
 * - failed / cancelled で reject し、他ジョブの更新を無視する
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  transcribeFileAndWait,
  enqueueSessionTranscription,
  waitForJobCompletion
} from '@renderer/features/transcription/services/PostTranscriptionClient'
import {
  installElectronAPI,
  type ElectronAPIMock
} from '../mocks/electronAPI'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import type { TranscriptionResult } from '@shared/types'

const makeResult = (overrides: Partial<TranscriptionResult> = {}): TranscriptionResult => ({
  language: 'ja',
  duration: 1,
  segments: [],
  created_at: 0,
  segment_count: 0,
  ...overrides
})

let api: ElectronAPIMock

const makeJob = (partial: Partial<TranscriptionJob>): TranscriptionJob => ({
  id: 'job-1',
  target: { type: 'file', filePath: '/mock/recording.mp3' },
  engine: 'faster-whisper',
  model: 'small',
  language: 'ja',
  status: 'queued',
  createdAt: '2026-11-15T13:42:00.000Z',
  ...partial
})

/** enqueue → subscribe 済みになってから emit できるよう 1tick 待つ */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  api = installElectronAPI()
})

describe('transcribeFileAndWait', () => {
  it('completed ジョブの result を返す', async () => {
    const result = makeResult()
    const promise = transcribeFileAndWait('/mock/recording.mp3', 'ja')
    await flush()

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-20261115_134200_x4f2', status: 'running' }))
    api.emit(
      'transcription:jobUpdate',
      makeJob({ id: 'job-20261115_134200_x4f2', status: 'completed', result })
    )

    await expect(promise).resolves.toEqual(result)
  })

  it('他ジョブの更新は無視する', async () => {
    const result = makeResult()
    const promise = transcribeFileAndWait('/mock/recording.mp3')
    await flush()

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-other', status: 'completed', result: makeResult() }))
    api.emit('transcription:jobUpdate', makeJob({ id: 'job-20261115_134200_x4f2', status: 'completed', result }))

    await expect(promise).resolves.toEqual(result)
  })

  it('failed ジョブで reject し理由を含む', async () => {
    const promise = transcribeFileAndWait('/mock/recording.mp3')
    await flush()

    api.emit(
      'transcription:jobUpdate',
      makeJob({ id: 'job-20261115_134200_x4f2', status: 'failed', error: 'サーバー応答なし' })
    )

    await expect(promise).rejects.toThrow('サーバー応答なし')
  })

  it('result を持たない completed ジョブで reject する', async () => {
    const promise = transcribeFileAndWait('/mock/recording.mp3')
    await flush()

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-20261115_134200_x4f2', status: 'completed' }))

    await expect(promise).rejects.toThrow('文字起こし結果が返されませんでした')
  })

  it('enqueue 時に file ターゲットと言語を渡す', async () => {
    void transcribeFileAndWait('/mock/recording.mp3', 'en')
    await flush()

    expect(api.transcriptionEnqueueJob).toHaveBeenCalledWith({
      target: { type: 'file', filePath: '/mock/recording.mp3' },
      language: 'en'
    })
  })
})

describe('enqueueSessionTranscription', () => {
  it('session ターゲットで enqueue しジョブを返す', async () => {
    const job = await enqueueSessionTranscription('20261115_134200_x4f2', 'microphone', 'ja', 'small')

    expect(api.transcriptionEnqueueJob).toHaveBeenCalledWith({
      target: { type: 'session', sessionId: '20261115_134200_x4f2', sourceId: 'microphone' },
      language: 'ja',
      model: 'small'
    })
    expect(job.id).toBe('job-20261115_134200_x4f2')
  })
})

describe('waitForJobCompletion', () => {
  it('queued → running → completed の遷移を待つ', async () => {
    const promise = waitForJobCompletion('job-1')
    await flush()

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-1', status: 'running' }))
    api.emit('transcription:jobUpdate', makeJob({ id: 'job-1', status: 'completed', transcriptId: 'post-001' }))

    const completed = await promise
    expect(completed.transcriptId).toBe('post-001')
  })

  it('cancelled で reject する', async () => {
    const promise = waitForJobCompletion('job-1')
    await flush()

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-1', status: 'cancelled' }))

    await expect(promise).rejects.toThrow('cancelled')
  })

  it('終端前の中間更新（queued/running）では解決しない', async () => {
    const promise = waitForJobCompletion('job-1')
    await flush()

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-1', status: 'queued' }))
    api.emit('transcription:jobUpdate', makeJob({ id: 'job-1', status: 'running' }))

    const settled = await Promise.race([
      promise.then(() => 'resolved'),
      flush().then(() => 'pending')
    ])
    expect(settled).toBe('pending')

    api.emit('transcription:jobUpdate', makeJob({ id: 'job-1', status: 'completed' }))
    await promise
  })
})
