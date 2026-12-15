/**
 * 全 IPC ハンドラの登録
 */
import type { MainContext } from './context'
import { registerDialogIpc } from './dialog'
import { registerFileIpc } from './files'
import { registerSettingsIpc } from './settings'
import { registerWindowIpc } from './window'
import { registerTranscriptionIpc } from './transcription'
import { registerSpeechIpc } from './speech'
import { registerModelsIpc } from './models'
import { registerSessionsIpc } from './sessions'
import { registerLiveTranscriptionIpc } from './liveTranscription'
import { registerTranscriptionJobsIpc } from './transcriptionJobs'
import { registerSpeechCppModelsIpc } from './speechCppModels'

export function registerAllIpc(ctx: MainContext): void {
  registerDialogIpc(ctx)
  registerWindowIpc(ctx)
  registerFileIpc()
  registerSettingsIpc()
  registerTranscriptionIpc()
  registerSpeechIpc(ctx)
  registerModelsIpc(ctx)
  registerSessionsIpc()
  registerLiveTranscriptionIpc(ctx)
  registerTranscriptionJobsIpc(ctx)
  registerSpeechCppModelsIpc(ctx)
}
