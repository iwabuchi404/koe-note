# 起動安定化・モック完全撤去・speech.cpp 並列起動競合修正プラン

作成日: 2026-12-16
対象ブランチ: `feat/ui-renewal`
ステータス: 完了（2026-12-16）

## 0. 背景と目的

2026-12-16 の実機確認で「文字起こしが動かなくなった」事象を調査したところ、以下の構造問題と実バグが判明した：

1. **本番・開発アプリに `MockElectronAPI` が同梱・自動フォールバックされている**
   - `src/renderer/app/index.tsx` が条件なしで `MockElectronAPI` を import し、`!window.electronAPI` のときに黙ってモックを差し込んでいた。
   - Electron 実機で `preload` が失敗した際にエラーにならずモックで動き続け、`transcriptionSendChunk` 等が常に `true` を返すため「録音も送信も成功に見えるのに文字起こしが一切返らない」サイレント障害が発生した。
   - また本番バンドル（`dist/renderer/renderer.js`）にも 529 行のモックコードとダミー会話データが同梱されていた。
2. **`src/renderer/app/index.html` の二重スクリプト読み込み**
   - `index.html` に `<script src="renderer.js"></script>` が直書きされており、`HtmlWebpackPlugin` が自動注入する `<script defer src="renderer.js"></script>` と重複し、毎起動時にアプリ全体が 2 重初期化されていた。
   - 1 回目で `MockElectronAPI` が差し込まれた直後、2 回目がモックを見て「Electron API が正常に読み込まれました」と誤ログを出す原因にもなっていた。
3. **`preload` 失敗の可観測性欠如・`eval` ラップ・`dev` 起動競合**
   - `webpack.preload.config.js` に `devtool` 指定がなく、開発ビルドで `eval(...)` 形式になっていた。
   - `src/main/main.ts` に `preload-error` ログ出力がなく、preload 失敗時にスタックトレースが `app.log` に残らなかった。
   - `npm run dev` で `webpack-dev-server` 起動前に Electron が `http://localhost:3000` を開く競合へのリトライが無かった。
4. **`ModelDownloadService` のモジュール読込時自動 IPC 呼び出し**
   - `export const modelDownloadService = new ModelDownloadService()` のコンストラクタが `initializeInstalledModels()` を即実行するため、`index.tsx` の `window.electronAPI` チェックより前に `window.electronAPI.getModelsPath()` を叩いていた。
5. **`SpeechCppServerService.ensureRunning()` の並列呼び出し競合（`separate` 録音バグ）**
   - `if (this.currentModel === model && (this.process || this.baseUrl))` が、`this.process` 代入直後〜`waitForReady()` 完了前（`this.baseUrl === null`）でも `true` になり、2 本目のトラック（マイク＋デスクトップ同時録音）が `baseUrl === null` のまま即 return するか、`this.isStarting` で `'speech.cpp サーバーが起動処理中です'` 例外を投げる競合があった。

### 確定方針（ユーザー合意済み）
- **案 A を採用**: アプリ本体（`src/`）から `MockElectronAPI` を完全撤去し、テスト専用（`tests/mocks/`）へ移す。ブラウザ単体プレビュー用フォールバックは残さない。
- `window.electronAPI` が未定義の場合はモックへ逃げず、即座にエラー画面（再読み込みボタン付き）を出して `<App />` の描画を止める（Fail-Fast）。

---

## 1. ステップ構成（SH-1 〜 SH-4）

| Step | 目的 | 主な変更対象 | 状態 |
|---|---|---|---|
| **SH-1** | `MockElectronAPI` の `src/` 完全撤去・Fail-Fast 画面・`ModelDownloadService` 遅延初期化 | `src/renderer/shared/utils/MockElectronAPI.ts` → `tests/mocks/mockElectronAPI.ts`, テスト 6 ファイル, `src/renderer/app/index.tsx`（＋起動ガード関数）, `src/renderer/features/models/ModelDownloadService.ts` | 完了（`2492a8d`） |
| **SH-2** | `index.html` 二重読み込み解消・`preload` `eval` 排除・`main.ts` の `preload-error` ログ＆開発時 `did-fail-load` リトライ | `src/renderer/app/index.html`, `webpack.preload.config.js`, `src/main/main.ts` | 完了（`4f9c2ef`） |
| **SH-3** | `SpeechCppServerService.ensureRunning()` の並列呼び出し合流修正 | `src/main/services/speechCppServer.ts` | 完了（`d7071ea`） |
| **SH-4** | 回帰テスト追加・ビルド成果物検証・`npm run verify` / `npm run build` 統合検証 | `tests/unit/startupGuard.test.tsx`（新規）, `tests/unit/speechCppServer.test.ts`, `doc/startup-hardening-plan.md` | 完了 |

