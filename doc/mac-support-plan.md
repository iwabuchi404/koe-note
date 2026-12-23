# macOS 対応プラン（MS-1〜7）

作成: 2026-12-20 / ブランチ: `feat/mac-support`（main `9233b37` から分岐）

## 0. 目的と範囲

KoeNote を Apple Silicon の Mac（M1 以降）で動かす。Windows の動作は変えない。

- 対象: macOS 14.2 以降・arm64。Intel Mac は speech.cpp の配布バイナリがないため対象外
- 文字起こしエンジン: Mac では speech.cpp のみ。faster-whisper（Python サーバー）は Mac では選べないようにする
- 一般の第三者に配布する。Developer ID 署名と公証（notarization）まで行い、ダブルクリックで普通に開ける .dmg を作る（MS-8）

## 1. 前提（2026-12-20 ユーザー回答）

| # | 内容 |
|---|---|
| A1 | M1 Mac の実機あり → MS-5・MS-7・MS-8 は実機で行う。ビルドも実機でよい（CI 化は任意） |
| A2 | 一般の第三者に使ってもらう → 署名・公証は必須（MS-8） |

### 未決事項
| # | 内容 | 推奨 |
|---|---|---|
| Q3 | Apple Developer Program（年 99 ドル）への登録 | 一般配布には必須だが、必要になるのは MS-8 のみ。MS-1〜7 は未登録で進める（自分の Mac でビルドしたアプリは ad-hoc 署名で動く）。登録と Developer ID Application 証明書の発行はユーザー本人の作業 |
| Q4 | 対応する macOS の下限 | 14.2 以上に固定（PC 音声の取得方式が 14.2+ 前提のため。分岐を作らない）。M1 実機の macOS バージョンも確認する |
| Q5 | 同梱物のライセンス | speech.cpp 本体・ggml・配布するモデルの再配布条件を確認し、アプリ内またはリポジトリに表記する |
| Q6 | Windows 版の扱い | 一般配布するなら Windows も未署名だと SmartScreen 警告が出る。今回は範囲外とし、別途判断 |

## 2. 調査結果（Windows 前提になっている箇所）

| 箇所 | 現状 | 対応 |
|---|---|---|
| `scripts/fetch-speech-bin.mjs` | darwin/arm64 → `macos-arm64-metal` に対応済み。`*.dylib` も配置する | Mac 上で実行して動作確認のみ |
| `src/main/services/speechCppServer.ts` | 実行ファイル名は `speech.exe` / `speech` を切り替え済み。プロセス終了も win32 以外の分岐あり | 確認のみ |
| `src/main/services/whisperServer.ts` | `python.exe`・`whisper-server.exe` 前提 | Mac では起動しない（MS-2） |
| `src/main/main.ts` 窓 | `frame: false` ＋ `titleBarStyle: 'hiddenInset'` | Mac では左上の信号機ボタンが自前タイトルバーと重なる（MS-3） |
| `src/main/main.ts` メニュー | アプリメニュー未設定 | Mac では「編集」メニューがないと入力欄で ⌘C/⌘V/⌘Z が効かない（MS-3） |
| `src/main/main.ts` loopback | `setDisplayMediaRequestHandler` で `audio: 'loopback'`。darwin で `ScreenCaptureKitMac` を有効化 | Electron 45 は macOS 14.2+ で CoreAudio Tap による loopback が既定。Info.plist キーの追加と実機確認（MS-5） |
| `src/main/ipc/files.ts` `checkDiskSpace` | Windows は `dir`、それ以外は `df` を 1024 倍 | macOS の `df` は 512 バイト単位のため値が 2 倍になる → `fs.promises.statfs` に置き換え（MS-4） |
| `package.json` build | `mac.target: dmg` のみ。`extraResources` に `whisper-server.exe` | Info.plist・arm64 指定・Mac で不要なリソースの除外（MS-6） |
| `scripts/e2e-run.mjs` | win32 分岐あり | Mac で KamoX E2E が動くか確認（MS-7） |

## 3. 作業ステップ

### MS-1 下準備（Windows 上で可能）
- `src/shared/platform.ts`（renderer/main 共用）に判定を置く: `isMac`、`supportsEngine(engineId)`。
- preload から `platform`（`process.platform`）を公開する（`window.electronAPI.platform`）。renderer で `process` を直接参照しない。

### MS-2 エンジンの Mac 制限
- Mac では faster-whisper を選択肢に出さない（`ModelsSettingsTab.tsx`）。
- 設定ファイルに faster-whisper が保存されていても、Mac では起動時に speech.cpp へ切り替える（`SettingsContext` の読み込み時に正規化）。
- main 側でも Mac では `whisperServer` を起動しない（防御）。
- 単体テスト: platform を差し替えて、正規化と選択肢の出し分けを確認。

