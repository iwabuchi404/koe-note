/**
 * settings:* — アプリ設定の読み込み・保存
 */
import type { AppSettings } from '@shared/types'
import { getDefaultSettings, settingsFilePath } from '../services/workspace'
import { readSettingsFile, writeSettingsFile } from '../services/settingsStore'
import { writeLog } from '../services/appLog'
import { handle } from './handle'

export function registerSettingsIpc(): void {
  // 設定の読み込み
  handle('settings:load', async (): Promise<AppSettings> => {
    try {
      return readSettingsFile(settingsFilePath, getDefaultSettings());
    } catch (error) {
      writeLog(`設定読み込みエラー: ${error}`);
      return getDefaultSettings();
    }
  });

  // 設定の保存（saveFolder 等は workspaceRoot() が毎回読むため即時反映）
  handle('settings:save', async (_event, settings: AppSettings): Promise<void> => {
    try {
      writeSettingsFile(settingsFilePath, settings, getDefaultSettings());
    } catch (error) {
      writeLog(`設定保存エラー: ${error}`);
      throw error;
    }
  });
}
