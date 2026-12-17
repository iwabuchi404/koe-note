# 実装指示書: 起動安定化・モック完全撤去・speech.cpp 並列起動競合修正（SH-1〜SH-4）

この指示書は実装エージェント向けです。**必ず `doc/startup-hardening-plan.md` と合わせて読み込み**、SH-1 → SH-2 → SH-3 → SH-4 の順番で実装・検証・ローカルコミットしてください。

---

## ゴール

1. アプリ本体（`src/`・本番/開発バンドル）から `MockElectronAPI` を完全撤去し、テスト専用（`tests/mocks/mockElectronAPI.ts`）へ移す。`window.electronAPI` が無い場合はモックへ逃げず即エラー画面を出す（Fail-Fast）。
2. `index.html` の二重 `<script src="renderer.js">` 読み込み、`preload.js` の `eval` ラップ、`main.ts` の `preload-error` 未記録＆開発時 `did-fail-load` 競合、`ModelDownloadService` のモジュール読込時自動 IPC を解消する。
3. `SpeechCppServerService.ensureRunning()` の並列呼び出し競合（`separate` 録音時の 2 トラック同時接続バグ）を修正し、回帰テストで担保する。
4. `npm run verify`・`npm run build`・成果物チェックが全通過する状態にする。

---

## 厳守事項

- **push しない**（ローカルコミットのみ）。
- **Context Mixer は触らない**。
- **`git add -A` / `git add .` 禁止**。変更ファイルのみ明示パスで `git add` する（`dist/*`, `.claude/*`, `.opencode/`, `.playwright-mcp/`, `.project-mixer/`, `nth` 等を絶対に巻き込まない）。
- 新規 `any` 禁止（TypeScript strict）。
- 実装中に前提との差分や想定外の問題が見つかったら、`doc/startup-hardening-plan.md` の作業ログに記録した上で適切に対応する。

---

## 実行手順

### Step SH-1: `MockElectronAPI` の完全撤去・Fail-Fast 化・`ModelDownloadService` 遅延初期化

1. `src/renderer/shared/utils/MockElectronAPI.ts` を `tests/mocks/mockElectronAPI.ts` に移動する。
   - `setupMockElectronAPI`（`(window as any).electronAPI = ...` を含む末尾の関数）を削除し、`createMockElectronAPI` のみ export する。
   - 先頭コメントを「テスト用の詳細モック（ダミーセッション・ファイル一覧等を持つ）」に更新する。
2. 以下のテスト 6 ファイルの import パスを `tests/mocks/mockElectronAPI` 参照へ変更する：
   - `tests/unit/StatusBar.test.tsx`
   - `tests/unit/TitleBar.test.tsx`
   - `tests/unit/MainLayout.test.tsx`
   - `tests/unit/RecordingContext.test.tsx`
   - `tests/unit/conversationList.test.ts`
   - `tests/helpers/conversationPaneHarness.tsx`
3. `src/` 以下に `MockElectronAPI` / `setupMockElectronAPI` / `createMockElectronAPI` の参照が **0 件** であることを検索確認する。
4. `src/renderer/app/startupGuard.tsx` を新設し、以下を export する：
   - `hasElectronAPI(win: { electronAPI?: unknown } = window): boolean`
   - `ElectronApiMissingView`: `window.electronAPI` が未定義のときに表示するエラー画面（再読み込みボタン付き、`data-testid="electron-api-missing"` を付与してテストしやすくする）。
5. `src/renderer/app/index.tsx` を更新する：
   - `setupMockElectronAPI` の import・呼び出しを削除。
   - `!hasElectronAPI(window)` のときは `logger.error('Electron API が利用できません。preload の読み込みに失敗した可能性があります。')` を出し、`root.render(<ElectronApiMissingView />)` を描画して `<App />` を起動しない。
6. `src/renderer/features/models/ModelDownloadService.ts` を修正する：
   - `constructor()` での `this.initializeInstalledModels()` 自動呼び出しを削除。
   - `ensureInitialized()` を追加し、`getAvailableModels()` の冒頭で `await this.ensureInitialized()` を呼ぶ遅延初期化に変更。
7. テスト確認：`npm run typecheck` および関連テストを実行して SH-1 をコミット。

### Step SH-2: `index.html` 二重読み込み解消・`preload` ビルド＆`main.ts` 起動安定化

