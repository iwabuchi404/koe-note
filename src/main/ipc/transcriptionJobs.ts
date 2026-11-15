/**
 * transcription:enqueueJob / listJobs / cancelJob — post 文字起こしキュー
 *
 * post 系（録音後）の文字起こしは TranscriptionQueue が直列実行し、
 * 状態遷移を transcription:jobUpdate で全ウィンドウへ push する。
 * ライブは liveTranscription.ts（別経路）。
 */
import type { TranscriptionQueue } from '../services/transcriptionQueue'
import { TranscriptionQueue as Queue } from '../services/transcriptionQueue'
import { createPostTranscriptionExecutor } from '../services/postTranscription'
import { resolveWithinRoot } from '../core/paths'
import { workspaceRoot } from '../services/workspace'
import { writeLog } from '../services/appLog'
import { handle } from './handle'
import type { MainContext } from './context'

let queue: TranscriptionQueue | null = null

export function registerTranscriptionJobsIpc(ctx: MainContext): void {
  queue = new Queue(
    createPostTranscriptionExecutor({
      sessionsRoot: () => resolveWithinRoot(workspaceRoot(), 'sessions')
    })
  )

  queue.onUpdate((job) => {
    const win = ctx.getMainWindow()
    if (win && !win.webContents.isDestroyed()) {
      win.webContents.send('transcription:jobUpdate', job)
    }
  })

  handle('transcription:enqueueJob', (_event, req) => {
    writeLog(`文字起こしジョブ要求: ${JSON.stringify(req.target)}`)
    return requireQueue().enqueue(req)
  })

  handle('transcription:listJobs', () => requireQueue().list())

  handle('transcription:cancelJob', (_event, jobId) => requireQueue().cancel(jobId))
}

function requireQueue(): TranscriptionQueue {
  if (!queue) throw new Error('TranscriptionQueue が初期化されていません')
  return queue
}