### MS-3 ウィンドウとメニュー
- main: Mac は `titleBarStyle: 'hiddenInset'`（`frame` は指定しない）、Windows は現状の `frame: false`。
- renderer: Mac では自前の最小化/最大化/閉じるを出さず、タイトルバー左に信号機ぶんの余白（約 72px）を取る。ドラッグ領域は維持。
- main: Mac で `Menu.setApplicationMenu` に最小構成を設定（アプリ名メニュー［設定…／終了］、編集［取消・やり直し・切り取り・コピー・貼り付け・すべて選択］、ウィンドウ）。Windows ではメニューを出さない現状を維持。
- ≡ アプリメニューは両 OS で残す。

### MS-4 細部
- `checkDiskSpace` を `fs.promises.statfs` に置き換え、OS 分岐をなくす。
- 作業フォルダの既定値が Windows のパス（OneDrive デスクトップ等）を前提にしていないか確認。Mac では `~/Documents/KoeNote` 等の既定にする。
- パス区切り・`\r\n`・`taskkill` 等の Windows 専用処理を grep で再点検。

### MS-5 録音（Mac 実機）
- マイク: `NSMicrophoneUsageDescription` を Info.plist に追加。初回の許可ダイアログ → 録音 → 文字起こしまでを確認。
- PC 音声: `NSAudioCaptureUsageDescription` を追加。macOS 14.2+ で loopback 音声が取れるか、画面収録の許可を求められるかを確認。
- 取れない場合の挙動: 音源の選択肢から「PC 音声」「両方」を外すか、許可を促すエラー表示にする（実機結果を見て決める）。

### MS-6 パッケージ
- `package.json` の `mac`: `target: [{ target: 'dmg', arch: ['arm64'] }]`、`minimumSystemVersion: '14.2'`、`extendInfo` に MS-5 の 2 キー。署名まわりは MS-8。
- `extraResources` の `whisper-server` 系を Windows 専用にする（`win.extraResources` へ移動）。
- `speech-bin` は Mac 上で `npm run fetch:speech-bin` して同梱。Windows の DLL と混ざらないよう、取得前に `speech-bin/` を空にする手順を README に書く。
- ビルドは M1 実機で `npm ci && npm run fetch:speech-bin && npm run dist`。将来 CI 化する場合は GitHub Actions の `macos-14`。

### MS-7 確認
- Windows: `npm run test:unit`・`npm run build`・KamoX E2E が従来どおり通ること（回帰なし）。
- Mac: 起動 → 録音（マイク）→ 文字起こし → 会話を開く → ノートへ引用 → AI 用にコピー。PC 音声は MS-5 の結果に従う。
- README に Mac の動作要件（Apple Silicon・macOS 14.2 以降）と、初回の許可ダイアログ（マイク・画面と音声の収録）を追記。

### MS-8 署名・公証（一般配布）
- 前提: ユーザーが Apple Developer Program に登録し、Developer ID Application 証明書をキーチェーンに入れる（Q3）。
- `package.json` の `mac`: `hardenedRuntime: true`、`gatekeeperAssess: false`、`entitlements` / `entitlementsInherit` に `build/entitlements.mac.plist` を指定。
- entitlements（最小構成）: `com.apple.security.device.audio-input`（マイク）、`com.apple.security.cs.allow-jit`、`com.apple.security.cs.allow-unsigned-executable-memory`（Electron の V8 用）。不要な権限は付けない。
- 同梱の `speech-bin/speech` と `*.dylib` も署名対象になることを確認（electron-builder は `extraResources` 内の Mach-O も署名する。漏れると公証で弾かれる）。
- 公証: electron-builder の `notarize` を有効にし、認証情報は環境変数（`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`、または App Store Connect API キー）で渡す。**認証情報はリポジトリに書かない。**
- 確認: 別の Mac ユーザー（または新規ユーザーアカウント）で .dmg をダウンロード → ダブルクリックで警告なく起動 → マイク・PC 音声の許可ダイアログ → 録音 → 文字起こし。`spctl -a -vv` と `xcrun stapler validate` で署名・公証を確認。

## 4. 進捗

| Step | 状態 | メモ |
|---|---|---|
| MS-1 | 未着手 | |
| MS-2 | 未着手 | |
| MS-3 | 未着手 | |
| MS-4 | 未着手 | |
| MS-5 | 未着手 | Mac 実機が必要 |
| MS-6 | 未着手 | |
| MS-7 | 未着手 | Mac 部分は実機が必要 |
| MS-8 | 未着手 | Apple Developer Program 登録が前提（Q3） |

## 5. 参考
- electron-builder macOS 署名・公証: https://www.electron.build/code-signing-mac
- Electron desktopCapturer（macOS 14.2+ の loopback と `NSAudioCaptureUsageDescription`）: https://www.electronjs.org/docs/latest/api/desktop-capturer