1. `src/renderer/app/index.html`:
   - L68 の直書き `<script src="renderer.js"></script>` を削除する（`HtmlWebpackPlugin` の注入のみにする）。
2. `webpack.preload.config.js`:
   - `devtool: false,` を追加し、開発モードでも `eval(...)` ラップを生成しないようにする。
3. `src/main/main.ts`:
   - `createWindow()` に `mainWindow.webContents.on('preload-error', ...)` を追加し、`writeLog` へパスとスタックトレースを出力する。
   - `isDev` 時の `did-fail-load` ハンドラを追加し、`errorCode === -102`（`ERR_CONNECTION_REFUSED`）かつ `http://localhost:3000` 宛ての場合のみ、最大 15 回・1000ms 間隔で `loadURL('http://localhost:3000')` をリトライする。
   - `mainWindow.on('closed', ...)` で未発火のリトライタイマーを必ず `clearTimeout` する。
4. 確認：`npm run typecheck` を通して SH-2 をコミット。

### Step SH-3: `SpeechCppServerService.ensureRunning()` の並列呼び出し競合修正

1. `src/main/services/speechCppServer.ts`:
   - `isStarting` を `private startPromise: Promise<void> | null = null` と `private startingModel: string | null = null` に置き換える。
   - `ensureRunning(model: string)` を以下で実装する：
     - 既起動判定を `if (this.currentModel === model && this.baseUrl !== null) return` に厳密化。
     - `while (this.startPromise)`（または再帰/ループ）で進行中の起動を扱う：
       - `this.startingModel === model` なら `return this.startPromise`（完了＋`baseUrl` 確定まで合流待機）。
       - 別モデルなら `await this.startPromise.catch(() => undefined)` で完了を待ってから状態を再評価（再評価後に同一モデルになっていれば return、別モデル稼働中なら `stop()` → 起動）。
     - 起動本体を `this.startPromise` に格納し、`finally` で `this.startPromise = null; this.startingModel = null` を確実に解放する。
2. 確認：`npx vitest run tests/unit/speechCppServer.test.ts` を通して SH-3 をコミット。

### Step SH-4: 回帰テスト追加・成果物確認・統合検証

1. `tests/unit/startupGuard.test.tsx` を新設し、以下を検証する：
   - `hasElectronAPI` の `true` / `false` 判定
   - `<ElectronApiMissingView />` がエラー表示＋再読み込みボタンを持ち、レンダリングしても `window.electronAPI` にモックを勝手に生やさないこと
2. `tests/unit/speechCppServer.test.ts` に以下 3 ケースを追加する：
   - 同一モデルの並列 2 呼び出し（遅延 Ready/health を使用）で `spawnFn` が 1 回のみ、かつ両方とも `getBaseUrl()` 確定後に resolve すること
   - `m1` 起動中に別モデル `m2` を要求しても `'起動処理中です'` で落ちず、`m1` 完了後に `m2` へ切り替わること
   - 起動失敗（タイムアウト）時に並列待機していた呼び出し元も reject され、次の `ensureRunning` が正常に再試行できること
3. 全体検証を実行：
   - `npm run verify`（`typecheck` + 全 Vitest）→ exit 0
   - `npm run build` → exit 0
   - 開発用 preload ビルド確認：`npx webpack --config webpack.preload.config.js --mode=development` → 生成された `dist/preload.js` に `eval(` が含まれないこと
   - 本番成果物確認（`npm run build` 後）：
     - `dist/renderer/index.html` の `renderer.js` 出現回数が **1 回のみ** であること
     - `dist/renderer/renderer.js` に `Mock sessionAppendChunk`・`Setting up mock Electron API` が **0 件** であること
   - 最後に `npm run build` を再度走らせて `dist/` を production 状態に戻しておく（ただし `dist/` はコミットしない）。
4. `doc/startup-hardening-plan.md` のステータスと作業ログを更新し、SH-4 をコミットする。

---

## 完了報告に含める内容

- 各ステップ（SH-1〜SH-4）のコミットハッシュと要約
- `npm run verify`（typecheck / テストファイル数・テスト件数）・`npm run build` の実行結果
- 成果物チェック結果（`index.html` の `renderer.js` 出現回数、`renderer.js` からのモック除去、`preload.js` の `eval` 除去）
- 想定外の差分や残課題があれば明記
