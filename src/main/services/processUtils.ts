/**
 * processUtils - 外部プロセス起動に関する中立ユーティリティ
 *
 * whisperServer.ts から移設（Whisper 系除去に伴い speech.cpp 側が使う
 * 関数だけを残す）。Electron に依存しない。
 */
import path from 'path'
import net from 'net'

/**
 * リポジトリのルート（dist/main.js から見た親ディレクトリ）
 *
 * app.getAppPath() は dist/main.js の起動なら `dist/` を指すため、
 * 開発用の探索基準には使えない。
 */
export function resolveProjectRoot(bundleDir: string): string {
  return path.resolve(bundleDir, '..')
}

/** ポートが使用中か（起動前チェック・外部サーバー検出用） */
export function isPortInUse(port: number, host: string = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(1500);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      // ECONNREFUSED 等は未使用とみなす
      resolve(false);
    });
    socket.connect(port, host);
  });
}
