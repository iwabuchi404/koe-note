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
  SpeechCppServerService,
  defaultResolveSpeechCppBinary
} from '../services/speechCppServer'
import { createSpeechCppTranscriber } from '../services/engines/speechCppPost'
import { isPortInUse, resolveProjectRoot } from '../services/whisperServer'
import { TRANSCRIPTION_ENGINES } from '@shared/speechCpp'
import { resolveWithinRoot } from '../core/paths'
import { workspaceRoot } from '../services/workspace'
import { writeLog } from '../services/appLog'
import { handle } from './handle'
import type { MainContext } from './context'

let queue: TranscriptionQueue | null = null
let speechCppServer: SpeechCppServerService | null = null

export function registerTranscriptionJobsIpc(ctx: MainContext): void {
  // speech.cpp サーバーは遅延起動（最初の speech.cpp ジョブ時に spawn）。
  // 常駐させると不要な ~800MB メモリを食うため
  speechCppServer = new SpeechCppServerService({
    resolveBinary: () => defaultResolveSpeechCppBinary(resolveProjectRoot(__dirname)),
    isPortInUse
  })
  const speechCppTranscriber = createSpeechCppTranscriber({ server: speechCppServer })

  queue = new Queue(
    createPostTranscriptionExecutor({
      sessionsRoot: () => resolveWithinRoot(workspaceRoot(), 'sessions'),
      transcribeFileFor: (engine, model) => {
        if (engine === TRANSCRIPTION_ENGINES.SPEECH_CPP) {
          return speechCppTranscriber(model)
        }
        if (engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER) {
          return transcribeAudioFile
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
  speechCppServer?.setQuitting(true)
  await speechCppServer?.stop().catch((error) => {
    writeLog(`speech.cpp 停止エラー: ${error}`)
  })
  speechCppServer = null
}