---

## 2. 各ステップの詳細仕様

### SH-1: `MockElectronAPI` の完全撤去・Fail-Fast 化・`ModelDownloadService` 遅延初期化

1. **`MockElectronAPI.ts` を `tests/mocks/mockElectronAPI.ts` へ移動**
   - `src/renderer/shared/utils/MockElectronAPI.ts` を削除し、`tests/mocks/mockElectronAPI.ts` へ移動する。
   - テスト専用の `createMockElectronAPI` のみを export し、アプリ起動用の `setupMockElectronAPI`（および `(window as any).electronAPI`）は削除する。
   - 既存の参照テスト 6 ファイルの import パスを更新する：
     - `tests/unit/StatusBar.test.tsx` → `'../mocks/mockElectronAPI'`
     - `tests/unit/TitleBar.test.tsx` → `'../mocks/mockElectronAPI'`
     - `tests/unit/MainLayout.test.tsx` → `'../mocks/mockElectronAPI'`
     - `tests/unit/RecordingContext.test.tsx` → `'../mocks/mockElectronAPI'`
     - `tests/unit/conversationList.test.ts` → `'../mocks/mockElectronAPI'`
     - `tests/helpers/conversationPaneHarness.tsx` → `'../mocks/mockElectronAPI'`
   - `src/` 全体で `MockElectronAPI` / `createMockElectronAPI` / `setupMockElectronAPI` への参照が **0 件** であることを grep で確認する。

2. **`src/renderer/app/index.tsx` の Fail-Fast 化**
   - `setupMockElectronAPI` の import と呼び出しを完全削除する。
   - ユニットテストしやすいように、`src/renderer/app/startupGuard.tsx`（または `index.tsx` から分離した純粋なコンポーネント／関数）を用意する：
     - `hasElectronAPI(win?: { electronAPI?: unknown }): boolean` — `window.electronAPI` の存在判定
     - `ElectronApiMissingView` — `window.electronAPI` が無いときに描画するシンプルなエラー画面（生成りノート調 `#f1f0eb` / `#28282a`、見出し「Electron との接続初期化に失敗しました」、説明文「preload スクリプトの読み込みに失敗したか、Electron アプリ外で開かれています。再読み込みするかアプリを再起動してください。」、「再読み込み」ボタン `window.location.reload()`）。
   - `index.tsx` では `!hasElectronAPI(window)` のとき `logger.error(...)` を出し、`<ElectronApiMissingView />` のみを描画して `<App />` を一切マウントしない。
   - `index.tsx` L2-4 の `(globalThis as any).global` 部分は既存互換のため触らない（別スコープ）。

3. **`ModelDownloadService` の初期化遅延化**
   - `src/renderer/features/models/ModelDownloadService.ts`:
     - `constructor()` 内の `this.initializeInstalledModels()` 呼び出しを削除する。
     - `private initPromise: Promise<void> | null = null` を追加し、`private ensureInitialized(): Promise<void>` を設ける（初回のみ `initializeInstalledModels()` を実行、成功・失敗を問わず重複実行を防止。失敗時は次回再試行できるよう `catch` 内で `this.initPromise = null` にしてもよい）。
     - `getAvailableModels()` の冒頭で `await this.ensureInitialized()` を呼ぶ（`getInstalledModels()` は `getAvailableModels()` を経由するため自動的に初期化される）。
     - `downloadModel` / `removeModel` 等の他メソッドは既存どおり動作し、`modelRemove.test.ts` を壊さないこと。

---

### SH-2: `index.html` 二重読み込み解消・`preload` ビルド＆`main.ts` 起動安定化

