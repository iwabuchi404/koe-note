import type { BrowserWindow } from 'electron'
import type { QuitProtection } from '../services/quitProtection'

/**
 * IPC 登録時に必要な依存。
 * main.ts が1回だけ組み立て、registerAllIpc に渡す。
 */
export interface MainContext {
  /** 現在のメインウィンドウ（closed 後は null） */
  getMainWindow(): BrowserWindow | null
  /** 未保存音声の終了保護（修正3）。renderer の同期を受け取る */
  getQuitProtection(): QuitProtection
}
