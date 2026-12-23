/**
 * TranscriptionQueue の直列化・失敗分離・取り消し
 *
 * 文字起こしサーバーは1リクエストずつしか裁けないため、
 * post ジョブはこのキューで直列化される。保証したい性質:
 * - enqueue 順（FIFO）に executor が呼ばれる
 * - 同時に1ジョブしか走らない
 * - executor の失敗はそのジョブの failed に留まり、次が続く
 * - 取り消しは queued のものだけ（実行中は不可）
 */
import { describe, it, expect, vi } from 'vitest'
import { TranscriptionQueue } from '@main/services/transcriptionQueue'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import type { TranscriptionJobOutput } from '@main/services/transcriptionQueue'

const fileTarget = (filePath: string) =>
  ({ type: 'file', filePath }) as const

const makeQueue = (
  executor: (job: TranscriptionJob) => Promise<TranscriptionJobOutput>,
  ids: string[] = []
) => {
  let seq = 0
  return new TranscriptionQueue(executor, {
    makeId: () => ids[seq] ?? `job-${++seq}`
  })
}

/** マイクロタスクを吐き出して drain を進める */
const flush = async () => {
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
}

describe('TranscriptionQueue', () => {
  it('enqueue 順に直列実行する', async () => {
    const order: string[] = []
    const q = makeQueue(async (job) => {
      order.push(job.id)
      return {}
    })

    q.enqueue({ target: fileTarget('/a') })
    q.enqueue({ target: fileTarget('/b') })
    q.enqueue({ target: fileTarget('/c') })
    await flush()

    expect(order).toEqual(['job-1', 'job-2', 'job-3'])
    expect(q.list().every((j) => j.status === 'completed')).toBe(true)
  })

  it('同時に1ジョブしか実行しない', async () => {
    let running = 0
    let maxRunning = 0
    const gate: Array<() => void> = []
    const q = makeQueue(async () => {
      running++
      maxRunning = Math.max(maxRunning, running)
      await new Promise<void>((resolve) => gate.push(resolve))
      running--
      return {}
    })

    q.enqueue({ target: fileTarget('/a') })
    q.enqueue({ target: fileTarget('/b') })
    await flush()
    expect(maxRunning).toBe(1)

    // job-1 を解放 → drain が job-2 を起動 → job-2 の gate を解放
    gate[0]?.()
    await flush()
    gate[1]?.()
    await flush()
    expect(q.list().every((j) => j.status === 'completed')).toBe(true)
  })

  it('executor の失敗はそのジョブだけ failed にし、次が続く', async () => {
    const q = makeQueue(async (job) => {
      if (job.id === 'job-1') throw new Error('decode error')
      return {}
    })

    q.enqueue({ target: fileTarget('/a') })
    q.enqueue({ target: fileTarget('/b') })
    await flush()

    const [first, second] = q.list()
    expect(first.status).toBe('failed')
    expect(first.error).toContain('decode error')
    expect(second.status).toBe('completed')
  })

  it('queued のジョブは取り消せる（実行されない）', async () => {
    const executed: string[] = []
    const gate: Array<() => void> = []
    const q = makeQueue(async (job) => {
      executed.push(job.id)
      await new Promise<void>((resolve) => gate.push(resolve))
      return {}
    })

    q.enqueue({ target: fileTarget('/a') })
    q.enqueue({ target: fileTarget('/b') })
    await flush()

    expect(q.cancel('job-2')).toBe(true)
    expect(q.get('job-2')?.status).toBe('cancelled')

    gate.forEach((release) => release())
    await flush()

    expect(executed).toEqual(['job-1'])
  })

  it('実行中のジョブは取り消せない', async () => {
    const gate: Array<() => void> = []
    const q = makeQueue(async () => {
      await new Promise<void>((resolve) => gate.push(resolve))
      return {}
    })

    q.enqueue({ target: fileTarget('/a') })
    await flush()

    expect(q.get('job-1')?.status).toBe('running')
    expect(q.cancel('job-1')).toBe(false)
    expect(q.cancel('no-such-job')).toBe(false)

    gate.forEach((release) => release())
  })

  it('状態遷移ごとに onUpdate が発火する', async () => {
    const events: Array<{ id: string; status: string }> = []
    const q = makeQueue(async () => ({}))
    q.onUpdate((job) => events.push({ id: job.id, status: job.status }))

    q.enqueue({ target: fileTarget('/a') })
    await flush()

    expect(events).toEqual([
      { id: 'job-1', status: 'queued' },
      { id: 'job-1', status: 'running' },
      { id: 'job-1', status: 'completed' }
    ])
  })

  it('engine/model/language の既定値と指定値', async () => {
    const seen: TranscriptionJob[] = []
    const q = makeQueue(async (job) => {
      seen.push({ ...job })
      return {}
    })

    q.enqueue({ target: fileTarget('/a') })
    q.enqueue({
      target: fileTarget('/b'),
      engine: 'speech.cpp',
      model: 'parakeet-ja',
      language: 'en'
    })
    await flush()

    const [defaults, custom] = q.list()
    expect(defaults).toMatchObject({
      engine: 'speech.cpp',
      model: 'kanaria-v1.0',
      language: 'ja'
    })
    expect(custom).toMatchObject({
      engine: 'speech.cpp',
      model: 'parakeet-ja',
      language: 'en'
    })
  })

  it('完了ジョブに executor の出力（result/transcriptId）が載る', async () => {
    const q = makeQueue(async () => ({
      transcriptId: 'post-001'
    }))

    q.enqueue({ target: { type: 'session', sessionId: 's1' } })
    await flush()

    expect(q.get('job-1')).toMatchObject({
      status: 'completed',
      transcriptId: 'post-001'
    })
  })
})