1. **`src/renderer/app/index.html` の二重 `<script>` 削除**
   - L68 の `<script src="renderer.js"></script>` を削除する（`HtmlWebpackPlugin` が `<script defer src="renderer.js"></script>` を 1 本だけ自動注入するため）。
   - 念のため `<div id="root">` と `window.global` 定義インラインスクリプトはそのまま維持する。

2. **`webpack.preload.config.js` の `eval` 排除**
   - `devtool: false` を明示設定する。
   - これにより `npm run dev:main`（`--mode=development`）でも `dist/preload.js` に `eval(...)` ラップが入らなくなる。

3. **`src/main/main.ts` の可観測性・起動リトライ強化**
   - `createWindow()` 内に以下を追加する：
     - `preload-error` リスナー：
       ```ts
       mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
         writeLog(`ERROR preload-error (${preloadPath}): ${error?.stack ?? String(error)}`);
       });
       ```
     - 開発モード（`isDev`）限定の `did-fail-load` リトライ：
       - `errorCode === -102`（`ERR_CONNECTION_REFUSED`）かつ `validatedURL.startsWith('http://localhost:3000')` のとき、`webpack-dev-server` 起動待ちと判断し、最大 15 回・1000ms 間隔で `mainWindow?.loadURL('http://localhost:3000')` をリトライする。
       - ウィンドウが閉じられた（`closed`）ら保留中のリトライタイマーを `clearTimeout` で必ず片付ける。
       - リトライ回数と失敗理由は `writeLog` に記録する。

---

### SH-3: `SpeechCppServerService.ensureRunning()` の並列呼び出し競合修正

`src/main/services/speechCppServer.ts` の `ensureRunning(model: string)` を安全に合流できるよう修正する：

- 状態フィールドの整理：
  - `private startPromise: Promise<void> | null = null`
  - `private startingModel: string | null = null`
  - （旧 `private isStarting = false` は `startPromise !== null` に置き換え）
- `ensureRunning(model: string)` の振る舞い：
  1. **既に同一モデルで準備完了済み**:
     `if (this.currentModel === model && this.baseUrl !== null) return`
     （※ 旧条件 `(this.process || this.baseUrl)` を修正し、`waitForReady()` 完了前＝`baseUrl === null` のまま素通りするバグを潰す）
  2. **起動処理が進行中**:
     - `if (this.startPromise)`:
       - `if (this.startingModel === model) return this.startPromise`（同一モデルへの並列呼び出しは同じ起動 Promise に合流し、完了＋`baseUrl` 確定まで待つ）
       - 別モデルが要求された場合は `await this.startPromise.catch(() => undefined)` で進行中の起動を待ってから、以降の再起動処理へ進む（またはループで状態を再評価する）。
  3. **別モデルで稼働中**:
     `if (this.process) { this.log(...); await this.stop() }`
  4. **新規起動**:
     実際の起動処理（バイナリ解決 → `adoptExternalServer` または `spawn` + `waitForReady`）を `startPromise` に格納し、`finally` で `this.startPromise = null; this.startingModel = null` を必ずクリアする。
  5. 起動途中で `stop()` が呼ばれたりタイムアウト／spawn エラーになった場合は、`startPromise` が reject され、合流していた呼び出し元も適切にエラーを受け取る。

---

### SH-4: 回帰テスト追加 ＆ 統合検証

1. **起動ガードのユニットテスト新設（`tests/unit/startupGuard.test.tsx`）**
   - `hasElectronAPI` が `electronAPI` ありで `true`、未定義で `false` を返すこと。
   - `<ElectronApiMissingView />` がエラーメッセージと「再読み込み」ボタンを表示すること（モック API を `window.electronAPI` に勝手に代入しないこと）。
2. **`tests/unit/speechCppServer.test.ts` に並列起動テストを追加**
   - 同一モデルで `Promise.all([svc.ensureRunning('m1'), svc.ensureRunning('m1')])` を同時に呼んだとき：
     - `spawnFn` が **1 回だけ** 呼ばれること
     - 2 本目が `waitForReady()` 完了前に早期 resolve せず、**両方とも resolve した時点で `svc.getBaseUrl()` が非 null** であること（`fakeChild` の `Ready at` 発火を少し遅らせるか遅延 health を使って検証）
   - 起動中に別モデルを要求したとき（`svc.ensureRunning('m1')` 進行中に `svc.ensureRunning('m2')`）：
     - `'起動処理中です'` でクラッシュせず、`m1` 起動完了後に `m2` へ切り替わり `svc.getStatus().model === 'm2'` になること
   - 起動失敗（タイムアウト）時に並列待機していた 2 本目も reject され、以降の再呼び出しが可能であること（`startPromise` がクリアされていること）。
