/**
 * settingsStore - AppSettings（settings.json）の読み書き
 *
 * Electron 非依存。IPC ハンドラ（ipc/settings.ts）はこの純粋関数に
 * filePath を渡して使うだけにし、JSON のマージ・書き込みをここで担保する。
 */
import fs from 'fs'
import type { AppSettings } from '@shared/types'

/** settings.json を読む。破損・未作成は defaults にフォールバック */
export function readSettingsFile(filePath: string, defaults: AppSettings): AppSettings {
  try {
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8')
      const saved = JSON.parse(data) as Partial<AppSettings>
      return { ...defaults, ...saved }
    }
  } catch {
    // 読めない場合は既定値を返す
  }
  return defaults
}

/** settings.json へ書く（defaults で欠損フィールドを埋めてから保存） */
export function writeSettingsFile(filePath: string, settings: AppSettings, defaults: AppSettings): void {
  const merged = { ...defaults, ...settings }
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), 'utf-8')
}
