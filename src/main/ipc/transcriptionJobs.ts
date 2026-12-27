/**
 * transcription:enqueueJob / listJobs / cancelJob — post 文字起こしキュー
 *
 * post 系（録音後）の文字起こしは TranscriptionQueue が直列実行し、
 * 状態遷移を transcription:jobUpdate で全ウィンドウへ push する。
 * ライブは liveTranscription.ts（別経路）。
 */
import type { TranscriptionJobExecutor, TranscriptionQueue } from '../services/transcriptionQueue'
import { TranscriptionQueue as Queue } from '../services/transcriptionQueue'
import { createPostTranscriptionExecutor } from '../services/postTranscription'
import { diarizeSessionSource } from '../services/speechCppDiarize'
import { defaultResolveSpeechCppBinary } from '../services/speechCppServer'
import { resolveProjectRoot } from '../services/processUtils'
import {
  getSpeechCppServer,
  enqueueSpeechCppRequest,
  disposeSpeechCppRuntime
} from '../services/speechCppRuntime'
import { createSpeechCppTranscriber } from '../services/engines/speechCppPost'
import { TRANSCRIPTION_ENGINES } from '@shared/speechCpp'
import { resolveWithinRoot } from '../core/paths'
import { workspaceRoot } from '../services/workspace'
import { writeLog } from '../services/appLog'
import { handle } from './handle'
import type { MainContext } from './context'

let queue: TranscriptionQueue | null = null

export function registerTranscriptionJobsIpc(ctx: MainContext): void {
  // speech.cpp サーバーはライブ文字起こしと共有（speechCppRuntime）。
  // ensureRunning が呼ばれるまでプロセスは立たない（遅延起動）
  const speechCppTranscriber = createSpeechCppTranscriber({ server: getSpeechCppServer() })

  const sessionsRoot = () => resolveWithinRoot(workspaceRoot(), 'sessions')

  const postExecutor = createPostTranscriptionExecutor({
    sessionsRoot,
    transcribeFileFor: (engine, model) => {
      if (engine === TRANSCRIPTION_ENGINES.SPEECH_CPP) {
        const transcribe = speechCppTranscriber(model)
        // serve は1リクエストずつしか捌けない → ライブと POST を直列化
        return (filePath, language) =>
          enqueueSpeechCppRequest(() => transcribe(filePath, language))
      }
      throw new Error(`未対応の文字起こしエンジンです: ${engine}`)
    }
  })

  // 話者分離は `speech diarize` CLI の子プロセスで、serve への HTTP は
  // 使わないため enqueueSpeechCppRequest は通さない（§3.4）。
  // ASR と CPU/GPU を取り合わないよう同じキューで直列実行する。
  const executor: TranscriptionJobExecutor = (job) => {
    const target = job.target
    if (target.type === 'diarize') {
      return (async () => {
        const result = await diarizeSessionSource(
          {
            sessionsRoot,
            resolveBinary: () => defaultResolveSpeechCppBinary(resolveProjectRoot(__dirname))
          },
          target.sessionId,
          target.sourceId,
          job.model
        )
        return { diarizationId: result.id }
      })()
    }
    return postExecutor(job)
  }

  queue = new Queue(executor)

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

/** アプリ終了時に speech.cpp 子プロセスを止める（before-quit から呼ぶ） */
export async function disposeSpeechCppServer(): Promise<void> {
  await disposeSpeechCppRuntime()
}
