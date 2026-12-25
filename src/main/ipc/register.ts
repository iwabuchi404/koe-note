/**
 * 全 IPC ハンドラの登録
 */
import type { MainContext } from './context'
import { registerDialogIpc } from './dialog'
import { registerFileIpc } from './files'
import { registerSettingsIpc } from './settings'
import { registerWindowIpc } from './window'
import { registerTranscriptionIpc } from './transcription'
import { registerSessionsIpc } from './sessions'
import { registerLiveTranscriptionIpc } from './liveTranscription'
import { registerTranscriptionJobsIpc } from './transcriptionJobs'
import { registerSpeechCppModelsIpc } from './speechCppModels'
import { registerNoticesIpc } from './notices'
import { registerSystemIpc } from './system'

export function registerAllIpc(ctx: MainContext): void {
  registerDialogIpc(ctx)
  registerWindowIpc(ctx)
  registerFileIpc()
  registerSettingsIpc()
  registerTranscriptionIpc()
  registerSessionsIpc()
  registerLiveTranscriptionIpc(ctx)
  registerTranscriptionJobsIpc(ctx)
  registerSpeechCppModelsIpc(ctx)
  registerNoticesIpc()
  registerSystemIpc()
}
