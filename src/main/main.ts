/**
 * KoeNote メインプロセスのエントリポイント
 *
 * ここには「起動・ウィンドウ・ライフサイクル」のみを置く。
 * IPC ハンドラは ipc/* に、ビジネスロジックは services/* にある。
 */
import { app, BrowserWindow, desktopCapturer, dialog } from 'electron';
import path from 'path';
import { writeLog } from './services/appLog';
import { setIpcContext } from './ipc/handle';
import { registerAllIpc } from './ipc/register';
import { disposeLiveTranscription } from './ipc/liveTranscription';
import { disposeSpeechCppServer } from './ipc/transcriptionJobs';
import type { MainContext } from './ipc/context';
import { QuitProtection } from './services/quitProtection';

writeLog('アプリケーション開始');

// IPC ハンドラがログを書き込めるようにする
setIpcContext({ log: writeLog });

// アプリケーション設定
const isDev = process.env.NODE_ENV === 'development';

let mainWindow: BrowserWindow | null = null;

// シングルインスタンスロック（重複起動防止）
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  writeLog('Second instance detected. Quitting this instance.');
  app.quit();
} else {
  app.on('second-instance', () => {
    writeLog('Second instance event - focusing existing window.');
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// 未保存音声の終了保護（修正3）: renderer が同期する未保存状態をもとに、
// 通常の終了操作でデータを黙って破棄しないよう close を一度阻止する
const quitProtection = new QuitProtection({
  showMessageBox: async (options) => {
    if (!mainWindow) return 0;
    const result = await dialog.showMessageBox(mainWindow, {
      type: options.type,
      title: options.title,
      message: options.message,
      detail: options.detail,
      buttons: options.buttons,
      cancelId: options.cancelId,
      defaultId: options.defaultId,
      noLink: true
    });
    return result.response;
  },
  log: writeLog
});

// IPC ハンドラを一括登録
const ipcContext: MainContext = {
  getMainWindow: () => mainWindow,
  getQuitProtection: () => quitProtection
};
registerAllIpc(ipcContext);

// メインウィンドウの作成
function createWindow(): void {
  // ウィンドウの作成
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false, // デスクトップキャプチャ用に無効化
      allowRunningInsecureContent: true,
      experimentalFeatures: true,
      preload: path.join(__dirname, 'preload.js'),
      // 音声録音権限を明示的に有効化
      backgroundThrottling: false, // 音声録音中のスロットリング防止
    },
    frame: false, // カスタムタイトルバーのため標準フレームを無効化
    titleBarStyle: 'hiddenInset', // macOS対応
    icon: path.join(__dirname, '../build/icon.png'),
  });

  // preload 失敗の可観測性（SH-2）: スタックトレースを app.log に残す
  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    writeLog(`ERROR preload-error (${preloadPath}): ${error?.stack ?? String(error)}`);
  });

  // 開発モードの起動競合対策（SH-2）:
  // webpack-dev-server 起動前に Electron が開くと ERR_CONNECTION_REFUSED になるためリトライする
  if (isDev) {
    let retryCount = 0;
    let retryTimer: NodeJS.Timeout | null = null;
    const DEV_URL = 'http://localhost:3000';
    const MAX_RETRIES = 15;

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -102 && validatedURL.startsWith(DEV_URL) && retryCount < MAX_RETRIES) {
        retryCount += 1;
        writeLog(`dev-server 未起動のため再試行します (${retryCount}/${MAX_RETRIES}): ${errorDescription}`);
        retryTimer = setTimeout(() => {
          if (!mainWindow?.isDestroyed()) {
            mainWindow?.loadURL(DEV_URL);
          }
        }, 1000);
      } else if (errorCode === -102 && validatedURL.startsWith(DEV_URL)) {
        writeLog(`ERROR dev-server への接続が ${MAX_RETRIES} 回のリトライ後も失敗しました`);
      }
    });

    mainWindow.on('closed', () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    });
  }

  // HTMLファイルの読み込み
  if (isDev) {
    mainWindow.loadURL('http://localhost:3000');
    if (!mainWindow.webContents.isDevToolsOpened() && !process.env.KOENOTE_NO_DEVTOOLS) {
      mainWindow.webContents.openDevTools();
    }
  } else {
    mainWindow.loadFile(path.join(__dirname, 'renderer/index.html'));
  }

  // メディア権限要求ハンドラー（音声録音・映像キャプチャ・デスクトップキャプチャ）
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    writeLog(`権限要求: ${permission}`);
    // 全てのメディア関連権限を許可
    if (permission === 'media') {
      callback(true);
    } else {
      callback(true);
    }
  });

  // getDisplayMediaのハンドラー（Windowsのシステム音声はWASAPIループバックでのみ取得できる）
  //
  // Electron 28 の Streams.audio は 'loopback' | 'loopbackWithMute' のみを受け付ける。
  // loopback を指定しても OS 側でシステム音声が出力されていない場合は
  // Chromium がマイクへフォールバックしたMediaStreamを返すため、
  // 正しさの担保は renderer 側（desktopAudioSource.ts）に置いている。
  // ここでは各ソースの音声対応状況を出力して、原因の判別できるようにする。
  mainWindow.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    writeLog('ディスプレイメディア要求を受信');

    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        writeLog(`利用可能スクリーン数: ${sources.length}`);

        // 診断用: Electronの型には audio フィールドは無いが、
        // 実行時に存在する場合はシステム音声の対応状況を示してくれる
        for (const source of sources) {
          const audioFlag = (source as unknown as { audio?: string }).audio;
          writeLog(`  source: ${source.name} (id=${source.id}, audio=${audioFlag ?? 'n/a'})`);
        }

        if (sources.length === 0) {
          writeLog('ERROR スクリーンソースが見つかりません');
          callback({});
          return;
        }

        const target = sources[0];
        writeLog(`ディスプレイメディア応答: ${target.name} / audio=loopback`);
        callback({ video: target, audio: 'loopback' });
      })
      .catch((error) => {
        writeLog(`ERROR desktopCapturer: ${String(error)}`);
        callback({});
      });
  });

  // レンダラープロセスのコンソールログを監視
  // Electron 35 以降: console-message の引数はイベントオブジェクト形式
  mainWindow.webContents.on('console-message', (details) => {
    const logMessage = `[Renderer Console ${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`;
    writeLog(logMessage);
  });

  // レンダラープロセスでクラッシュした場合
  // ('crashed' は Electron 33 で非推奨・後に削除。render-process-gone を使う)
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('Renderer process gone:', details);
  });

  // 未保存音声がある間の終了保護（修正3）:
  // Xボタン・Alt+F4・アプリメニュー終了のいずれでも close イベントが
  // 発火するため、ここで一度阻止して利用者に明示する。
  // 阻止したあとダイアログの選択を待ち、破棄が明示確認された場合だけ
  // forceClose 経由で再度 close する（二度目は阻止されない）
  mainWindow.on('close', (event) => {
    if (!quitProtection.shouldBlockClose()) {
      return;
    }
    event.preventDefault();
    const win = mainWindow;
    writeLog('録音データの保護が必要なため終了を一時保留しました');
    void quitProtection.confirmAndMaybeForceClose(
      () => {
        win?.close();
      },
      (action) => {
        // renderer に停止と保存・保存の再試行を要求する。
        // renderer は応答を状態同期で返し、それを確認してから終了する
        win?.webContents.send('app:quitAction', action);
      }
    );
  });

  // ウィンドウが閉じられたときの処理
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// アプリケーションの初期化
app.whenReady().then(async () => {
  createWindow();

  app.on('activate', () => {
    // macOS対応: ドックアイコンがクリックされた際の処理
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// デスクトップキャプチャ・システム音声録音の設定
//
// 注意点: app.commandLine.appendSwitch は同名スイッチを1つしか持てない。
// 複数回呼ぶと後の値が前の値を上書きする（値は連結されない）。
// そのため enable-features / disable-features は
// 値を集めてから1回だけ append する。
const enabledFeatures: string[] = ['WebRTCPipeWireCapturer'];
const disabledFeatures: string[] = ['AudioServiceOutOfProcess'];

if (process.platform === 'darwin') {
  enabledFeatures.push('ScreenCaptureKitMac');
}

// バックグラウンドスロットリングを止め、録音中のタブの処理が止まるのを防ぐ
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','));
app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','));

