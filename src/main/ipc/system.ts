/**
 * system:* — OS のプライバシー設定まわり（マイク使用許可）
 */
import { shell, systemPreferences } from 'electron'
import { handle } from './handle'
import { writeLog } from '../services/appLog'
import {
  createMicrophoneAccessDeps,
  getMicrophoneAccess,
  microphoneSettingsUri
} from '../services/microphoneAccess'

export function registerSystemIpc(): void {
  handle('system:getMicrophoneAccess', async () => {
    const access = await getMicrophoneAccess(
      createMicrophoneAccessDeps(() => systemPreferences.getMediaAccessStatus('microphone'))
    )
    writeLog(`マイク使用許可: ${access}`)
    return access
  })

  handle('system:openMicrophoneSettings', async (): Promise<void> => {
    const uri = microphoneSettingsUri(process.platform)
    if (uri) {
      await shell.openExternal(uri)
    }
  })
}
