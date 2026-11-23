/**
 * speech:* — Whisper サーバーの状態/起動/停止と文字起こし・モデル変更
 *
 * WS の足回り（接続→送信→応答待ち→timeout/切断）は services/whisperClient.ts に集約。
 */
import { AppError } from '../core/errors'
import { writeLog } from '../services/appLog'
import { whisperCall } from '../services/whisperClient'
import { handle } from './handle'
import type { MainContext } from './context'

export function registerSpeechIpc(ctx: MainContext): void {
  const { whisperServer } = ctx

  // Pythonサーバー状態確認
  handle('speech:getServerStatus', async (): Promise<{ isRunning: boolean; pid?: number }> => {
    writeLog('サーバー状態確認要求');
    const internalStatus = whisperServer.getStatus();
    writeLog(`内部プロセス状態: isRunning=${internalStatus.isRunning}, pid=${internalStatus.pid}`);

    // 内部プロセスが動作していない場合、外部サーバーをチェック
    if (!internalStatus.isRunning) {
      writeLog('内部プロセスが動作していないため、外部サーバーをチェック');
      const externalRunning = await whisperServer.isServerReachable();
      const result = {
        isRunning: externalRunning,
        pid: externalRunning ? -1 : undefined // -1は外部サーバーを示す
      };
      writeLog(`最終的なサーバー状態: isRunning=${result.isRunning}, pid=${result.pid}`);
      return result;
    }

    writeLog(`内部プロセスが動作中: ${JSON.stringify(internalStatus)}`);
    return internalStatus;
  });

  // Pythonサーバー手動起動
  handle('speech:startServer', async (): Promise<void> => {
    // ポートが既に使用されている場合は外部サーバーとして扱う
    if (await whisperServer.isServerReachable()) {
      writeLog('既にサーバーが起動中のため、外部サーバーを使用します');
      return;
    }

    const started = await whisperServer.start();
    if (!started) {
      throw new AppError(
        'SERVER_UNAVAILABLE',
        'Whisper サーバーを起動できませんでした。Python が利用可能か、モデルがダウンロード済みか確認してください。'
      );
    }
  });

  // Pythonサーバー停止
  handle('speech:stopServer', async (): Promise<void> => {
    await whisperServer.stop();
  });

  // モデル変更
  handle('speech:changeModel', async (event, modelName: string): Promise<boolean> => {
    writeLog(`モデル変更リクエスト: ${modelName}`);

    return whisperCall<boolean>({
      request: {
        type: 'change_model',
        model_name: modelName
      },
      timeoutMs: 180000,
      timeoutMessage: 'モデル変更がタイムアウトしました（180秒）',
      sendFailureMessage: 'モデル変更リクエストの送信に失敗しました',
      closeMessage: 'モデル変更サーバーとの接続が切断されました',
      mapError: () => new Error('モデル変更サーバーとの通信に失敗しました'),
      onResponse: (response) => {
        if (response.type === 'model_changed') {
          if (response.status === 'success' || response.status === 'already_loaded') {
            writeLog(`モデル変更${response.status === 'success' ? '成功' : '既に読み込み済み'}: ${response.model_name}`);
            return { type: 'resolve', value: true };
          }
          if (response.status === 'failed') {
            writeLog(`モデル変更失敗: ${response.message}`);
            return { type: 'resolve', value: false };
          }
        } else if (response.type === 'model_loading') {
          writeLog(`モデル読み込み中: ${response.model_name}`);
        } else if (response.type === 'error') {
          writeLog(`モデル変更エラー: ${response.message}`);
          return { type: 'reject', message: response.message || 'モデル変更でエラーが発生しました' };
        }
      }
    });
  });
}