// すべてのウィンドウが閉じられたときの処理
app.on('window-all-closed', () => {
  // macOS以外では完全にアプリを終了（サーバー停止はbefore-quitで処理）
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// アプリケーション終了前の処理（1b-3: 終了経路の統一）
//
// 実行順序の保証:
//   1. 録音データの保護が必要な間はウィンドウの close フロー（確認と保存）を
//      先に完了させる。speech.cpp サーバーや IPC を先に停止すると
//      保存処理自体が壊れるため、サーバー停止はその後でなければならない
//   2. ウィンドウが閉じる（または保護が不要）になってからサーバーを停止する
//   3. サーバー停止が完了してから app.exit で終了する
//
// 終了がキャンセルされた場合は preventDefault しただけで何も disposal
// していないため、サーバーやアプリの状態は壊れない。
// 二度目の before-quit（ウィンドウクローズ後の app.quit）でも
// serverDisposed フラグで二重の disposal を防ぐ
let serverDisposed = false;
app.on('before-quit', (event) => {
  // 録音保護が必要な間は close フローを先に通す。
  // 利用者が録音継続を選んだ場合、close はキャンセルされ quit もここで止まる
  if (mainWindow && quitProtection.shouldBlockClose()) {
    event.preventDefault();
    writeLog('録音データの保護が必要なため、先にウィンドウの終了確認を行います');
    mainWindow.close();
    return;
  }
  if (serverDisposed) return;
  serverDisposed = true;
  event.preventDefault();
  writeLog('アプリケーション終了処理開始');
  disposeLiveTranscription();
  void disposeSpeechCppServer()
    .catch(e => writeLog(`before-quit disposeSpeechCppServer error: ${e}`))
    .finally(() => app.exit());
});