3. **ビルド成果物の確認**
   - `npm run build` 実行後、以下を確認する：
     - `dist/renderer/index.html` 内の `renderer.js` 出現回数が **ちょうど 1 回** であること
     - `dist/renderer/renderer.js` に `Mock sessionAppendChunk` / `Setting up mock Electron API` が **含まれない** こと
     - `webpack --config webpack.preload.config.js --mode=development` 実行後の `dist/preload.js` に `eval(` が **含まれない** こと
4. **統合検証**
   - `npm run verify`（`typecheck` + 全 Vitest）exit 0
   - `npm run build` exit 0
   - ※ 検証で `dist/` が更新されるが、`dist/` は絶対に `git add` しないこと。

---

## 3. 制約・注意事項

- **push 禁止**: ローカルコミットのみ（明示指示があるまで `git push` しない）。
- **Context Mixer 変更禁止**: 今回のスコープ外。
- **不要ファイルのステージ禁止**: `dist/*`, `.claude/*`, `.opencode/`, `.playwright-mcp/`, `.project-mixer/`, `nth` 等はステージせず、変更ファイルのみ明示パスで `git add` する。
- **コード規約**: TypeScript strict（新規 `any` 禁止）、スペース 2 インデント、シングルクォート、Electron セキュリティ制約（`contextIsolation: true`, `nodeIntegration: false`）維持。
- **コミット粒度**: SH-1〜SH-4 をステップごとに 1 コミット（計 4 コミット程度）で綺麗に積む。

---

## 4. 作業ログ

- 2026-12-16: プラン作成（未着手）

---

## 4. 作業ログ（実装エージェント追記欄）

### 2026-12-16 SH-1〜SH-4 完了

**結果**:
- SH-1（`2492a8d`）: `MockElectronAPI` を `tests/mocks/mockElectronAPI.ts` へ移動（`setupMockElectronAPI` 削除・`createMockElectronAPI` のみ export）。`startupGuard.tsx` 新設（`hasElectronAPI` / `ElectronApiMissingView`）。`index.tsx` は electronAPI 無しでエラー画面のみ描画。`ModelDownloadService` は `ensureInitialized()` 遅延初期化へ
- SH-2（`4f9c2ef`）: `index.html` の直書き script 削除（HtmlWebpackPlugin 注入のみ）、`webpack.preload.config.js` に `devtool: false`、`main.ts` に `preload-error` ログ＋`did-fail-load` リトライ（-102・localhost:3000 のみ、最大 15 回・1000ms、closed で clearTimeout）
- SH-3（`d7071ea`）: `isStarting` → `startPromise`/`startingModel` に置換。同一モデルは Promise 合流・別モデルは完了待ち再評価。既起動判定を `baseUrl !== null` に厳密化。起動本体を `startServer()` に抽出
- SH-4: `startupGuard.test.tsx` 新設（5 件）、`speechCppServer.test.ts` に並列起動 3 件追加（計 15 件）

**前提との差分・対応メモ**:
- `tests/setup.ts` がグローバルで `installElectronAPI()` を実行しており、テスト環境では `window.electronAPI` が常に定義済み。`startupGuard` の「モックを生やさない」テストは一旦 delete → レンダリング → 復元の方式にした
- `startServer()` 抽出時、旧 `try` ブロックを bare block にすると不自然なため中身を正しくデントした（インデント調整のみ・ロジック無変更）

**統合検証結果**:
- `npm run verify` exit 0（typecheck エラー 0・51 files / 622 tests passed）
- `npm run build` exit 0
- 成果物: `dist/renderer/index.html` の `renderer.js` 出現 1 回のみ、`dist/renderer/renderer.js` に `Mock sessionAppendChunk`/`Setting up mock Electron API` 0 件、`dist/preload.js`（開発・本番とも）に `eval(` 0 件
