/**
 * transcription:enqueueJob / listJobs / cancelJob — post 文字起こしキュー
 *
 * post 系（録音後）の文字起こしは TranscriptionQueue が直列実行し、
 * 状態遷移を transcription:jobUpdate で全ウィンドウへ push する。
 * ライブは liveTranscription.ts（別経路）。
 */
import type { TranscriptionQueue } from '../services/transcriptionQueue'
import { TranscriptionQueue as Queue } from '../services/transcriptionQueue'
import {
  createPostTranscriptionExecutor,
  transcribeAudioFile
} from '../services/postTranscription'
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

  queue = new Queue(
    createPostTranscriptionExecutor({
      sessionsRoot: () => resolveWithinRoot(workspaceRoot(), 'sessions'),
      transcribeFileFor: (engine, model) => {
        if (engine === TRANSCRIPTION_ENGINES.SPEECH_CPP) {
          const transcribe = speechCppTranscriber(model)
          // serve は1リクエストずつしか捌けない → ライブと POST を直列化
          return (filePath, language) =>
            enqueueSpeechCppRequest(() => transcribe(filePath, language))
        }
        if (engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER) {
          return async (filePath, language) => {
            // faster-whisper 利用時のみ Python サーバーを遅延起動する
            await ctx.whisperServer.ensureRunning().catch((error) => {
              writeLog(`Pythonサーバー遅延起動エラー: ${error}`)
            })
            return transcribeAudioFile(filePath, language)
          }
        }
        throw new Error(`未対応の文字起こしエンジンです: ${engine}`)
      }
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

/** アプリ終了時に speech.cpp 子プロセスを止める（before-quit から呼ぶ） */
export async function disposeSpeechCppServer(): Promise<void> {
  await disposeSpeechCppRuntime()
}
