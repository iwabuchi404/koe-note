/**
 * notices:open — 第三者ライセンス表示（THIRD-PARTY-NOTICES.md）を開く
 *
 * 配布物では process.resourcesPath 直下、開発時はリポジトリルートのファイルを
 * OS 既定のアプリケーションで開く。
 */
import path from 'path'
import fs from 'fs'
import { shell } from 'electron'
import { resolveProjectRoot } from '../services/processUtils'
import { writeLog } from '../services/appLog'
import { handle } from './handle'

function resolveNoticesPath(): string | null {
  const candidates = [
    // パッケージ版: resources/THIRD-PARTY-NOTICES.md
    path.join(process.resourcesPath ?? '', 'THIRD-PARTY-NOTICES.md'),
    // 開発版: リポジトリルート
    path.join(resolveProjectRoot(__dirname), 'THIRD-PARTY-NOTICES.md')
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return null
}

export function registerNoticesIpc(): void {
  handle('notices:open', async (): Promise<void> => {
    const target = resolveNoticesPath()
    if (!target) {
      writeLog('THIRD-PARTY-NOTICES.md が見つかりません')
      throw new Error('ライセンスファイルが見つかりません')
    }
    writeLog(`第三者ライセンスを開く: ${target}`)
    const result = await shell.openPath(target)
    if (result) {
      writeLog(`shell.openPath 失敗: ${result}`)
      throw new Error(`ライセンスファイルを開けませんでした: ${result}`)
    }
  })
}
