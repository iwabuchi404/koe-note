/**
 * window:* / log:* — ウィンドウ操作と renderer からのログ転送
 */
import type { RecordingLifecycleSyncState } from '@shared/ipcContract'
import { handle } from './handle'
import { writeLog } from '../services/appLog'
import type { MainContext } from './context'

export function registerWindowIpc(ctx: MainContext): void {
  // ウィンドウ操作
  handle('window:minimize', async (): Promise<void> => {
    const mainWindow = ctx.getMainWindow()
    if (mainWindow) {
      mainWindow.minimize();
    }
  });

  handle('window:maximize', async (): Promise<void> => {
    const mainWindow = ctx.getMainWindow()
    if (mainWindow) {
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
    }
  });

  handle('window:close', async (): Promise<void> => {
    const mainWindow = ctx.getMainWindow()
    if (mainWindow) {
      mainWindow.close();
    }
  });

  handle('window:isMaximized', async (): Promise<boolean> => {
    const mainWindow = ctx.getMainWindow()
    return mainWindow ? mainWindow.isMaximized() : false;
  });

  // 録音ライフサイクル状態の同期（1b-3の終了保護）。
  // renderer は録音 phase・未保存チャンク数・保存健全性を送る
  handle('app:setUnsavedAudioState', async (_event, state: RecordingLifecycleSyncState): Promise<void> => {
    ctx.getQuitProtection().setLifecycleState(state);
  });

  // ログ出力（rendererプロセスから）
  handle('log:write', async (event, message: string): Promise<void> => {
    writeLog(message);
  });
}
