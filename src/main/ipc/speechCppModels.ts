/**
 * speechCpp:* — speech.cpp のモデル管理（`speech` CLI 経由）
 *
 * 実装は services/speechCppModels.ts（DI で Electron 非依存）。
 * whisper 系の models:*（自前DL+HF風レイアウト）とは別系統。
 */
import { SpeechCppModelService } from '../services/speechCppModels'
import { defaultResolveSpeechCppBinary } from '../services/speechCppServer'
import { resolveProjectRoot } from '../services/processUtils'
import { handle } from './handle'
import type { MainContext } from './context'

let service: SpeechCppModelService | null = null

export function registerSpeechCppModelsIpc(ctx: MainContext): void {
  service = new SpeechCppModelService({
    resolveBinary: () => defaultResolveSpeechCppBinary(resolveProjectRoot(__dirname))
  })

  handle('speechCpp:listModels', (_event, tasks?: string[]) => requireService().listModels(tasks))

  handle('speechCpp:pullModel', (event, model) =>
    requireService().pull(model, (progress) => {
      const win = ctx.getMainWindow()
      if (win && !win.webContents.isDestroyed()) {
        win.webContents.send('speechCpp:pullProgress', progress)
      }
    })
  )

  handle('speechCpp:cancelPull', (_event, model) => {
    requireService().cancelPull(model)
  })

  handle('speechCpp:removeModel', (_event, model) => requireService().remove(model))
}

function requireService(): SpeechCppModelService {
  if (!service) throw new Error('SpeechCppModelService が初期化されていません')
  return service
}
